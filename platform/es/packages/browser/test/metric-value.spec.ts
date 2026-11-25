// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import {
  resolveMetricTagSets,
  resolveMetricTags,
  resolveMetricValue,
  selectMetricEffects,
} from '../src/metric-value.js';
import type { BrowserLog } from '../src/types.js';
import type { WorkflowEffect } from '../src/workflow.js';
import { StateScope } from '../src/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';

const log: BrowserLog = {
  id: 'event',
  tabId: 'tab',
  sessionId: 'session',
  timestampMs: 100,
  level: 'info',
  message: 'go',
  fields: { count: '2.9', latency: '2.75', absent: null, bad: '0x20' },
  bytes: 100,
};

describe('OUT-01 extracted workflow metric values', () => {
  it('counts same-workflow parallel runs but ignores duplicate actions from later workflows', () => {
    const action = {
      type: 'metric' as const,
      name: 'parallel_metric',
      value: 1,
      tags: { page: 'checkout', app: 'web' },
      dynamicTags: [
        { name: 'message', source: 'message' as const },
        { name: 'page', source: 'field' as const, fieldName: 'page' },
      ],
    };
    const effect = (
      workflowId: string,
      actionValue = action,
    ): WorkflowEffect => ({
      workflowId,
      action: actionValue,
      trigger: log,
    });
    const events = [
      effect('first'),
      effect('first'),
      effect('second', {
        ...action,
        tags: { app: 'web', page: 'checkout' },
        dynamicTags: [...action.dynamicTags].reverse(),
      }),
      effect('second'),
      effect('second'),
    ];
    expect(
      selectMetricEffects(events, () => 'parallel').map(
        (item) => item.workflowId,
      ),
    ).toEqual(['first', 'first']);
    expect(selectMetricEffects(events, () => 'exclusive')).toHaveLength(1);
    expect(
      selectMetricEffects(
        [...events, effect('second', { ...action, value: 2 })],
        () => 'parallel',
      ).map((item) => item.workflowId),
    ).toEqual(['first', 'first', 'second']);
  });
  it('expands matching state entries and skips a metric when none match', () => {
    const action = {
      type: 'metric' as const,
      name: 'sample',
      value: 1,
      tags: { fixed: 'web' },
      multiTag: {
        scope: StateScope.FEATURE_FLAG,
        keyTagName: 'flag',
        valueTagName: 'variant',
        keyRegex: '^checkout',
        valueRegex: '^enabled$',
      },
    };
    const entries: Array<[string, string]> = [
      ['checkout_a', 'enabled'],
      ['checkout_b', 'control'],
      ['cart', 'enabled'],
    ];
    expect(
      resolveMetricTagSets(
        action,
        log,
        () => undefined,
        () => entries,
      ),
    ).toEqual({
      tags: [{ fixed: 'web', flag: 'checkout_a', variant: 'enabled' }],
      truncated: false,
    });
    expect(
      resolveMetricTagSets(
        action,
        log,
        () => undefined,
        () => [],
      ),
    ).toEqual({
      tags: [],
      truncated: false,
    });
    const many: Array<[string, string]> = Array.from(
      { length: 129 },
      (_, index) => [`checkout_${index}`, 'enabled'],
    );
    const bounded = resolveMetricTagSets(
      action,
      log,
      () => undefined,
      () => many,
    );
    expect(bounded.tags).toHaveLength(128);
    expect(bounded.truncated).toBe(true);
  });
  it('extracts field, JSON-path, and message tags and omits missing values', () => {
    expect(
      resolveMetricTags(
        {
          type: 'metric',
          name: 'sample',
          value: 1,
          tags: { fixed: 'web' },
          dynamicTags: [
            { name: 'page', source: 'field', fieldName: 'page' },
            {
              name: 'amount',
              source: 'jsonPath',
              fieldName: 'payload',
              path: ['amount'],
            },
            { name: 'body', source: 'message' },
            { name: 'missing', source: 'field', fieldName: 'absent' },
            {
              name: 'variant',
              source: 'state',
              scope: StateScope.FEATURE_FLAG,
              key: 'checkout',
            },
          ],
        },
        { ...log, fields: { page: 'checkout', payload: '{"amount":2.5}' } },
        (scope, key) =>
          scope === StateScope.FEATURE_FLAG && key === 'checkout'
            ? 'enabled'
            : undefined,
      ),
    ).toEqual({
      fixed: 'web',
      page: 'checkout',
      amount: '2.5',
      body: 'go',
      variant: 'enabled',
    });
  });
  it('truncates a decimal counter and preserves a histogram sample', () => {
    expect(
      resolveMetricValue(
        {
          type: 'metric',
          name: 'count',
          kind: 'counter',
          value: 0,
          valueField: 'count',
        },
        log,
      ),
    ).toBe(2);
    expect(
      resolveMetricValue(
        {
          type: 'metric',
          name: 'latency',
          kind: 'histogram',
          value: 0,
          valueField: 'latency',
        },
        log,
      ),
    ).toBe(2.75);
  });

  it('omits missing and non-decimal fields instead of uploading zero', () => {
    for (const valueField of ['absent', 'bad', 'missing'])
      expect(
        resolveMetricValue(
          { type: 'metric', name: 'count', value: 0, valueField },
          log,
        ),
      ).toBeUndefined();
  });

  it('saturates negative counters and rejects values that exceed safe upload precision', () => {
    expect(
      resolveMetricValue(
        { type: 'metric', name: 'count', value: 0, valueField: 'count' },
        { ...log, fields: { count: '-2.9' } },
      ),
    ).toBe(0);
    expect(
      resolveMetricValue(
        { type: 'metric', name: 'count', value: 0, valueField: 'count' },
        { ...log, fields: { count: '9007199254740992' } },
      ),
    ).toBeUndefined();
  });

  it('extracts numeric JSON-path leaves from strings and structured fields', () => {
    const action = {
      type: 'metric' as const,
      name: 'sample',
      kind: 'histogram' as const,
      value: 0,
      valueField: 'payload',
      valuePath: ['metrics', 0, 'amount'],
    };
    expect(
      resolveMetricValue(action, {
        ...log,
        fields: { payload: '{"metrics":[{"amount":2.5}]}' },
      }),
    ).toBe(2.5);
    expect(
      resolveMetricValue(action, {
        ...log,
        fields: { payload: { metrics: [{ amount: 2.5 }] } },
      }),
    ).toBe(2.5);
    expect(
      resolveMetricValue(
        { ...action, valuePath: ['metrics', -1, 'amount'] },
        {
          ...log,
          fields: { payload: { metrics: [{ amount: 2.5 }] } },
        },
      ),
    ).toBeUndefined();
  });
});
