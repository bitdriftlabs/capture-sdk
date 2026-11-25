// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create } from '@bufbuild/protobuf';
import {
  compileWorkflows,
  decodeWorkflows,
  encodeWorkflows,
  IndexedDbLogStore,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowEngine,
  WorkflowProto as W,
} from '../src/index.js';
import type { FieldValue } from '../src/types.js';

// WF-03: cases follow shared-core/bd-log-matcher/src/json_path_test.rs and
// json_string_matcher_test.rs. Every assertion exercises the capture action.
function configuration(
  path: Array<string | number>,
  value: string,
  operator = V.Operator.EQUALS,
) {
  const tokens = path.map((segment) =>
    create(V.JsonPathValueMatch_KeyOrIndexSchema, {
      keyOrIndex:
        typeof segment === 'string'
          ? { case: 'key', value: segment }
          : { case: 'index', value: segment },
    }),
  );
  const matcher = create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'tagMatch',
          value: create(L.LogMatcher_BaseLogMatcher_TagMatchSchema, {
            tagKey: 'payload',
            valueMatch: {
              case: 'jsonValueMatch',
              value: create(V.JsonPathValueMatchSchema, {
                operator,
                matchValue: value,
                keyOrIndex: tokens,
              }),
            },
          }),
        },
      }),
    },
  });
  const transition = create(W.Workflow_TransitionSchema, {
    targetStateId: 'end',
    rule: create(W.Workflow_RuleSchema, {
      ruleType: {
        case: 'ruleLogMatch',
        value: create(W.Workflow_RuleLogMatchSchema, {
          logMatcher: matcher,
          count: 1,
        }),
      },
    }),
    actions: [
      create(W.Workflow_ActionSchema, {
        actionType: {
          case: 'actionFlushBuffers',
          value: create(W.Workflow_Action_ActionFlushBuffersSchema, {
            id: 'capture',
          }),
        },
      }),
    ],
  });
  return create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: 'json-path',
        states: [
          create(W.Workflow_StateSchema, {
            id: 'start',
            transitions: [transition],
          }),
          create(W.Workflow_StateSchema, { id: 'end' }),
        ],
        execution: create(W.Workflow_ExecutionSchema, {
          executionType: {
            case: 'executionExclusive',
            value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
          },
        }),
      }),
    ],
  });
}

function captures(
  path: Array<string | number>,
  value: string,
  payload?: FieldValue,
  operator = V.Operator.EQUALS,
) {
  const engine = new WorkflowEngine(() => 0);
  engine.configure(
    compileWorkflows(
      decodeWorkflows(encodeWorkflows(configuration(path, value, operator))),
    ),
  );
  return engine
    .process({
      id: 'event',
      sessionId: 'session',
      tabId: 'tab',
      timestampMs: 100,
      level: 'info',
      message: 'request',
      fields: payload === undefined ? {} : { payload },
      bytes: 100,
    })
    .some((effect) => effect.action.type === 'capture');
}

describe('WF-03 canonical JSON-path workflow matcher', () => {
  it.each([
    [['user', 'plan'], 'pro', '{"user":{"plan":"pro"}}', true],
    [['user', 'plan'], 'pro', '{"user":{"plan":"basic"}}', false],
    [['items', 0, 'id'], 'shirt', '{"items":[{"id":"shirt"}]}', true],
    [['items', 1, 'name'], 'one', '{"items":["zero",{"name":"one"}]}', true],
    [['enabled'], 'true', '{"enabled":true}', true],
    [['count'], '42', '{"count":42}', true],
    [['count'], '42', '{"count":null}', false],
    [['items', -1], 'last', '{"items":["first","last"]}', false],
    [['missing'], 'value', '{"other":"value"}', false],
  ] as Array<[Array<string | number>, string, string, boolean]>)(
    'selects capture for path %j in %s',
    (path, value, payload, expected) => {
      expect(captures(path, value, payload)).toBe(expected);
    },
  );

  it('uses the first duplicate key and ignores trailing malformed siblings', () => {
    expect(
      captures(['value'], 'first', '{"value":"first","value":"second"}'),
    ).toBe(true);
    expect(captures(['value'], 'ok', '{"value":"ok","broken":[1,]}')).toBe(
      true,
    );
    expect(captures(['value'], 'ok', '{"value":"ok"} trailing')).toBe(true);
    expect(captures(['value'], 'ok', '{"broken":[1,],"value":"ok"}')).toBe(
      false,
    );
    expect(captures(['value'], 'ok', '{"broken":"\\uD800","value":"ok"}')).toBe(
      false,
    );
  });

  it('decodes escaped keys and values while enforcing the depth limit', () => {
    expect(
      captures(
        ['snowman ☃', 'value'],
        '🚀',
        '{"snowman \\u2603":{"value":"\\uD83D\\uDE80"}}',
      ),
    ).toBe(true);
    expect(
      captures(
        Array(128).fill(0),
        'true',
        `${'['.repeat(128)}true${']'.repeat(128)}`,
      ),
    ).toBe(true);
    expect(
      captures(
        Array(129).fill(0),
        'true',
        `${'['.repeat(129)}true${']'.repeat(129)}`,
      ),
    ).toBe(false);
  });

  it('WF-03 does not match missing paths for not-equals and evaluates regex on string values', () => {
    expect(
      captures(
        ['missing'],
        'value',
        '{"other":"value"}',
        V.Operator.NOT_EQUALS,
      ),
    ).toBe(false);
    expect(
      captures(['missing'], 'value', undefined, V.Operator.NOT_EQUALS),
    ).toBe(false);
    expect(
      captures(['value'], '^ok-\\d+$', '{"value":"ok-42"}', V.Operator.REGEX),
    ).toBe(true);
    expect(
      captures(['value'], '^ok-\\d+$', '{"value":"other"}', V.Operator.REGEX),
    ).toBe(false);
  });

  it('matches nested structured object and array fields, including negative indexes', () => {
    const payload = { items: [{ inner: 'first' }, { inner: 'last' }] };
    expect(captures(['items', 0, 'inner'], 'first', payload)).toBe(true);
    expect(captures(['items', -1, 'inner'], 'last', payload)).toBe(true);
    expect(captures(['items', -3, 'inner'], 'last', payload)).toBe(false);
    expect(captures(['items', 0, 'missing'], 'first', payload)).toBe(false);
    expect(captures(['items', 0], 'first', payload)).toBe(false);
  });

  it('does not convert structured number or boolean leaves into matcher strings', () => {
    const payload = { count: 42, enabled: true, empty: null };
    expect(captures(['count'], '42', payload)).toBe(false);
    expect(captures(['enabled'], 'true', payload)).toBe(false);
    expect(captures(['empty'], 'null', payload)).toBe(false);
  });

  it('recovers a structured field from IndexedDB and matches it to a capture action', async () => {
    const namespace = `json-path-${crypto.randomUUID()}`;
    const store = await IndexedDbLogStore.open(namespace, 1024 * 1024, 60_000);
    const log = {
      id: 'event',
      sessionId: 'session',
      tabId: 'tab',
      timestampMs: 100,
      level: 'info' as const,
      message: 'request',
      fields: { payload: { items: [{ id: 'shirt' }] } },
      bytes: 100,
    };
    await store.append(log);
    store.close();
    const reopened = await IndexedDbLogStore.open(
      namespace,
      1024 * 1024,
      60_000,
    );
    const batch = await reopened.capture('session', 101);
    const [recovered] = await reopened.readBatch(batch);
    const engine = new WorkflowEngine(() => 0);
    engine.configure(
      compileWorkflows(configuration(['items', 0, 'id'], 'shirt')),
    );
    expect(
      engine.process(recovered).map((effect) => effect.action.type),
    ).toEqual(['capture']);
    reopened.close();
  });
});
