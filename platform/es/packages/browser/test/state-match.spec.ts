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
  initialize,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowEngine,
  WorkflowProto as W,
} from '../src/index.js';
import { StateScope } from '../src/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import { StateValueMatchSchema } from '../src/generated/bitdrift_public/protobuf/state/v1/matcher_pb.js';
import { SaveFieldSchema } from '../src/generated/bitdrift_public/protobuf/workflow/v1/save_field_pb.js';
import type { BrowserLog } from '../src/types.js';

// Reserved wire value, intentionally absent from the generated enum.
const removedScope = 2 as StateScope;

function configuration(
  scope: StateScope,
  key: string,
  predicate = create(StateValueMatchSchema, {
    valueMatch: {
      case: 'stringValueMatch',
      value: create(V.StringValueMatchSchema, {
        operator: V.Operator.EQUALS,
        stringValueMatchType: { case: 'matchValue', value: 'enabled' },
      }),
    },
  }),
): W.WorkflowsConfiguration {
  const matcher = create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'stateMatch',
          value: create(L.LogMatcher_BaseLogMatcher_StateMatchSchema, {
            scope,
            stateKey: key,
            stateValueMatch: predicate,
          }),
        },
      }),
    },
  });
  return create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: 'feature-state',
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
                      logMatcher: matcher,
                      count: 1,
                    }),
                  },
                }),
                actions: [
                  create(W.Workflow_ActionSchema, {
                    actionType: {
                      case: 'actionEmitMetric',
                      value: create(W.Workflow_Action_ActionEmitMetricSchema, {
                        id: 'exposed',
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
            ],
          }),
          create(W.Workflow_StateSchema, { id: 'end' }),
        ],
      }),
    ],
  });
}

const event: BrowserLog = {
  id: 'log',
  sessionId: 'session',
  tabId: 'tab',
  timestampMs: 100,
  level: 'info',
  message: 'anything',
  fields: {},
  bytes: 100,
};

describe('ID-03/WF-04 feature-flag state predicates on incoming logs', () => {
  it('emits a counter only while the scoped flag matches, including after a session reset', () => {
    const engine = new WorkflowEngine();
    engine.configure(
      compileWorkflows(configuration(StateScope.FEATURE_FLAG, 'checkout')),
    );
    expect(engine.process(event)).toEqual([]);
    engine.setState(StateScope.FEATURE_FLAG, 'checkout', 'disabled');
    expect(engine.process({ ...event, id: 'wrong' })).toEqual([]);
    engine.setState(StateScope.FEATURE_FLAG, 'checkout', 'enabled');
    expect(
      engine
        .process({ ...event, id: 'matched' })
        .map((effect) => effect.action.type),
    ).toEqual(['metric']);
    engine.setState(StateScope.FEATURE_FLAG, 'checkout', undefined);
    expect(
      engine.process({ ...event, id: 'cleared', sessionId: 'other' }),
    ).toEqual([]);
  });

  it('enforces native strict int32 parsing for scoped state', () => {
    const predicate = create(StateValueMatchSchema, {
      valueMatch: {
        case: 'intValueMatch',
        value: create(V.IntValueMatchSchema, {
          operator: V.Operator.EQUALS,
          intValueMatchType: { case: 'matchValue', value: 13 },
        }),
      },
    });
    const engine = new WorkflowEngine();
    engine.configure(
      compileWorkflows(
        configuration(StateScope.FEATURE_FLAG, 'count', predicate),
      ),
    );
    engine.setState(StateScope.FEATURE_FLAG, 'count', '13.9');
    expect(engine.process(event)).toEqual([]);
    engine.setState(StateScope.FEATURE_FLAG, 'count', '2147483648');
    expect(engine.process({ ...event, id: 'overflow' })).toEqual([]);
    engine.setState(StateScope.FEATURE_FLAG, 'count', '13');
    expect(engine.process({ ...event, id: 'matched' })).toHaveLength(1);
  });

  it.each([StateScope.UNSPECIFIED, removedScope])(
    'rejects unsupported state scope %i',
    (scope) => {
      expect(() => compileWorkflows(configuration(scope, 'internal'))).toThrow(
        'invalid state scope or key',
      );
    },
  );

  it('rejects the removed scope in workflow checkpoints and direct updates', () => {
    const engine = new WorkflowEngine();
    const checkpoint = engine.snapshot();
    checkpoint.state = [[`${removedScope}:checkout`, 'enabled']];
    expect(engine.restore(checkpoint)).toBe(false);
    expect(() => engine.setState(removedScope, 'checkout', 'enabled')).toThrow(
      'unsupported state scope',
    );
  });

  it('only extracts metric tags and multi-tags from feature flags', () => {
    const config = configuration(StateScope.FEATURE_FLAG, 'checkout');
    const metric =
      config.workflows[0].states[0].transitions[0].actions[0].actionType;
    if (metric.case !== 'actionEmitMetric') throw new Error('invalid fixture');
    const state = create(W.Workflow_StateExtractedSchema, {
      scope: StateScope.FEATURE_FLAG,
      key: 'checkout',
    });
    metric.value.tags.push(
      create(W.Workflow_Action_TagSchema, {
        name: 'variant',
        tagType: { case: 'stateExtracted', value: state },
      }),
    );
    metric.value.multiTag = create(W.MultiTagSchema, {
      scope: StateScope.FEATURE_FLAG,
      keyTagName: 'flag',
      valueTagName: 'value',
    });
    expect(() => compileWorkflows(config)).not.toThrow();
    state.scope = removedScope;
    expect(() => compileWorkflows(config)).toThrow('metric state tag scope');
    state.scope = StateScope.FEATURE_FLAG;
    metric.value.multiTag.scope = removedScope;
    expect(() => compileWorkflows(config)).toThrow('metric multi-tag scope');
  });

  it('connects the public exposure API to a durable workflow counter', async () => {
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
    const sdk = await initialize({
      appId: `state-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    await sdk.configureWorkflows(
      configuration(
        StateScope.FEATURE_FLAG,
        'checkout',
        create(StateValueMatchSchema, {
          valueMatch: {
            case: 'stringValueMatch',
            value: create(V.StringValueMatchSchema, {
              operator: V.Operator.EQUALS,
              stringValueMatchType: { case: 'matchValue', value: 'true' },
            }),
          },
        }),
      ),
    );
    sdk.setFeatureFlagExposure('checkout', false);
    await sdk.log('info', 'not exposed');
    expect(await sdk.claimMetric()).toBeUndefined();
    sdk.setFeatureFlagExposure('checkout', true);
    await sdk.log('info', 'exposed');
    expect(await sdk.claimMetric()).toMatchObject({
      name: 'exposed',
      value: 1,
    });
    await sdk.clearFeatureFlagExposure('checkout');
    await sdk.log('info', 'exposure cleared');
    expect(await sdk.claimMetric()).toBeUndefined();
    await sdk.shutdown();
  });
});

describe('WF-04 state-change transition rules', () => {
  const value = (expected: string) =>
    create(StateValueMatchSchema, {
      valueMatch: {
        case: 'stringValueMatch',
        value: create(V.StringValueMatchSchema, {
          operator: V.Operator.EQUALS,
          stringValueMatchType: { case: 'matchValue', value: expected },
        }),
      },
    });

  function stateChangeConfiguration(): W.WorkflowsConfiguration {
    const result = configuration(StateScope.FEATURE_FLAG, 'checkout');
    result.workflows[0].states[0].transitions[0].rule = create(
      W.Workflow_RuleSchema,
      {
        ruleType: {
          case: 'ruleStateChangeMatch',
          value: create(W.Workflow_RuleStateChangeMatchSchema, {
            scope: StateScope.FEATURE_FLAG,
            key: 'checkout',
            previousValue: value('disabled'),
            newValue: value('enabled'),
          }),
        },
      },
    );
    return result;
  }

  it('fires only for a changed scoped key with matching old/new values', () => {
    const engine = new WorkflowEngine();
    engine.configure(compileWorkflows(stateChangeConfiguration()));
    expect(engine.process(event)).toEqual([]);
    expect(
      engine.processStateChange(
        StateScope.FEATURE_FLAG,
        'checkout',
        'disabled',
        {
          ...event,
          id: 'state-1',
        },
      ),
    ).toEqual([]);
    expect(
      engine.processStateChange(StateScope.SYSTEM, 'checkout', 'enabled', {
        ...event,
        id: 'wrong-scope',
      }),
    ).toEqual([]);
    expect(
      engine
        .processStateChange(StateScope.FEATURE_FLAG, 'checkout', 'enabled', {
          ...event,
          id: 'state-2',
        })
        .map((effect) => effect.action.type),
    ).toEqual(['metric']);
    expect(
      engine.processStateChange(
        StateScope.FEATURE_FLAG,
        'checkout',
        'enabled',
        {
          ...event,
          id: 'unchanged',
        },
      ),
    ).toEqual([]);
    expect(engine.process({ ...event, id: 'ordinary-log' })).toEqual([]);
  });

  it('restores scoped state and run progress from a checkpoint', () => {
    const config = stateChangeConfiguration();
    const first = new WorkflowEngine();
    first.configure(compileWorkflows(config));
    first.process(event);
    first.processStateChange(StateScope.FEATURE_FLAG, 'checkout', 'disabled', {
      ...event,
      id: 'state-1',
    });
    const resumed = new WorkflowEngine();
    resumed.configure(compileWorkflows(config));
    expect(resumed.restore(first.snapshot(), 'session')).toBe(true);
    expect(resumed.getState(StateScope.FEATURE_FLAG, 'checkout')).toBe(
      'disabled',
    );
    expect(
      resumed
        .processStateChange(StateScope.FEATURE_FLAG, 'checkout', 'enabled', {
          ...event,
          id: 'state-2',
        })
        .map((effect) => effect.action.type),
    ).toEqual(['metric']);
  });

  it('extracts metadata fields from a state-change transition', () => {
    const configured = stateChangeConfiguration();
    configured.workflows[0].states[0].transitions[0].extensions.push(
      create(W.Workflow_TransitionExtensionSchema, {
        extensionType: {
          case: 'saveField',
          value: create(SaveFieldSchema, {
            id: 'saved-region',
            saveFieldType: { case: 'fieldName', value: 'region' },
          }),
        },
      }),
    );
    const engine = new WorkflowEngine();
    engine.configure(compileWorkflows(configured));
    engine.process(event);
    engine.processStateChange(StateScope.FEATURE_FLAG, 'checkout', 'disabled', {
      ...event,
      id: 'disabled',
    });
    const effects = engine.processStateChange(
      StateScope.FEATURE_FLAG,
      'checkout',
      'enabled',
      { ...event, id: 'enabled', fields: { region: 'us' } },
    );
    expect(effects).toHaveLength(1);
    expect(effects[0].savedFields).toEqual({ 'saved-region': 'us' });
  });

  it('rejects state-change rules for the removed scope', () => {
    const config = stateChangeConfiguration();
    const rule = config.workflows[0].states[0].transitions[0].rule?.ruleType;
    if (rule?.case !== 'ruleStateChangeMatch')
      throw new Error('invalid fixture');
    rule.value.scope = removedScope;
    expect(() => compileWorkflows(config)).toThrow('state-change scope');
  });

  it('rejects a missing required new-state matcher', () => {
    const config = stateChangeConfiguration();
    const rule = config.workflows[0].states[0].transitions[0].rule?.ruleType;
    if (rule?.case !== 'ruleStateChangeMatch')
      throw new Error('invalid fixture');
    rule.value.newValue = undefined;
    expect(() => compileWorkflows(config)).toThrow(
      'state-change scope, key, or new value',
    );
  });

  it('persists the SDK state transition and metric without uploading a synthetic log', async () => {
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
    const options = {
      appId: `state-change-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    };
    const sdk = await initialize(options);
    const configured = stateChangeConfiguration();
    const stateRule =
      configured.workflows[0].states[0].transitions[0].rule?.ruleType;
    if (stateRule?.case !== 'ruleStateChangeMatch')
      throw new Error('invalid state-change fixture');
    stateRule.value.logMatcher = create(L.LogMatcherSchema, {
      matcher: {
        case: 'baseMatcher',
        value: create(L.LogMatcher_BaseLogMatcherSchema, {
          matchType: {
            case: 'tagMatch',
            value: create(L.LogMatcher_BaseLogMatcher_TagMatchSchema, {
              tagKey: 'region',
              valueMatch: {
                case: 'stringValueMatch',
                value: create(V.StringValueMatchSchema, {
                  operator: V.Operator.EQUALS,
                  stringValueMatchType: { case: 'matchValue', value: 'us' },
                }),
              },
            }),
          },
        }),
      },
    });
    const metric =
      configured.workflows[0].states[0].transitions[0].actions[0].actionType;
    if (metric.case !== 'actionEmitMetric')
      throw new Error('invalid metric fixture');
    metric.value.tags.push(
      create(W.Workflow_Action_TagSchema, {
        name: 'region',
        tagType: {
          case: 'fieldExtracted',
          value: create(W.Workflow_FieldExtractedSchema, {
            fieldName: 'region',
          }),
        },
      }),
    );
    configured.workflows[0].states[0].transitions[0].actions.push(
      create(W.Workflow_ActionSchema, {
        actionType: {
          case: 'actionFlushBuffers',
          value: create(W.Workflow_Action_ActionFlushBuffersSchema, {
            id: 'state-capture',
          }),
        },
      }),
    );
    await sdk.configureWorkflows(configured);
    await sdk.log('info', 'retained');
    sdk.addField('region', 'eu');
    await sdk.setFeatureFlagExposure('checkout', 'disabled');
    expect(await sdk.claimMetric()).toBeUndefined();
    await sdk.setFeatureFlagExposure('checkout', 'enabled');
    expect(await sdk.claimMetric()).toBeUndefined();
    await sdk.setFeatureFlagExposure('checkout', 'disabled');
    sdk.addField('region', 'us');
    await sdk.setFeatureFlagExposure('checkout', 'enabled');
    expect(await sdk.claimMetric()).toMatchObject({
      name: 'exposed',
      value: 1,
      sessionId: sdk.sessionId,
      tags: { region: 'us' },
    });
    const capture = await sdk.claimCapture();
    expect(capture).toMatchObject({ eventIds: [expect.any(String)] });
    await sdk.shutdown();
    const sessionKey = [...session.keys()].find((key) =>
      key.startsWith('bitdrift-session-'),
    );
    if (!sessionKey) throw new Error('missing session fixture');
    const saved = JSON.parse(session.get(sessionKey)!) as Record<
      string,
      unknown
    >;
    session.set(
      sessionKey,
      JSON.stringify({
        ...saved,
        historyKeys: ['entry'],
        handoffDocumentId: sdk.session.documentId,
      }),
    );
    const resumed = await initialize(options);
    expect(
      resumed.workflows.getState(StateScope.FEATURE_FLAG, 'checkout'),
    ).toBe('enabled');
    await resumed.shutdown();
  });
});
