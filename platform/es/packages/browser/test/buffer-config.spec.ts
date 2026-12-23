// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Verifies buffer configuration, log routing, and capture selection against
 * the memory and IndexedDB stores, including per-buffer retention bounds.
 */
import 'fake-indexeddb/auto';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { BufferRouter } from '../src/buffer-config.js';
import {
  ClientApiProto as Api,
  initialize,
  LogMatcherProto as WorkflowLogMatcher,
  ValueMatcherProto as ValueMatcher,
  WorkflowProto,
} from '../src/index.js';
import {
  BufferConfigListSchema,
  BufferConfigSchema,
  BufferConfig_Type,
  BufferConfig_BufferSizesSchema,
  BufferConfig_BufferFilterSchema,
  LogMatcherSchema,
  LogMatcher_BaseLogMatcherSchema,
  LogMatcher_BaseLogMatcher_LogLevelMatchSchema,
  LogMatcher_BaseLogMatcher_LogLevelMatch_ComparisonOperator as ComparisonOperator,
  LogMatcher_BaseLogMatcher_LogLevelMatch_LogLevel as BufferLogLevel,
  LogMatcher_BaseLogMatcher_TagMatchSchema,
  LogMatcher_BaseLogMatcher_StringMatchType,
} from '../src/generated/bitdrift_public/protobuf/config/v1/config_pb.js';
import { IndexedDbLogStore, MemoryLogStore } from '../src/storage.js';
import {
  LogSchema,
  LogType,
} from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import type { BrowserLog, CaptureBatch, LogStore } from '../src/types.js';
import { CaptureUploader } from '../src/upload.js';
import type { WorkflowSnapshot } from '../src/workflow.js';

const log = (id: string, fields: BrowserLog['fields'] = {}): BrowserLog => ({
  id,
  timestampMs: Date.now(),
  sessionId: id,
  tabId: id,
  level: 'info',
  message: id,
  fields,
  bytes: 100,
});

const levelMatcher = create(LogMatcherSchema, {
  matchType: {
    case: 'baseMatcher',
    value: create(LogMatcher_BaseLogMatcherSchema, {
      matchType: {
        case: 'logLevelMatch',
        value: create(LogMatcher_BaseLogMatcher_LogLevelMatchSchema, {
          operator: ComparisonOperator.GREATER_THAN_OR_EQUAL,
          logLevel: BufferLogLevel.TRACE,
        }),
      },
    }),
  },
});

function setupBrowser(): void {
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
    value: storage(new Map()),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage(new Map()),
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

describe('BUF-01/BUF-02 configured browser routing', () => {
  it('routes logs only to buffers with their configured log type', () => {
    const router = BufferRouter.compile(
      create(BufferConfigListSchema, {
        bufferConfig: [
          { type: LogType.NORMAL, id: 'normal' },
          { type: LogType.REPLAY, id: 'replay' },
        ].map(({ type, id }) =>
          create(BufferConfigSchema, {
            id,
            type: BufferConfig_Type.TRIGGER,
            filters: [
              {
                filter: {
                  matchType: {
                    case: 'baseMatcher',
                    value: {
                      matchType: { case: 'typeMatch', value: { type } },
                    },
                  },
                },
              },
            ],
          }),
        ),
      }),
    );

    expect(router.ids(log('default'))).toEqual(['normal']);
    expect(router.ids({ ...log('explicit'), logType: LogType.NORMAL })).toEqual(
      ['normal'],
    );
    expect(router.ids({ ...log('replay'), logType: LogType.REPLAY })).toEqual([
      'replay',
    ]);
    expect(router.ids({ ...log('span'), logType: LogType.SPAN })).toEqual([]);
  });

  it.each(['memory', 'indexeddb'])(
    'applies nonvolatile buffer byte limits to historical capture in %s',
    async (kind) => {
      const config = create(BufferConfigListSchema, {
        bufferConfig: [
          create(BufferConfigSchema, {
            id: 'trigger',
            filters: [
              create(BufferConfig_BufferFilterSchema, { filter: levelMatcher }),
            ],
            bufferSizes: create(BufferConfig_BufferSizesSchema, {
              volatileBufferSizeBytes: 50,
              nonVolatileBufferSizeBytes: 250,
            }),
          }),
        ],
      });
      const store: LogStore =
        kind === 'memory'
          ? new MemoryLogStore(100, 60_000)
          : await IndexedDbLogStore.open(
              `buffer-limit-${crypto.randomUUID()}`,
              10_000,
              60_000,
            );
      await store.saveWorkflowConfiguration(
        new Uint8Array(),
        toBinary(BufferConfigListSchema, config),
      );
      for (let index = 1; index <= 4; index += 1)
        await store.append({
          ...log(`event-${index}`),
          order: index,
          bufferIds: ['trigger'],
        });
      const checkpoint: WorkflowSnapshot = {
        version: 1,
        configurationSignature: 'test',
        runs: [],
      };
      await store.commitWorkflowEvent(
        {
          ...log('event-5'),
          order: 5,
          bufferIds: ['trigger'],
        },
        'tab',
        checkpoint,
        1,
        [],
        [],
        undefined,
        false,
        [['trigger']],
      );
      const batch = await store.claim('owner', Date.now(), 10_000);
      expect(batch).toBeDefined();
      expect((await store.readBatch(batch!)).map((row) => row.id)).toEqual([
        'event-4',
        'event-5',
      ]);
      await store.append({
        ...log('event-6'),
        order: 6,
        bufferIds: ['trigger'],
      });
      expect((await store.readBatch(batch!)).map((row) => row.id)).toEqual([
        'event-4',
        'event-5',
      ]);
      const next = await store.capture('session', Date.now(), undefined, [
        'trigger',
      ]);
      expect(next.eventIds).toEqual(['event-5', 'event-6']);
      store.close();
    },
  );

  it('applies one shared buffer limit to committed history from two tabs', async () => {
    const namespace = `shared-buffer-limit-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 10_000, 60_000);
    const second = await IndexedDbLogStore.open(namespace, 10_000, 60_000);
    const config = create(BufferConfigListSchema, {
      bufferConfig: [
        create(BufferConfigSchema, {
          id: 'trigger',
          bufferSizes: create(BufferConfig_BufferSizesSchema, {
            volatileBufferSizeBytes: 50,
            nonVolatileBufferSizeBytes: 250,
          }),
        }),
      ],
    });
    await first.saveWorkflowConfiguration(
      new Uint8Array(),
      toBinary(BufferConfigListSchema, config),
    );
    await first.append({
      ...log('first-tab-1'),
      order: 1,
      sessionId: 'first',
      bufferIds: ['trigger'],
    });
    await second.append({
      ...log('second-tab'),
      order: 2,
      sessionId: 'second',
      bufferIds: ['trigger'],
    });
    await first.append({
      ...log('first-tab-2'),
      order: 3,
      sessionId: 'first',
      bufferIds: ['trigger'],
    });
    const batch = await second.capture('second', Date.now(), undefined, [
      'trigger',
    ]);
    expect(
      (await first.readBatch(batch)).map((row) => [row.id, row.sessionId]),
    ).toEqual([
      ['second-tab', 'second'],
      ['first-tab-2', 'first'],
    ]);
    first.close();
    second.close();
  });

  it('routes matching logs with JavaScript regex evaluation', () => {
    const config = create(BufferConfigListSchema, {
      bufferConfig: [
        create(BufferConfigSchema, {
          id: 'trigger',
          filters: [
            create(BufferConfig_BufferFilterSchema, { filter: levelMatcher }),
          ],
        }),
        create(BufferConfigSchema, { id: 'continuous', type: 1, filters: [] }),
      ],
    });
    const router = BufferRouter.compile(config);
    expect(router.ids(log('a'))).toEqual(['trigger']);
    expect(router.triggerIds([])).toEqual(['trigger']);
    expect(router.triggerIds(['continuous'])).toEqual([]);
    expect(() => router.validateStreamingIds(['missing'])).toThrow();
    config.bufferConfig[0].filters[0].filter = create(LogMatcherSchema, {
      matchType: {
        case: 'baseMatcher',
        value: create(LogMatcher_BaseLogMatcherSchema, {
          matchType: {
            case: 'tagMatch',
            value: create(LogMatcher_BaseLogMatcher_TagMatchSchema, {
              tagKey: 'key',
              matchType: LogMatcher_BaseLogMatcher_StringMatchType.REGEX,
              matchValue: '(a+)+',
            }),
          },
        }),
      },
    });
    const regexRouter = BufferRouter.compile(config);
    expect(regexRouter.ids(log('a', { key: 'aaaa' }))).toEqual(['trigger']);
    expect(regexRouter.ids(log('b', { key: 'bbbb' }))).toEqual([]);
  });

  it('rejects a nonvolatile limit that cannot hold its volatile buffer', () => {
    const configuration = create(BufferConfigListSchema, {
      bufferConfig: [
        create(BufferConfigSchema, {
          id: 'trigger',
          bufferSizes: create(BufferConfig_BufferSizesSchema, {
            volatileBufferSizeBytes: 250,
            nonVolatileBufferSizeBytes: 250,
          }),
        }),
      ],
    });
    expect(() => BufferRouter.compile(configuration)).toThrow(
      'unsupported browser buffer configuration',
    );
  });

  it.each(['memory', 'indexeddb'])(
    'captures only selected committed memberships in %s',
    async (kind) => {
      const store: LogStore =
        kind === 'memory'
          ? new MemoryLogStore(100, 60_000)
          : await IndexedDbLogStore.open(
              `routing-${crypto.randomUUID()}`,
              10_000,
              60_000,
            );
      const other = { ...log('other'), bufferIds: ['continuous'] };
      const selected = { ...log('selected'), bufferIds: ['trigger'] };
      await store.append(other);
      const checkpoint: WorkflowSnapshot = {
        version: 1,
        configurationSignature: 'test',
        runs: [],
      };
      await store.commitWorkflowEvent(
        selected,
        'tab',
        checkpoint,
        1,
        [],
        [],
        undefined,
        false,
        [['trigger']],
      );
      const batch = await store.claim('owner', Date.now(), 10_000);
      expect(batch).toBeDefined();
      expect((await store.readBatch(batch!)).map((row) => row.id)).toEqual([
        'selected',
      ]);
      store.close();
    },
  );
});

describe('BUF-02/NET-03 multi-buffer workflow capture', () => {
  it('negotiates one action intent and uploads the union of selected buffer logs once', async () => {
    setupBrowser();
    const alphaMatch = create(LogMatcherSchema, {
      matchType: {
        case: 'baseMatcher',
        value: create(LogMatcher_BaseLogMatcherSchema, {
          matchType: {
            case: 'tagMatch',
            value: create(LogMatcher_BaseLogMatcher_TagMatchSchema, {
              tagKey: 'route',
              matchType: LogMatcher_BaseLogMatcher_StringMatchType.EXACT,
              matchValue: 'alpha',
            }),
          },
        }),
      },
    });
    const router = BufferRouter.compile(
      create(BufferConfigListSchema, {
        bufferConfig: [
          create(BufferConfigSchema, {
            id: 'alpha',
            filters: [
              create(BufferConfig_BufferFilterSchema, { filter: alphaMatch }),
            ],
          }),
          create(BufferConfigSchema, {
            id: 'beta',
            filters: [
              create(BufferConfig_BufferFilterSchema, { filter: levelMatcher }),
            ],
          }),
        ],
      }),
    );
    const matcher = create(WorkflowLogMatcher.LogMatcherSchema, {
      matcher: {
        case: 'baseMatcher',
        value: create(WorkflowLogMatcher.LogMatcher_BaseLogMatcherSchema, {
          matchType: {
            case: 'messageMatch',
            value: create(
              WorkflowLogMatcher.LogMatcher_BaseLogMatcher_MessageMatchSchema,
              {
                stringValueMatch: create(ValueMatcher.StringValueMatchSchema, {
                  operator: ValueMatcher.Operator.EQUALS,
                  stringValueMatchType: {
                    case: 'matchValue',
                    value: 'trigger',
                  },
                }),
              },
            ),
          },
        }),
      },
    });
    const configuration = create(WorkflowProto.WorkflowsConfigurationSchema, {
      workflows: [
        create(WorkflowProto.WorkflowSchema, {
          id: 'multi-buffer',
          states: [
            create(WorkflowProto.Workflow_StateSchema, {
              id: 'start',
              transitions: [
                create(WorkflowProto.Workflow_TransitionSchema, {
                  targetStateId: 'end',
                  rule: create(WorkflowProto.Workflow_RuleSchema, {
                    ruleType: {
                      case: 'ruleLogMatch',
                      value: create(WorkflowProto.Workflow_RuleLogMatchSchema, {
                        logMatcher: matcher,
                        count: 1,
                      }),
                    },
                  }),
                  actions: [
                    create(WorkflowProto.Workflow_ActionSchema, {
                      actionType: {
                        case: 'actionFlushBuffers',
                        value: create(
                          WorkflowProto.Workflow_Action_ActionFlushBuffersSchema,
                          { id: 'flush-both', bufferIds: ['alpha', 'beta'] },
                        ),
                      },
                    }),
                  ],
                }),
              ],
            }),
            create(WorkflowProto.Workflow_StateSchema, { id: 'end' }),
          ],
        }),
      ],
    });
    const sdk = await initialize({
      appId: `multi-buffer-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    await sdk.configureWorkflows(configuration, router);
    await sdk.log('info', 'alpha', { route: 'alpha' });
    await sdk.log('info', 'beta', { route: 'beta' });
    await sdk.log('info', 'trigger', { route: 'alpha' });

    const store = (sdk as unknown as { store: LogStore }).store;
    const sent: Api.ApiRequest[] = [];
    const uploader = new CaptureUploader({
      store: () => store,
      owner: sdk.tabId,
      bufferUuid: 'buffer',
      send: (request) => (sent.push(request), true),
    });
    await uploader.flush();
    expect(sent).toHaveLength(1);
    const intent = sent[0].requestType;
    if (intent.case !== 'logUploadIntent') throw new Error('missing intent');
    const batch = (uploader as unknown as { inFlight: CaptureBatch }).inFlight;
    const rows = await store.readBatch(batch);
    expect(rows.map((row) => row.message)).toEqual([
      'alpha',
      'beta',
      'trigger',
    ]);
    expect(intent.value).toMatchObject({
      intentUuid: batch.id,
      logCount: rows.length,
      byteCount: rows.reduce((sum, row) => sum + row.bytes, 0),
      bufferId: 'alpha',
      intentType: {
        case: 'workflowActionUpload',
        value: { workflowActionIds: ['flush-both'] },
      },
    });
    await uploader.onResponse(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'logUploadIntent',
          value: create(Api.LogUploadIntentResponseSchema, {
            intentUuid: batch.id,
            decision: {
              case: 'uploadImmediately',
              value: create(
                Api.LogUploadIntentResponse_UploadImmediatelySchema,
              ),
            },
          }),
        },
      }),
    );
    expect(sent).toHaveLength(2);
    const upload = sent[1].requestType;
    if (upload.case !== 'logUpload') throw new Error('missing upload');
    expect(upload.value.uploadUuid).toBe(batch.id);
    expect(
      upload.value.protoLogs.map((bytes) => {
        const message = fromBinary(LogSchema, bytes).message;
        if (message?.dataType.case !== 'stringData')
          throw new Error('missing string log message');
        return message.dataType.value;
      }),
    ).toEqual(['alpha', 'beta', 'trigger']);
    await uploader.onResponse(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'logUpload',
          value: create(Api.LogUploadResponseSchema, { uploadUuid: batch.id }),
        },
      }),
    );
    expect(await store.claim('other', Date.now(), 30_000)).toBeUndefined();
    uploader.stop();
    await sdk.shutdown();
  });
});

describe('BUF-04 configured streaming reroute', () => {
  it('streams only source-trigger logs and records continuous destination membership', async () => {
    setupBrowser();
    const routeFilter = create(LogMatcherSchema, {
      matchType: {
        case: 'baseMatcher',
        value: create(LogMatcher_BaseLogMatcherSchema, {
          matchType: {
            case: 'tagMatch',
            value: create(LogMatcher_BaseLogMatcher_TagMatchSchema, {
              tagKey: 'route',
              matchType: LogMatcher_BaseLogMatcher_StringMatchType.EXACT,
              matchValue: 'trigger',
            }),
          },
        }),
      },
    });
    const router = BufferRouter.compile(
      create(BufferConfigListSchema, {
        bufferConfig: [
          create(BufferConfigSchema, {
            id: 'trigger',
            filters: [
              create(BufferConfig_BufferFilterSchema, { filter: routeFilter }),
            ],
          }),
          create(BufferConfigSchema, { id: 'continuous', type: 1 }),
        ],
      }),
    );
    const matcher = create(WorkflowLogMatcher.LogMatcherSchema, {
      matcher: {
        case: 'baseMatcher',
        value: create(WorkflowLogMatcher.LogMatcher_BaseLogMatcherSchema, {
          matchType: {
            case: 'messageMatch',
            value: create(
              WorkflowLogMatcher.LogMatcher_BaseLogMatcher_MessageMatchSchema,
              {
                stringValueMatch: create(ValueMatcher.StringValueMatchSchema, {
                  operator: ValueMatcher.Operator.EQUALS,
                  stringValueMatchType: {
                    case: 'matchValue',
                    value: 'trigger',
                  },
                }),
              },
            ),
          },
        }),
      },
    });
    const action = create(WorkflowProto.Workflow_ActionSchema, {
      actionType: {
        case: 'actionFlushBuffers',
        value: create(WorkflowProto.Workflow_Action_ActionFlushBuffersSchema, {
          id: 'stream',
          bufferIds: ['trigger'],
          streaming: create(
            WorkflowProto.Workflow_Action_ActionFlushBuffers_StreamingSchema,
            {
              destinationStreamingBufferIds: ['continuous'],
              terminationCriteria: [
                create(
                  WorkflowProto.Workflow_Action_ActionFlushBuffers_Streaming_TerminationCriterionSchema,
                  {
                    type: {
                      case: 'logsCount',
                      value: create(
                        WorkflowProto.Workflow_Action_ActionFlushBuffers_Streaming_TerminationCriterion_LogsCountSchema,
                        { maxLogsCount: 2n },
                      ),
                    },
                  },
                ),
              ],
            },
          ),
        }),
      },
    });
    const configuration = create(WorkflowProto.WorkflowsConfigurationSchema, {
      workflows: [
        create(WorkflowProto.WorkflowSchema, {
          id: 'routed-stream',
          execution: create(WorkflowProto.Workflow_ExecutionSchema, {
            executionType: {
              case: 'executionExclusive',
              value: create(
                WorkflowProto.Workflow_Execution_ExecutionExclusiveSchema,
              ),
            },
          }),
          states: [
            create(WorkflowProto.Workflow_StateSchema, {
              id: 'start',
              transitions: [
                create(WorkflowProto.Workflow_TransitionSchema, {
                  targetStateId: 'end',
                  rule: create(WorkflowProto.Workflow_RuleSchema, {
                    ruleType: {
                      case: 'ruleLogMatch',
                      value: create(WorkflowProto.Workflow_RuleLogMatchSchema, {
                        logMatcher: matcher,
                        count: 1,
                      }),
                    },
                  }),
                  actions: [action],
                }),
              ],
            }),
            create(WorkflowProto.Workflow_StateSchema, { id: 'end' }),
          ],
        }),
      ],
    });
    const sdk = await initialize({
      appId: `stream-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    await sdk.configureWorkflows(configuration, router);
    await sdk.log('info', 'trigger', { route: 'trigger' });
    const initial = await sdk.claimCapture();
    expect(initial).toBeDefined();
    expect((await sdk.readCapture(initial!)).map((row) => row.message)).toEqual(
      ['trigger'],
    );
    await sdk.acknowledgeCapture(initial!.id);
    await sdk.log('info', 'unmatched', { route: 'other' });
    expect(await sdk.claimCapture()).toBeUndefined();
    for (const message of ['first', 'second']) {
      await sdk.log('info', message, { route: 'trigger' });
      const batch = await sdk.claimCapture();
      expect(batch).toBeDefined();
      const rows = await sdk.readCapture(batch!);
      expect(rows.map((row) => row.message)).toEqual([message]);
      expect(rows[0].bufferIds).toEqual(['continuous']);
      await sdk.acknowledgeCapture(batch!.id);
    }
    await sdk.log('info', 'third', { route: 'trigger' });
    expect(await sdk.claimCapture()).toBeUndefined();
    await sdk.shutdown();
  });
});
