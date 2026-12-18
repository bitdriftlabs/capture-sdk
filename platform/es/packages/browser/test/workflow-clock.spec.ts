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
  logBeforeInitialize,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowProto as W,
} from '../src/index.js';

function browserGlobals(): void {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const storage = (values: Map<string, string>) => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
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
        currentEntry: { key: 'entry' },
        entries: () => [{ key: 'entry' }],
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

function timeoutWorkflow(): W.WorkflowsConfiguration {
  const matcher = create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'messageMatch',
          value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
            stringValueMatch: create(V.StringValueMatchSchema, {
              operator: V.Operator.EQUALS,
              stringValueMatchType: { case: 'matchValue', value: 'start' },
            }),
          }),
        },
      }),
    },
  });
  return create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: 'backlog-clock',
        execution: create(W.Workflow_ExecutionSchema, {
          executionType: {
            case: 'executionExclusive',
            value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
          },
        }),
        states: [
          create(W.Workflow_StateSchema, {
            id: 'initial',
            transitions: [
              create(W.Workflow_TransitionSchema, {
                targetStateId: 'waiting',
                rule: create(W.Workflow_RuleSchema, {
                  ruleType: {
                    case: 'ruleLogMatch',
                    value: create(W.Workflow_RuleLogMatchSchema, {
                      logMatcher: matcher,
                      count: 1,
                    }),
                  },
                }),
              }),
            ],
          }),
          create(W.Workflow_StateSchema, {
            id: 'waiting',
            timeout: create(W.Workflow_TransitionTimeoutSchema, {
              targetStateId: 'done',
              timeoutMs: 1000n,
              actions: [
                create(W.Workflow_ActionSchema, {
                  actionType: {
                    case: 'actionEmitMetric',
                    value: create(W.Workflow_Action_ActionEmitMetricSchema, {
                      id: 'expired',
                      metricType: {
                        case: 'counter',
                        value: create(
                          W.Workflow_Action_ActionEmitMetric_CounterSchema,
                        ),
                      },
                      valueExtractorType: { case: 'fixed', value: 1 },
                    }),
                  },
                }),
              ],
            }),
          }),
          create(W.Workflow_StateSchema, { id: 'done' }),
        ],
      }),
    ],
  });
}

test('WF-06 initial backlog keeps event time but arms timeout on processing time', async () => {
  browserGlobals();
  let now = 100;
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  let sdk: Awaited<ReturnType<typeof initialize>> | undefined;
  try {
    logBeforeInitialize('info', 'start');
    now = 5_000;
    logBeforeInitialize('info', 'noise');
    now = 10_000;
    const metrics: string[] = [];
    sdk = await initialize({
      appId: `backlog-clock-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      onMetric: (name, value) => metrics.push(`${name}=${value}`),
    });
    await sdk.configureWorkflows(timeoutWorkflow());
    expect(metrics).toEqual([]);
    const history = await sdk
      .capture()
      .then((batch) => sdk!.readCapture(batch));
    expect(history.slice(0, 2).map((log) => log.timestampMs)).toEqual([
      100, 5_000,
    ]);
    now = 10_999;
    await sdk.log('info', 'noise');
    expect(metrics).toEqual([]);
    now = 11_000;
    await sdk.log('info', 'noise');
    expect(metrics).toEqual(['expired=1']);
  } finally {
    await sdk?.shutdown();
    clock.mockRestore();
  }
});
