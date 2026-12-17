// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create, fromBinary } from '@bufbuild/protobuf';
import {
  initialize,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowProto as W,
} from '../src/index.js';
import { LogSchema } from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import {
  FilterSchema,
  FiltersConfigurationSchema,
  Filter_TransformSchema,
  Filter_Transform_SetFieldSchema,
  Filter_Transform_SetField_SetFieldValueSchema,
  Filter_Transform_SetField_FieldType,
} from '../src/generated/bitdrift_public/protobuf/filter/v1/filter_pb.js';
import { FilterChain } from '../src/filter-config.js';
import type { LogStore } from '../src/types.js';
import type { WorkflowDefinition } from '../src/workflow.js';
import { encodeCaptureUpload } from '../src/wire.js';

function browserGlobals(): void {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage,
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

const source: WorkflowDefinition = {
  id: 'source',
  execution: 'exclusive',
  states: [
    {
      id: 'start',
      transitions: [
        {
          to: 'done',
          matcher: {
            type: 'message',
            predicate: { op: 'equals', value: 'trigger' },
          },
          actions: [
            {
              type: 'generatedLog',
              id: 'derived-id',
              message: 'derived',
            },
          ],
        },
      ],
    },
    { id: 'done', transitions: [] },
  ],
};

function canonicalConfiguration(): W.WorkflowsConfiguration {
  const stringMatch = (value: string) =>
    create(V.StringValueMatchSchema, {
      operator: V.Operator.EQUALS,
      stringValueMatchType: { case: 'matchValue', value },
    });
  const base = (matchType: L.LogMatcher_BaseLogMatcher['matchType']) =>
    create(L.LogMatcherSchema, {
      matcher: {
        case: 'baseMatcher',
        value: create(L.LogMatcher_BaseLogMatcherSchema, { matchType }),
      },
    });
  const messageMatcher = base({
    case: 'messageMatch',
    value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
      stringValueMatch: stringMatch('trigger'),
    }),
  });
  const generatedIdMatcher = base({
    case: 'tagMatch',
    value: create(L.LogMatcher_BaseLogMatcher_TagMatchSchema, {
      tagKey: '_generate_log_id',
      valueMatch: {
        case: 'stringValueMatch',
        value: stringMatch('derived-id'),
      },
    }),
  });
  const transition = (matcher: L.LogMatcher, action: W.Workflow_Action) =>
    create(W.Workflow_TransitionSchema, {
      targetStateId: 'done',
      rule: create(W.Workflow_RuleSchema, {
        ruleType: {
          case: 'ruleLogMatch',
          value: create(W.Workflow_RuleLogMatchSchema, {
            logMatcher: matcher,
            count: 1,
          }),
        },
      }),
      actions: [action],
    });
  const workflow = (id: string, edge: W.Workflow_Transition) =>
    create(W.WorkflowSchema, {
      id,
      execution: create(W.Workflow_ExecutionSchema, {
        executionType: {
          case: 'executionExclusive',
          value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
        },
      }),
      states: [
        create(W.Workflow_StateSchema, {
          id: 'start',
          transitions: [edge],
        }),
        create(W.Workflow_StateSchema, { id: 'done' }),
      ],
    });
  return create(W.WorkflowsConfigurationSchema, {
    workflows: [
      workflow(
        'source',
        transition(
          messageMatcher,
          create(W.Workflow_ActionSchema, {
            actionType: {
              case: 'actionGenerateLog',
              value: create(W.Workflow_Action_ActionGenerateLogSchema, {
                id: 'derived-id',
                message: 'derived',
              }),
            },
          }),
        ),
      ),
      workflow(
        'consumer',
        transition(
          generatedIdMatcher,
          create(W.Workflow_ActionSchema, {
            actionType: {
              case: 'actionEmitMetric',
              value: create(W.Workflow_Action_ActionEmitMetricSchema, {
                id: 'chained',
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
        ),
      ),
    ],
  });
}

test('WF-08 generated-log identity feeds another workflow without entering upload fields', async () => {
  browserGlobals();
  const metrics: string[] = [];
  const sdk = await initialize({
    appId: `generated-chain-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
    onMetric: (name, value) => metrics.push(`${name}=${value}`),
  });
  try {
    await sdk.configureWorkflows(canonicalConfiguration());
    await sdk.log('info', 'trigger');
    expect(metrics).toEqual(['chained=1']);
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(logs.map((log) => log.message)).toEqual(['trigger', 'derived']);
    expect(logs[1]).toMatchObject({ generatedLogId: 'derived-id' });
    expect(logs[1].fields).not.toHaveProperty('_generate_log_id');
    const request = encodeCaptureUpload(batch, logs, 'buffer');
    if (request.requestType.case !== 'logUpload')
      throw new Error('missing log upload');
    const wire = fromBinary(LogSchema, request.requestType.value.protoLogs[1]);
    expect(wire.fields.map((field) => field.key)).not.toContain(
      '_generate_log_id',
    );
    await sdk.log('info', 'derived');
    expect(metrics).toEqual(['chained=1']);
  } finally {
    await sdk.shutdown();
  }
});

test('WF-03/WF-08 generated SPAN log matches its canonical log_type', async () => {
  browserGlobals();
  const metrics: string[] = [];
  const sdk = await initialize({
    appId: `generated-span-type-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
    onMetric: (name, value) => metrics.push(`${name}=${value}`),
  });
  try {
    const configuration = canonicalConfiguration();
    const generated =
      configuration.workflows[0].states[0].transitions[0].actions[0].actionType;
    if (generated.case !== 'actionGenerateLog')
      throw new Error('invalid generated-log fixture');
    generated.value.logType = 8;
    const consumer =
      configuration.workflows[1].states[0].transitions[0].rule?.ruleType;
    if (consumer?.case !== 'ruleLogMatch')
      throw new Error('invalid consumer fixture');
    consumer.value.logMatcher = create(L.LogMatcherSchema, {
      matcher: {
        case: 'baseMatcher',
        value: create(L.LogMatcher_BaseLogMatcherSchema, {
          matchType: {
            case: 'tagMatch',
            value: create(L.LogMatcher_BaseLogMatcher_TagMatchSchema, {
              tagKey: 'log_type',
              valueMatch: {
                case: 'intValueMatch',
                value: create(V.IntValueMatchSchema, {
                  operator: V.Operator.EQUALS,
                  intValueMatchType: { case: 'matchValue', value: 8 },
                }),
              },
            }),
          },
        }),
      },
    });
    await sdk.configureWorkflows(configuration);
    await sdk.log('info', 'trigger');
    expect(metrics).toEqual(['chained=1']);
    await sdk.log('info', 'forged', { log_type: 8 });
    expect(metrics).toEqual(['chained=1']);
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(logs.map((log) => [log.message, log.logType ?? 0])).toEqual([
      ['trigger', 0],
      ['derived', 8],
      ['forged', 0],
    ]);
  } finally {
    await sdk.shutdown();
  }
});

test('WF-08 generated-log recursion stops at the configured depth', async () => {
  browserGlobals();
  const diagnostics: string[] = [];
  const sdk = await initialize({
    appId: `generated-depth-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
    onDiagnostic: (code) => diagnostics.push(code),
  });
  try {
    const loop: WorkflowDefinition = structuredClone(source);
    loop.states[0].transitions[0].matcher = {
      type: 'message',
      predicate: { op: 'regex', value: '^(trigger|derived)$' },
    };
    sdk.configurePreviewWorkflows([loop]);
    await sdk.log('info', 'trigger');
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(logs.map((log) => log.message)).toEqual([
      'trigger',
      ...Array(8).fill('derived'),
    ]);
    expect(
      diagnostics.filter((code) => code === 'generated_log_limit'),
    ).toHaveLength(1);
  } finally {
    await sdk.shutdown();
  }
});

test('LOG-08 rejects oversized generated messages before committing an output', async () => {
  browserGlobals();
  const diagnostics: string[] = [];
  const sdk = await initialize({
    appId: `generated-size-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
    maxLogBytes: 600,
    onDiagnostic: (code) => diagnostics.push(code),
  });
  try {
    const workflow = structuredClone(source);
    workflow.states[0].transitions[0].actions[0] = {
      type: 'generatedLog',
      message: 'x'.repeat(1000),
    };
    sdk.configurePreviewWorkflows([workflow]);
    await sdk.log('info', 'trigger');
    const store = (sdk as unknown as { store: LogStore }).store;
    expect(await store.loadGeneratedLogs(sdk.tabId)).toEqual([]);
    const batch = await sdk.capture();
    expect((await sdk.readCapture(batch)).map((log) => log.message)).toEqual([
      'trigger',
    ]);
    expect(diagnostics).toContain('generated_log_too_large');
  } finally {
    await sdk.shutdown();
  }
});

test('LOG-08 rejects generated logs that exceed the field limit', async () => {
  browserGlobals();
  const diagnostics: string[] = [];
  const sdk = await initialize({
    appId: `generated-fields-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
    maxFieldsPerLog: 1,
    onDiagnostic: (code) => diagnostics.push(code),
  });
  try {
    const workflow = structuredClone(source);
    workflow.states[0].transitions[0].actions[0] = {
      type: 'generatedLog',
      message: 'derived',
      fields: { first: 'one', second: 'two' },
    };
    sdk.configurePreviewWorkflows([workflow]);
    await sdk.log('info', 'trigger');
    const batch = await sdk.capture();
    expect((await sdk.readCapture(batch)).map((log) => log.message)).toEqual([
      'trigger',
    ]);
    expect(diagnostics).toContain('generated_log_field_limit');
  } finally {
    await sdk.shutdown();
  }
});

test('LOG-08 discards pending generated output when a filter expands it past the size limit', async () => {
  browserGlobals();
  const diagnostics: string[] = [];
  const sdk = await initialize({
    appId: `generated-filter-size-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
    maxLogBytes: 600,
    onDiagnostic: (code) => diagnostics.push(code),
  });
  try {
    const matcher = create(L.LogMatcherSchema, {
      matcher: {
        case: 'baseMatcher',
        value: create(L.LogMatcher_BaseLogMatcherSchema, {
          matchType: {
            case: 'messageMatch',
            value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
              stringValueMatch: create(V.StringValueMatchSchema, {
                operator: V.Operator.EQUALS,
                stringValueMatchType: {
                  case: 'matchValue',
                  value: 'derived',
                },
              }),
            }),
          },
        }),
      },
    });
    const filters = FilterChain.compile(
      create(FiltersConfigurationSchema, {
        filters: [
          create(FilterSchema, {
            matcher,
            transforms: [
              create(Filter_TransformSchema, {
                transformType: {
                  case: 'setField',
                  value: create(Filter_Transform_SetFieldSchema, {
                    name: 'expanded',
                    fieldType: Filter_Transform_SetField_FieldType.CAPTURED,
                    allowOverride: true,
                    value: create(
                      Filter_Transform_SetField_SetFieldValueSchema,
                      {
                        value: { case: 'stringValue', value: 'x'.repeat(1000) },
                      },
                    ),
                  }),
                },
              }),
            ],
          }),
        ],
      }),
    );
    await sdk.configureWorkflows(canonicalConfiguration(), undefined, filters);
    await sdk.log('info', 'trigger');
    const store = (sdk as unknown as { store: LogStore }).store;
    expect(await store.loadGeneratedLogs(sdk.tabId)).toEqual([]);
    const batch = await sdk.capture();
    expect((await sdk.readCapture(batch)).map((log) => log.message)).toEqual([
      'trigger',
    ]);
    expect(diagnostics).toContain('generated_log_too_large');
  } finally {
    await sdk.shutdown();
  }
});
