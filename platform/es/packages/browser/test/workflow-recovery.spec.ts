// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create } from '@bufbuild/protobuf';
import {
  encodeCaptureUpload,
  initialize,
  logBeforeInitialize,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowProto as W,
} from '../src/index.js';
import { fromBinary } from '@bufbuild/protobuf';
import { LogSchema } from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import type { BrowserLog, GeneratedLogOutput, LogStore } from '../src/types.js';
import { StateScope } from '../src/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import {
  ClientStateUpdateSchema,
  ClientStateUpdate_SetClientStateSchema,
} from '../src/generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import { StateValueSchema } from '../src/generated/bitdrift_public/protobuf/state/v1/state_payload_pb.js';

function message(text: string): L.LogMatcher {
  return create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'messageMatch',
          value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
            stringValueMatch: create(V.StringValueMatchSchema, {
              operator: V.Operator.EQUALS,
              stringValueMatchType: { case: 'matchValue', value: text },
            }),
          }),
        },
      }),
    },
  });
}

function transition(
  to: string,
  text: string,
  actions: W.Workflow_Action[] = [],
): W.Workflow_Transition {
  return create(W.Workflow_TransitionSchema, {
    targetStateId: to,
    rule: create(W.Workflow_RuleSchema, {
      ruleType: {
        case: 'ruleLogMatch',
        value: create(W.Workflow_RuleLogMatchSchema, {
          logMatcher: message(text),
          count: 1,
        }),
      },
    }),
    actions,
  });
}

const captureAction = create(W.Workflow_ActionSchema, {
  actionType: {
    case: 'actionFlushBuffers',
    value: create(W.Workflow_Action_ActionFlushBuffersSchema, {
      id: 'capture',
    }),
  },
});

const metricAction = create(W.Workflow_ActionSchema, {
  actionType: {
    case: 'actionEmitMetric',
    value: create(W.Workflow_Action_ActionEmitMetricSchema, {
      id: 'recovered-counter',
      metricType: {
        case: 'counter',
        value: create(W.Workflow_Action_ActionEmitMetric_CounterSchema),
      },
      valueExtractorType: {
        case: 'fieldExtracted',
        value: create(W.Workflow_FieldExtractedSchema, { fieldName: 'amount' }),
      },
      tags: [
        create(W.Workflow_Action_TagSchema, {
          name: 'amount',
          tagType: {
            case: 'fieldExtracted',
            value: create(W.Workflow_FieldExtractedSchema, {
              fieldName: 'amount',
            }),
          },
        }),
        create(W.Workflow_Action_TagSchema, {
          name: 'body',
          tagType: { case: 'logBodyExtracted', value: true },
        }),
        create(W.Workflow_Action_TagSchema, {
          name: 'variant',
          tagType: {
            case: 'stateExtracted',
            value: create(W.Workflow_StateExtractedSchema, {
              scope: StateScope.FEATURE_FLAG,
              key: 'checkout',
            }),
          },
        }),
      ],
      multiTag: create(W.MultiTagSchema, {
        scope: StateScope.FEATURE_FLAG,
        keyTagName: 'flag',
        valueTagName: 'variant',
        keyRegex: '^(cart|checkout)$',
        valueRegex: '^(control|enabled)$',
      }),
    }),
  },
});

const generatedAction = create(W.Workflow_ActionSchema, {
  actionType: {
    case: 'actionGenerateLog',
    value: create(W.Workflow_Action_ActionGenerateLogSchema, {
      id: 'generated-finish',
      message: 'finish-generated',
      logType: 8,
      fields: [
        create(W.Workflow_Action_ActionGenerateLog_GeneratedFieldSchema, {
          name: 'fixed',
          generatedFieldValueType: {
            case: 'single',
            value: create(
              W.Workflow_Action_ActionGenerateLog_ValueReferenceSchema,
              {
                valueReferenceType: { case: 'fixed', value: 'constant' },
              },
            ),
          },
        }),
        create(W.Workflow_Action_ActionGenerateLog_GeneratedFieldSchema, {
          name: 'source_amount',
          generatedFieldValueType: {
            case: 'single',
            value: create(
              W.Workflow_Action_ActionGenerateLog_ValueReferenceSchema,
              {
                valueReferenceType: {
                  case: 'fieldFromCurrentLog',
                  value: 'amount',
                },
              },
            ),
          },
        }),
        create(W.Workflow_Action_ActionGenerateLog_GeneratedFieldSchema, {
          name: 'sum',
          generatedFieldValueType: {
            case: 'add',
            value: create(
              W.Workflow_Action_ActionGenerateLog_ValueReferencePairSchema,
              {
                lhs: create(
                  W.Workflow_Action_ActionGenerateLog_ValueReferenceSchema,
                  {
                    valueReferenceType: { case: 'fixed', value: '2' },
                  },
                ),
                rhs: create(
                  W.Workflow_Action_ActionGenerateLog_ValueReferenceSchema,
                  {
                    valueReferenceType: {
                      case: 'fieldFromCurrentLog',
                      value: 'amount',
                    },
                  },
                ),
              },
            ),
          },
        }),
      ],
    }),
  },
});

const configuration = create(W.WorkflowsConfigurationSchema, {
  workflows: [
    create(W.WorkflowSchema, {
      id: 'reload',
      execution: create(W.Workflow_ExecutionSchema, {
        executionType: {
          case: 'executionExclusive',
          value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
        },
      }),
      states: [
        create(W.Workflow_StateSchema, {
          id: 'start',
          transitions: [transition('waiting', 'start')],
        }),
        create(W.Workflow_StateSchema, {
          id: 'waiting',
          transitions: [
            transition('end', 'finish', [
              captureAction,
              metricAction,
              generatedAction,
            ]),
          ],
        }),
        create(W.Workflow_StateSchema, { id: 'end' }),
      ],
    }),
  ],
});

describe('WF-08/WF-10/LOG-04/LOG-08 browser workflow recovery', () => {
  it('restores cached configuration and a partial run after a same-tab reload', async () => {
    const local = new Map<string, string>();
    const session = new Map<string, string>();
    const storage = (map: Map<string, string>) => ({
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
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
    const windowListeners = new Map<string, Set<() => void>>();
    Object.defineProperty(globalThis, 'window', {
      value: {
        addEventListener: (name: string, listener: () => void) => {
          const callbacks = windowListeners.get(name) ?? new Set<() => void>();
          callbacks.add(listener);
          windowListeners.set(name, callbacks);
        },
        removeEventListener: (name: string, listener: () => void) => {
          windowListeners.get(name)?.delete(listener);
        },
        location: { origin: 'https://example.test' },
        opener: null,
        navigation: {
          currentEntry: { key: 'same-history-entry' },
          entries: () => [{ key: 'same-history-entry' }],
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
      appId: `recovery-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      onMetric: jest.fn(),
      onDiagnostic: jest.fn(),
    };

    await expect(initialize({ ...options, maxLogBytes: 0 })).rejects.toThrow(
      'invalid browser maxLogBytes',
    );

    const earlyFields = { origin: { page: 'landing' } };
    const earlyTimestamp = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValueOnce(earlyTimestamp);
    logBeforeInitialize('info', 'preinit', earlyFields);
    clock.mockRestore();
    earlyFields.origin.page = 'changed';

    const first = await initialize(options);
    await first.log('info', 'start');
    await first.log('info', 'oversized', { data: 'x'.repeat(70 * 1024) });
    await first.log(
      'info',
      'too-many-fields',
      Object.fromEntries(
        Array.from({ length: 129 }, (_, index) => [`field_${index}`, 'x']),
      ),
    );
    expect(options.onDiagnostic).toHaveBeenCalledWith(
      'log_too_large',
      expect.any(String),
    );
    expect(options.onDiagnostic).toHaveBeenCalledWith('log_field_limit', '129');
    const firstStore = (first as unknown as { store: LogStore }).store;
    const early = (await firstStore.loadUnprocessedLogs(first.tabId)).find(
      (row) => row.message === 'preinit',
    );
    expect(early).toMatchObject({
      timestampMs: earlyTimestamp,
      fields: { origin: { page: 'landing' } },
    });
    expect(
      (await firstStore.loadUnprocessedLogs(first.tabId)).map(
        (row) => row.message,
      ),
    ).toEqual(['preinit', 'start']);
    const save = jest
      .spyOn(firstStore, 'saveWorkflowConfiguration')
      .mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(first.configureWorkflows(configuration)).rejects.toThrow(
      'storage unavailable',
    );
    expect(
      (await firstStore.loadUnprocessedLogs(first.tabId)).map(
        (row) => row.message,
      ),
    ).toEqual(['preinit', 'start']);
    save.mockRestore();
    await first.configureWorkflows(configuration, undefined, undefined, [
      create(ClientStateUpdateSchema, {
        updateType: {
          case: 'setClientState',
          value: create(ClientStateUpdate_SetClientStateSchema, {
            scope: StateScope.SYSTEM,
            stateKey: 'known_entity',
            stateValue: create(StateValueSchema, {
              valueType: { case: 'boolValue', value: true },
            }),
          }),
        },
      }),
    ]);
    expect(first.workflows.getState(StateScope.SYSTEM, 'known_entity')).toBe(
      'true',
    );
    expect(await firstStore.loadUnprocessedLogs(first.tabId)).toEqual([]);
    const payload = { items: [{ id: 'original' }] };
    const context = { region: 'us' };
    const dynamic = { region: 'us', source: 'provider', priority: 'first' };
    const removePrimary = first.addFieldProvider(() => dynamic);
    const removeSecondary = first.addFieldProvider(() => ({
      priority: 'second',
    }));
    const removeFailing = first.addFieldProvider(() => {
      throw new Error('provider failure');
    });
    first.addField('context', context);
    first.addField('source', 'persistent');
    context.region = 'changed';
    const pending = first.log('info', 'structured', { payload, source: 'log' });
    payload.items[0].id = 'changed';
    dynamic.region = 'changed';
    await pending;
    await first.log('info', 'structured-second');
    removePrimary();
    removeSecondary();
    removeFailing();
    expect(options.onDiagnostic).toHaveBeenCalledWith(
      'field_provider_failed',
      'Error: provider failure',
    );
    const sessionId = first.sessionId;
    const source: BrowserLog = {
      id: 'interrupted-parent',
      timestampMs: Date.now(),
      sessionId,
      tabId: first.tabId,
      level: 'info',
      message: 'interrupted-parent',
      fields: {},
      bytes: 100,
    };
    const pendingGenerated: GeneratedLogOutput = {
      id: 'interrupted-parent:generated:0',
      sourceLogId: source.id,
      tabId: first.tabId,
      sessionId,
      timestampMs: source.timestampMs,
      level: 'info',
      message: 'recovered-generated',
      actionId: 'recovered-id',
      fields: {},
      depth: 1,
    };
    await firstStore.commitWorkflowEvent(
      source,
      first.tabId,
      first.workflows.snapshot(),
      0,
      [],
      [pendingGenerated],
    );
    for (const listener of windowListeners.get('pagehide') ?? []) listener();
    await first.shutdown();

    const resumed = await initialize(options);
    expect(resumed.sessionId).toBe(sessionId);
    expect(resumed.workflows.getState(StateScope.SYSTEM, 'known_entity')).toBe(
      'true',
    );
    resumed.setFeatureFlagExposure('checkout', 'enabled');
    resumed.setFeatureFlagExposure('cart', 'control');
    await resumed.log('info', 'finish', { amount: '10' });
    expect(options.onMetric).toHaveBeenCalledTimes(2);
    expect(options.onMetric).toHaveBeenNthCalledWith(
      1,
      'recovered-counter',
      10,
    );
    expect(options.onMetric).toHaveBeenNthCalledWith(
      2,
      'recovered-counter',
      10,
    );
    const batch = await resumed.claimCapture();
    expect(batch).toBeDefined();
    const captured = await resumed.readCapture(batch!);
    expect(captured.map((log) => log.message).sort()).toEqual([
      'finish',
      'interrupted-parent',
      'preinit',
      'recovered-generated',
      'start',
      'structured',
      'structured-second',
    ]);
    const resumedStore = (resumed as unknown as { store: LogStore }).store;
    expect(await resumedStore.loadGeneratedLogs(resumed.tabId)).toEqual([]);
    expect(
      captured.find((log) => log.message === 'recovered-generated'),
    ).toMatchObject({ generatedLogId: 'recovered-id', fields: {} });
    expect(
      captured.find((log) => log.message === 'structured')?.fields,
    ).toMatchObject({
      payload: { items: [{ id: 'original' }] },
      context: { region: 'us' },
      region: 'us',
      source: 'log',
      priority: 'first',
    });
    expect(
      captured.find((log) => log.message === 'structured-second')?.fields,
    ).toMatchObject({ region: 'changed', source: 'persistent' });
    const firstMetric = await resumed.claimMetric();
    const secondMetric = await resumed.claimMetric();
    expect([firstMetric?.tags, secondMetric?.tags]).toEqual([
      { amount: '10', body: 'finish', variant: 'control', flag: 'cart' },
      { amount: '10', body: 'finish', variant: 'enabled', flag: 'checkout' },
    ]);
    expect(firstMetric).toMatchObject({
      sourceLogId: captured.find((log) => log.message === 'finish')?.id,
      workflowId: 'reload',
      sessionId,
      name: 'recovered-counter',
      value: 10,
    });
    expect(await resumed.claimMetric()).toBeUndefined();
    await resumed.acknowledgeMetric(firstMetric!.id);
    await resumed.acknowledgeMetric(secondMetric!.id);
    const all = await resumed.capture();
    const generated = (await resumed.readCapture(all)).find(
      (row) => row.message === 'finish-generated',
    );
    expect(generated).toMatchObject({
      level: 'debug',
      logType: 8,
      fields: { fixed: 'constant', source_amount: '10', sum: '12' },
    });
    const uploaded = encodeCaptureUpload(all, [generated!], 'buffer');
    if (uploaded.requestType.case !== 'logUpload')
      throw new Error('missing upload');
    expect(
      fromBinary(LogSchema, uploaded.requestType.value.protoLogs[0]).logType,
    ).toBe(8);
    await resumed.shutdown();

    for (let index = 0; index < 1002; index += 1)
      logBeforeInitialize('info', `bounded-${index}`);
    const diagnostic = jest.fn();
    const bounded = await initialize({
      ...options,
      appId: `bounded-${crypto.randomUUID()}`,
      onDiagnostic: diagnostic,
    });
    const boundedStore = (bounded as unknown as { store: LogStore }).store;
    const staged = await boundedStore.loadUnprocessedLogs(bounded.tabId);
    expect(staged).toHaveLength(1000);
    expect(staged[0].message).toBe('bounded-2');
    expect(staged[999].message).toBe('bounded-1001');
    expect(diagnostic).toHaveBeenCalledWith('preinit_log_evicted', '2');
    await bounded.shutdown();

    const largeValue = 'x'.repeat(400 * 1024);
    for (let index = 0; index < 3; index += 1)
      logBeforeInitialize('info', `byte-bounded-${index}`, {
        data: largeValue,
      });
    logBeforeInitialize('info', 'too-large-to-stage', {
      data: 'x'.repeat(1024 * 1024),
    });
    const byteDiagnostic = jest.fn();
    const byteBounded = await initialize({
      ...options,
      appId: `byte-bounded-${crypto.randomUUID()}`,
      maxLogBytes: 512 * 1024,
      onDiagnostic: byteDiagnostic,
    });
    const byteStore = (byteBounded as unknown as { store: LogStore }).store;
    expect(
      (await byteStore.loadUnprocessedLogs(byteBounded.tabId)).map(
        (row) => row.message,
      ),
    ).toEqual(['byte-bounded-1', 'byte-bounded-2']);
    expect(byteDiagnostic).toHaveBeenCalledWith('preinit_log_evicted', '2');
    await byteBounded.shutdown();

    const limitedDiagnostic = jest.fn();
    const limited = await initialize({
      ...options,
      appId: `limits-${crypto.randomUUID()}`,
      maxLogBytes: 600,
      maxFieldsPerLog: 1,
      onDiagnostic: limitedDiagnostic,
    });
    await limited.log('info', 'allowed', { id: 'one' });
    await limited.log('info', 'too-wide', { first: 1, second: 2 });
    await limited.log('info', 'too-long', { value: 'x'.repeat(1000) });
    const limitedStore = (limited as unknown as { store: LogStore }).store;
    expect(
      (await limitedStore.loadUnprocessedLogs(limited.tabId)).map(
        (row) => row.message,
      ),
    ).toEqual(['allowed']);
    expect(limitedDiagnostic).toHaveBeenCalledWith('log_field_limit', '2');
    expect(limitedDiagnostic).toHaveBeenCalledWith(
      'log_too_large',
      expect.any(String),
    );
    await limited.shutdown();
  }, 15_000);
});
