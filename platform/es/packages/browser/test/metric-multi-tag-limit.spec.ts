// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create } from '@bufbuild/protobuf';
import {
  initialize,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowProto as W,
} from '../src/index.js';
import { StateScope } from '../src/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import type { MetricOutput } from '../src/types.js';

function browserGlobals(): void {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const storage = (values: Map<string, string>) => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage(local),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage(session),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      location: { origin: 'https://example.test' },
      opener: null,
      navigation: {
        currentEntry: { key: 'multi-tag-entry' },
        entries: () => [{ key: 'multi-tag-entry' }],
      },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
    configurable: true,
  });
}

const triggerMatcher = create(L.LogMatcherSchema, {
  matcher: {
    case: 'baseMatcher',
    value: create(L.LogMatcher_BaseLogMatcherSchema, {
      matchType: {
        case: 'messageMatch',
        value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
          stringValueMatch: create(V.StringValueMatchSchema, {
            operator: V.Operator.EQUALS,
            stringValueMatchType: { case: 'matchValue', value: 'trigger' },
          }),
        }),
      },
    }),
  },
});

const configuration = create(W.WorkflowsConfigurationSchema, {
  workflows: [
    create(W.WorkflowSchema, {
      id: 'bounded-multi-tag',
      execution: create(W.Workflow_ExecutionSchema, {
        executionType: {
          case: 'executionExclusive',
          value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
        },
      }),
      states: [
        create(W.Workflow_StateSchema, {
          id: 'start',
          transitions: [
            create(W.Workflow_TransitionSchema, {
              targetStateId: 'end',
              rule: create(W.Workflow_RuleSchema, {
                ruleType: {
                  case: 'ruleLogMatch',
                  value: create(W.Workflow_RuleLogMatchSchema, {
                    logMatcher: triggerMatcher,
                    count: 1,
                  }),
                },
              }),
              actions: [
                create(W.Workflow_ActionSchema, {
                  actionType: {
                    case: 'actionEmitMetric',
                    value: create(W.Workflow_Action_ActionEmitMetricSchema, {
                      id: 'bounded-count',
                      metricType: {
                        case: 'counter',
                        value: create(W.Workflow_Action_ActionEmitMetric_CounterSchema),
                      },
                      valueExtractorType: { case: 'fixed', value: 1 },
                      multiTag: create(W.MultiTagSchema, {
                        scope: StateScope.FEATURE_FLAG,
                        keyTagName: 'flag',
                        valueTagName: 'variant',
                        keyRegex: '^flag_',
                      }),
                    }),
                  },
                }),
              ],
            }),
          ],
        }),
        create(W.Workflow_StateSchema, { id: 'end' }),
      ],
    }),
  ],
});

describe('OUT-01 bounded metric multi-tag output', () => {
  it('commits only 128 tagged metrics and reports the truncated 129th match', async () => {
    browserGlobals();
    const onDiagnostic = jest.fn();
    const sdk = await initialize({
      appId: `multi-tag-limit-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      maxPendingMetrics: 256,
      onDiagnostic,
    });
    await sdk.configureWorkflows(configuration);
    for (let index = 0; index < 129; index++)
      await sdk.setFeatureFlagExposure(
        `flag_${String(index).padStart(3, '0')}`,
        'enabled',
      );
    await sdk.log('info', 'trigger');

    const output: MetricOutput[] = [];
    for (let index = 0; index < 128; index++) {
      const metric = await sdk.claimMetric();
      expect(metric).toBeDefined();
      output.push(metric!);
      await sdk.acknowledgeMetric(metric!.id);
    }
    expect(await sdk.claimMetric()).toBeUndefined();
    expect(output.map((metric) => metric.tags.flag).sort()).toEqual(
      Array.from({ length: 128 }, (_, index) =>
        `flag_${String(index).padStart(3, '0')}`,
      ),
    );
    expect(output.every((metric) => metric.tags.variant === 'enabled')).toBe(
      true,
    );
    expect(onDiagnostic).toHaveBeenCalledWith(
      'metric_multi_tag_limit',
      undefined,
    );
    expect(sdk.getStatus().diagnosticCounts.metric_multi_tag_limit).toBe(1);
    await sdk.shutdown();
  });
});
