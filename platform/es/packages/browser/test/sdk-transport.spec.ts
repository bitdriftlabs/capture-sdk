// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Exercises the SDK and transport through the protobuf configuration, upload,
 * acknowledgement, and session lifecycle paths using a simulated WebSocket.
 */
import 'fake-indexeddb/auto';
import { ByteBuffer } from 'flatbuffers';
import { startWireframeReplay } from '../../../examples/browser/wireframe.js';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  BROWSER_SDK_VERSION,
  type ReplayRecorder,
  ClientApiProto as Api,
  encodeCaptureUpload,
  initialize,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowProto as W,
} from '../src/index.js';
import type { LogStore } from '../src/types.js';
import { Platform } from '../src/generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/platform.js';
import { Report } from '../src/generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/report.js';
import { ReportType } from '../src/generated/issue-report/bitdrift-public/fbs/issue-reporting/v1/report-type.js';
import {
  BdTailConfigurationsSchema,
  BdTailStreamSchema,
  type BdTailStream,
} from '../src/generated/bitdrift_public/protobuf/bdtail/v1/bdtail_config_pb.js';
import { logFieldData } from './support/log-field.js';
import {
  LogSchema,
  LogType,
} from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import {
  BufferConfigListSchema,
  BufferConfigSchema,
} from '../src/generated/bitdrift_public/protobuf/config/v1/config_pb.js';
import {
  FilterSchema,
  FiltersConfigurationSchema,
  Filter_TransformSchema,
  Filter_Transform_RemoveFieldSchema,
  Filter_Transform_RegexMatchAndSubstituteFieldSchema,
  Filter_Transform_SetFieldSchema,
  Filter_Transform_SetField_SetFieldValueSchema,
  Filter_Transform_SetField_FieldType,
} from '../src/generated/bitdrift_public/protobuf/filter/v1/filter_pb.js';
import {
  RuntimeSchema,
  Runtime_ValueSchema,
} from '../src/generated/bitdrift_public/protobuf/client/v1/runtime_pb.js';
import { StateScope } from '../src/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import { StateValueSchema } from '../src/generated/bitdrift_public/protobuf/state/v1/state_payload_pb.js';
import { StateValueMatchSchema } from '../src/generated/bitdrift_public/protobuf/state/v1/matcher_pb.js';

import {
  frameMuxRecord,
  MUX_HEADER_BYTES,
  MUX_PROTOCOL,
} from '../src/mux-record.js';

class FakeSocket {
  constructor(
    readonly url?: string,
    readonly protocols?: string[],
  ) {}
  binaryType = 'blob';
  protocol = MUX_PROTOCOL;
  readyState = 0;
  bufferedAmount = 0;
  onopen?: () => void;
  onmessage?: (event: MessageEvent) => void;
  onclose?: () => void;
  onerror?: () => void;
  sent: Uint8Array[] = [];
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  send(bytes: Uint8Array): void {
    this.sent.push(bytes.subarray(MUX_HEADER_BYTES));
  }
  receive(response: Api.ApiResponse): void {
    const bytes = frameMuxRecord(toBinary(Api.ApiResponseSchema, response));
    this.onmessage?.({
      data: bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ),
    } as MessageEvent);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

function messageMatcher(value: string): L.LogMatcher {
  return create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'messageMatch',
          value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
            stringValueMatch: create(V.StringValueMatchSchema, {
              operator: V.Operator.EQUALS,
              stringValueMatchType: { case: 'matchValue', value },
            }),
          }),
        },
      }),
    },
  });
}

function featureFlagMatcher(key: string): L.LogMatcher {
  return create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'stateMatch',
          value: create(L.LogMatcher_BaseLogMatcher_StateMatchSchema, {
            scope: StateScope.FEATURE_FLAG,
            stateKey: key,
            stateValueMatch: create(StateValueMatchSchema, {
              valueMatch: {
                case: 'stringValueMatch',
                value: create(V.StringValueMatchSchema, {
                  operator: V.Operator.EQUALS,
                  stringValueMatchType: {
                    case: 'matchValue',
                    value: 'enabled',
                  },
                }),
              },
            }),
          }),
        },
      }),
    },
  });
}

function workflowConfiguration(
  requireServerFlag = false,
  requirePreConfigFlag = false,
): W.WorkflowsConfiguration {
  const matchers = [messageMatcher('go')];
  if (requireServerFlag) matchers.push(featureFlagMatcher('server_flag'));
  if (requirePreConfigFlag) matchers.push(featureFlagMatcher('preconfig_flag'));
  const matcher =
    matchers.length === 1
      ? matchers[0]
      : create(L.LogMatcherSchema, {
          matcher: {
            case: 'andMatcher',
            value: create(L.LogMatcher_MatcherListSchema, {
              logMatchers: matchers,
            }),
          },
        });
  return create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: 'web-trigger',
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
                      case: 'actionFlushBuffers',
                      value: create(
                        W.Workflow_Action_ActionFlushBuffersSchema,
                        { id: 'flush' },
                      ),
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

async function waitForFrame(
  socket: FakeSocket,
  kind: string,
  matches: (request: Api.ApiRequest) => boolean = () => true,
): Promise<Api.ApiRequest> {
  for (let i = 0; i < 50; i += 1) {
    for (const bytes of socket.sent.slice(1)) {
      const request = fromBinary(Api.ApiRequestSchema, bytes);
      if (request.requestType.case === kind && matches(request)) return request;
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`missing ${kind} frame`);
}

function installBrowserGlobals() {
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
  const listeners = new Map<string, Set<EventListener>>();
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: (name: string, listener: EventListener) => {
        const callbacks = listeners.get(name) ?? new Set<EventListener>();
        callbacks.add(listener);
        listeners.set(name, callbacks);
      },
      removeEventListener: (name: string, listener: EventListener) => {
        listeners.get(name)?.delete(listener);
      },
      location: { origin: 'https://example.test' },
      navigator: { userAgentData: { platform: 'macOS' } },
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
  const sockets: FakeSocket[] = [];
  Object.defineProperty(globalThis, 'WebSocket', {
    value: class {
      constructor(url: string, protocols: string[]) {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket;
      }
    },
    configurable: true,
  });
  return { local, listeners, sockets };
}

it.each([
  [
    'https://api.example.test:8443/custom?ignored=1#fragment',
    'wss://api.example.test:8443/v1/mux/ws',
  ],
  ['http://127.0.0.1:8001', 'ws://127.0.0.1:8001/v1/mux/ws'],
])('connects to the default MUX route for %s', async (endpoint, url) => {
  const { sockets } = installBrowserGlobals();
  const sdk = await initialize({
    appId: crypto.randomUUID(),
    apiKey: 'test',
    endpoint,
  });
  try {
    expect(sockets).toHaveLength(1);
    const [socket] = sockets;
    expect(socket.url).toBe(url);
    expect(socket.protocols).toEqual([MUX_PROTOCOL, 'bitdrift.sdk-key.dGVzdA']);
    socket.open();
    expect(
      fromBinary(Api.ApiRequestSchema, socket.sent[0]).requestType.case,
    ).toBe('handshake');
  } finally {
    await sdk.shutdown();
  }
});

it.each(['wss://proxy.example.test/custom/mux', null])(
  'honors an explicit WebSocket URL of %s',
  async (webSocketUrl) => {
    const { sockets } = installBrowserGlobals();
    const sdk = await initialize({
      appId: crypto.randomUUID(),
      apiKey: 'test',
      endpoint: 'https://api.example.test',
      webSocketUrl,
    });
    try {
      expect(sockets.map((socket) => socket.url)).toEqual(
        webSocketUrl ? [webSocketUrl] : [],
      );
      if (!webSocketUrl) {
        await sdk.log('info', 'local only');
        expect(await sdk.readCapture(await sdk.capture())).toEqual([
          expect.objectContaining({ message: 'local only' }),
        ]);
      }
    } finally {
      await sdk.shutdown();
    }
  },
);

it('requests a temporary device code for the installation through the configured URL', async () => {
  installBrowserGlobals();
  const fetchCode = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(JSON.stringify({ code: '123456' })));
  const sdk = await initialize({
    appId: `device-code-${crypto.randomUUID()}`,
    endpoint: 'https://api.example.test',
    webSocketUrl: null,
    deviceCodeUrl: '/test/device-code',
    apiKey: 'test-key',
  });
  try {
    await expect(sdk.createTemporaryDeviceCode()).resolves.toBe('123456');
    expect(fetchCode).toHaveBeenCalledWith(
      new URL('https://example.test/test/device-code'),
      expect.objectContaining({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-bitdrift-api-key': 'test-key',
        },
        body: JSON.stringify({ device_id: sdk.installationId }),
        redirect: 'error',
      }),
    );
    fetchCode.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(sdk.createTemporaryDeviceCode()).rejects.toThrow('401');
    fetchCode.mockResolvedValueOnce(new Response('{}'));
    await expect(sdk.createTemporaryDeviceCode()).rejects.toThrow(
      'invalid device code response',
    );
  } finally {
    await sdk.shutdown();
    fetchCode.mockRestore();
  }
});

it('drains workflow metrics from a fresh browser after configuration and upload acknowledgements', async () => {
  const { sockets } = installBrowserGlobals();
  const sdk = await initialize({
    appId: `metric-flush-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: 'wss://example.test/v1/mux/ws',
    apiKey: 'test-key',
  });
  try {
    await sdk.log('info', 'go');
    await sdk.log('info', 'go');
    expect(await sdk.flushMetrics(10)).toBe(false);
    const drained = jest.fn();
    const flush = sdk.flushMetrics().then(drained);

    const socket = sockets[0];
    socket.open();
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'handshake',
          value: create(Api.HandshakeResponseSchema),
        },
      }),
    );
    const config = workflowConfiguration();
    config.workflows[0].states[0].transitions[0].actions = [
      create(W.Workflow_ActionSchema, {
        actionType: {
          case: 'actionEmitMetric',
          value: create(W.Workflow_Action_ActionEmitMetricSchema, {
            id: 'checkout-step',
            metricType: {
              case: 'counter',
              value: create(W.Workflow_Action_ActionEmitMetric_CounterSchema),
            },
            valueExtractorType: { case: 'fixed', value: 1 },
          }),
        },
      }),
    ];
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: 'metric-flush-v1',
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                workflowsConfiguration: config,
              }),
            },
          }),
        },
      }),
    );
    const acknowledge = (uploadUuid: string) =>
      socket.receive(
        create(Api.ApiResponseSchema, {
          responseType: {
            case: 'statsUpload',
            value: create(Api.StatsUploadResponseSchema, { uploadUuid }),
          },
        }),
      );
    const first = (await waitForFrame(socket, 'statsUpload')).requestType;
    if (first.case !== 'statsUpload') throw new Error('missing metric upload');
    expect(drained).not.toHaveBeenCalled();
    const second = (
      await waitForFrame(
        socket,
        'statsUpload',
        ({ requestType }) =>
          requestType.case === 'statsUpload' &&
          requestType.value.uploadUuid !== first.value.uploadUuid,
      )
    ).requestType;
    if (second.case !== 'statsUpload') throw new Error('missing metric upload');
    expect(await sdk.flushMetrics(10)).toBe(false);
    expect(drained).not.toHaveBeenCalled();
    acknowledge(second.value.uploadUuid);
    expect(await sdk.flushMetrics(10)).toBe(false);
    acknowledge(first.value.uploadUuid);
    await flush;
    expect(drained).toHaveBeenCalledWith(true);
  } finally {
    await sdk.shutdown();
  }
});

it('streams debug transition counts without executing actions from the debug workflow', async () => {
  const { sockets } = installBrowserGlobals();
  jest.useFakeTimers({
    doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'],
  });
  const sdk = await initialize({
    appId: `workflow-debug-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: 'wss://example.test/v1/mux/ws',
    apiKey: 'test-key',
  });
  try {
    const socket = sockets[0];
    socket.open();
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'handshake',
          value: create(Api.HandshakeResponseSchema),
        },
      }),
    );
    const update = async (
      versionNonce: string,
      debugWorkflows?: W.WorkflowsConfiguration,
    ) => {
      socket.receive(
        create(Api.ApiResponseSchema, {
          responseType: {
            case: 'configurationUpdate',
            value: create(Api.ConfigurationUpdateSchema, {
              versionNonce,
              updateType: {
                case: 'stateOfTheWorld',
                value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                  workflowsConfiguration: create(
                    W.WorkflowsConfigurationSchema,
                  ),
                  debugWorkflows,
                }),
              },
            }),
          },
        }),
      );
      await waitForFrame(
        socket,
        'configurationUpdateAck',
        ({ requestType }) =>
          requestType.case === 'configurationUpdateAck' &&
          requestType.value.lastAppliedVersionNonce === versionNonce,
      );
    };
    await update('debug-enabled', workflowConfiguration());
    const baseline = (await waitForFrame(socket, 'debugData')).requestType;
    expect(baseline.value).toMatchObject({ workflowDebugData: {} });
    await sdk.log('info', 'go');
    jest.advanceTimersByTime(1_000);
    const data = (
      await waitForFrame(
        socket,
        'debugData',
        ({ requestType }) =>
          requestType.case === 'debugData' &&
          'web-trigger' in requestType.value.workflowDebugData,
      )
    ).requestType;
    expect(data.value).toMatchObject({
      workflowDebugData: {
        'web-trigger': {
          states: {
            start: {
              transitions: [
                {
                  transitionType: { case: 'transitionIndex', value: 0 },
                  transitionCount: 1n,
                },
              ],
            },
          },
        },
      },
    });
    expect(await sdk.claimCapture()).toBeUndefined();
    await update('debug-disabled');
    const afterDetach = socket.sent.length;
    await sdk.log('info', 'go');
    jest.advanceTimersByTime(1_000);
    expect(
      socket.sent
        .slice(afterDetach)
        .some(
          (bytes) =>
            fromBinary(Api.ApiRequestSchema, bytes).requestType.case ===
            'debugData',
        ),
    ).toBe(false);
  } finally {
    await sdk.shutdown();
    jest.useRealTimers();
  }
});

describe('WF-01/BUF-05/NET-04/ID-02/ID-03/LOG-05 SDK transport integration', () => {
  it('advertises the upstream direct-command version when opted in', async () => {
    const { sockets } = installBrowserGlobals();
    const sdk = await initialize({
      appId: `direct-commands-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: 'wss://example.test/v1/mux/ws',
      apiKey: 'test-key',
      experimentalDirectCommands: true,
    });
    try {
      const socket = sockets[0];
      socket.open();
      const { requestType } = fromBinary(Api.ApiRequestSchema, socket.sent[0]);
      if (requestType.case !== 'handshake')
        throw new Error('missing handshake');
      expect(
        requestType.value.staticDeviceMetadata.config_version?.dataType,
      ).toEqual({
        case: 'stringData',
        value: '49',
      });
    } finally {
      await sdk.shutdown();
    }
  });

  it('applies a server workflow, captures its log, and removes the upload only after ACK', async () => {
    const { local, listeners, sockets } = installBrowserGlobals();
    const options = {
      appId: `transport-${crypto.randomUUID()}`,
      appVersion: '2026.10',
      endpoint: 'https://example.test',
      webSocketUrl: 'wss://example.test/v1/mux/ws',
      apiKey: 'test-key',
      sessionConfiguration: { initialSessionId: 'checkout-tab' },
    };
    const startedIntervals = jest.spyOn(globalThis, 'setInterval');
    const clearedIntervals = jest.spyOn(globalThis, 'clearInterval');
    const sdk = await initialize(options);
    const uploaderInterval = startedIntervals.mock.results.find(
      (result) => result.type === 'return',
    )?.value;
    expect(uploaderInterval).toBeDefined();
    expect(sockets).toHaveLength(1);
    const socket = sockets[0];
    socket.open();
    const handshake = fromBinary(Api.ApiRequestSchema, socket.sent[0]);
    expect(handshake.requestType.case).toBe('handshake');
    if (handshake.requestType.case !== 'handshake')
      throw new Error('missing handshake');
    const metadata = handshake.requestType.value.staticDeviceMetadata;
    for (const [key, value] of Object.entries({
      app_id: options.appId,
      app_version: '2026.10',
      platform: 'web',
      os: 'macos',
      sdk_version: BROWSER_SDK_VERSION,
      _session_replay_enabled: 'false',
      config_version: '41',
      device_id: sdk.installationId,
    })) {
      expect(metadata[key]?.dataType).toEqual({ case: 'stringData', value });
    }
    expect(handshake.requestType.value.sdkInstanceId).toBeTruthy();
    expect(
      handshake.requestType.value.stateUpdate?.startedSessions.map(
        (session) => session.sessionId,
      ),
    ).toEqual(['checkout-tab']);
    await sdk.setFeatureFlagExposure('preconfig_flag', 'enabled');
    expect(
      sdk.workflows.getState(StateScope.FEATURE_FLAG, 'preconfig_flag'),
    ).toBe('enabled');
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'handshake',
          value: create(Api.HandshakeResponseSchema, {
            clientStateUpdates: [
              create(Api.ClientStateUpdateSchema, {
                updateType: {
                  case: 'setClientState',
                  value: create(Api.ClientStateUpdate_SetClientStateSchema, {
                    scope: StateScope.FEATURE_FLAG,
                    stateKey: 'server_flag',
                    stateValue: create(StateValueSchema, {
                      valueType: { case: 'stringValue', value: 'enabled' },
                    }),
                  }),
                },
              }),
            ],
          }),
        },
      }),
    );
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: 'v1',
            clientStateUpdates: [
              create(Api.ClientStateUpdateSchema, {
                updateType: {
                  case: 'setClientState',
                  value: create(Api.ClientStateUpdate_SetClientStateSchema, {
                    scope: StateScope.SYSTEM,
                    stateKey: 'known_entity',
                    stateValue: create(StateValueSchema, {
                      valueType: { case: 'boolValue', value: true },
                    }),
                  }),
                },
              }),
            ],
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                bufferConfigList: create(BufferConfigListSchema),
                filtersConfiguration: create(FiltersConfigurationSchema, {
                  filters: [
                    create(FilterSchema, {
                      matcher: messageMatcher('go'),
                      transforms: [
                        create(Filter_TransformSchema, {
                          transformType: {
                            case: 'removeField',
                            value: create(Filter_Transform_RemoveFieldSchema, {
                              name: 'secret',
                            }),
                          },
                        }),
                        create(Filter_TransformSchema, {
                          transformType: {
                            case: 'regexMatchAndSubstituteField',
                            value: create(
                              Filter_Transform_RegexMatchAndSubstituteFieldSchema,
                              {
                                scrubbingTarget: {
                                  case: 'name',
                                  value: 'public',
                                },
                                pattern: 'sensitive',
                                substitution: '<removed>',
                              },
                            ),
                          },
                        }),
                        create(Filter_TransformSchema, {
                          transformType: {
                            case: 'setField',
                            value: create(Filter_Transform_SetFieldSchema, {
                              name: 'internal',
                              fieldType:
                                Filter_Transform_SetField_FieldType.MATCHING_ONLY,
                              allowOverride: true,
                              value: create(
                                Filter_Transform_SetField_SetFieldValueSchema,
                                {
                                  value: {
                                    case: 'stringValue',
                                    value: 'not-uploaded',
                                  },
                                },
                              ),
                            }),
                          },
                        }),
                      ],
                    }),
                  ],
                }),
                workflowsConfiguration: workflowConfiguration(true, true),
              }),
            },
          }),
        },
      }),
    );
    const configAck = await waitForFrame(socket, 'configurationUpdateAck');
    expect(configAck.requestType.value).toMatchObject({
      lastAppliedVersionNonce: 'v1',
    });
    expect(sdk.workflows.getState(StateScope.FEATURE_FLAG, 'server_flag')).toBe(
      'enabled',
    );
    expect(sdk.workflows.getState(StateScope.SYSTEM, 'known_entity')).toBe(
      'true',
    );
    const checkpoint = await (
      sdk as unknown as {
        store: {
          loadWorkflowCheckpoint(
            key: string,
          ): Promise<{ state?: Array<[string, string]> }>;
        };
      }
    ).store.loadWorkflowCheckpoint(sdk.tabId);
    expect(checkpoint?.state).toEqual(
      expect.arrayContaining([
        [`${StateScope.FEATURE_FLAG}:server_flag`, 'enabled'],
        [`${StateScope.FEATURE_FLAG}:preconfig_flag`, 'enabled'],
        [`${StateScope.SYSTEM}:known_entity`, 'true'],
      ]),
    );
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'runtimeUpdate',
          value: create(Api.RuntimeUpdateSchema, {
            versionNonce: 'runtime-v1',
            runtime: create(RuntimeSchema, {
              values: {
                enabled: create(Runtime_ValueSchema, {
                  type: { case: 'boolValue', value: true },
                }),
                sampleLimit: create(Runtime_ValueSchema, {
                  type: { case: 'uintValue', value: 7 },
                }),
                'api.min_reconnect_interval_ms': create(Runtime_ValueSchema, {
                  type: { case: 'uintValue', value: 1_000 },
                }),
              },
            }),
          }),
        },
      }),
    );
    const runtimeAck = await waitForFrame(socket, 'runtimeUpdateAck');
    expect(runtimeAck.requestType.value).toMatchObject({
      lastAppliedVersionNonce: 'runtime-v1',
    });
    expect(sdk.getRuntimeValue('enabled')).toBe(true);
    expect(sdk.getRuntimeValue('sampleLimit')).toBe(7);
    expect(sdk.getRuntimeValue('api.min_reconnect_interval_ms')).toBe(1_000);
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'runtimeUpdate',
          value: create(Api.RuntimeUpdateSchema, {
            versionNonce: 'invalid-runtime',
            runtime: create(RuntimeSchema, {
              values: {
                ['x'.repeat(129)]: create(Runtime_ValueSchema, {
                  type: { case: 'stringValue', value: 'bad' },
                }),
              },
            }),
          }),
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(
      socket.sent.slice(1).some((bytes) => {
        const request = fromBinary(Api.ApiRequestSchema, bytes);
        return (
          request.requestType.case === 'runtimeUpdateAck' &&
          request.requestType.value.nack?.versionNonce === 'invalid-runtime' &&
          request.requestType.value.lastAppliedVersionNonce === 'runtime-v1'
        );
      }),
    ).toBe(true);
    expect(sdk.getRuntimeValue('enabled')).toBe(true);
    const runtimeStore = (
      sdk as unknown as {
        store: { saveRuntimeUpdate(bytes: Uint8Array): Promise<void> };
      }
    ).store;
    const saveRuntime = jest
      .spyOn(runtimeStore, 'saveRuntimeUpdate')
      .mockRejectedValueOnce(new Error('simulated disk failure'));
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'runtimeUpdate',
          value: create(Api.RuntimeUpdateSchema, {
            versionNonce: 'runtime-v2',
            runtime: create(RuntimeSchema, {
              values: {
                enabled: create(Runtime_ValueSchema, {
                  type: { case: 'boolValue', value: false },
                }),
              },
            }),
          }),
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(
      socket.sent.slice(1).some((bytes) => {
        const request = fromBinary(Api.ApiRequestSchema, bytes);
        return (
          request.requestType.case === 'runtimeUpdateAck' &&
          request.requestType.value.nack?.versionNonce === 'runtime-v2' &&
          request.requestType.value.lastAppliedVersionNonce === 'runtime-v1'
        );
      }),
    ).toBe(true);
    expect(sdk.getRuntimeValue('enabled')).toBe(true);
    saveRuntime.mockRestore();
    sdk.setEntityId('user-42');
    expect([...local.values()]).not.toContain('user-42');
    expect(sdk.entityId).toBe('user-42');
    const entityUpdate = await waitForFrame(socket, 'stateUpdate');
    if (entityUpdate.requestType.case !== 'stateUpdate')
      throw new Error('missing entity update');
    expect(
      entityUpdate.requestType.value.opaqueEntityUpdate?.opaqueEntityId,
    ).toBe('user-42');
    sdk.clearEntityId();
    expect(sdk.entityId).toBeUndefined();
    const stateUpdates = socket.sent
      .slice(1)
      .map((bytes) => fromBinary(Api.ApiRequestSchema, bytes))
      .filter((request) => request.requestType.case === 'stateUpdate');
    expect(stateUpdates).toHaveLength(2);
    if (stateUpdates[1].requestType.case !== 'stateUpdate')
      throw new Error('missing clear update');
    expect(
      stateUpdates[1].requestType.value.opaqueEntityUpdate?.opaqueEntityId,
    ).toBeUndefined();
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: 'filter-unsupported',
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                workflowsConfiguration: workflowConfiguration(),
                filtersConfiguration: create(FiltersConfigurationSchema, {
                  filters: [
                    create(FilterSchema, {
                      matcher: messageMatcher('go'),
                      transforms: [
                        create(Filter_TransformSchema, {
                          transformType: {
                            case: 'regexMatchAndSubstituteField',
                            value: create(
                              Filter_Transform_RegexMatchAndSubstituteFieldSchema,
                              {
                                scrubbingTarget: {
                                  case: 'name',
                                  value: 'secret',
                                },
                                pattern: '(',
                                substitution: '<removed>',
                              },
                            ),
                          },
                        }),
                      ],
                    }),
                  ],
                }),
              }),
            },
          }),
        },
      }),
    );
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: 'buffer-unsupported',
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                workflowsConfiguration: workflowConfiguration(),
                bufferConfigList: create(BufferConfigListSchema, {
                  bufferConfig: [
                    create(BufferConfigSchema, {
                      id: 'buffer-1',
                      name: 'Buffer',
                    }),
                    create(BufferConfigSchema, {
                      id: 'buffer-1',
                      name: 'Duplicate',
                    }),
                  ],
                }),
              }),
            },
          }),
        },
      }),
    );
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: 'unsupported',
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema),
            },
          }),
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(
      socket.sent.slice(1).some((bytes) => {
        const request = fromBinary(Api.ApiRequestSchema, bytes);
        return (
          request.requestType.case === 'configurationUpdateAck' &&
          request.requestType.value.nack?.versionNonce === 'buffer-unsupported'
        );
      }),
    ).toBe(true);
    expect(
      socket.sent.slice(1).some((bytes) => {
        const request = fromBinary(Api.ApiRequestSchema, bytes);
        return (
          request.requestType.case === 'configurationUpdateAck' &&
          request.requestType.value.nack?.versionNonce === 'filter-unsupported'
        );
      }),
    ).toBe(true);
    expect(
      socket.sent.slice(1).some((bytes) => {
        const request = fromBinary(Api.ApiRequestSchema, bytes);
        return (
          request.requestType.case === 'configurationUpdateAck' &&
          request.requestType.value.nack?.versionNonce === 'unsupported'
        );
      }),
    ).toBe(true);
    await sdk.log('info', 'go', {
      secret: 'sensitive',
      public: 'sensitive visible',
    });
    const intent = await waitForFrame(socket, 'logUploadIntent');
    if (intent.requestType.case !== 'logUploadIntent')
      throw new Error('missing intent');
    expect(intent.requestType.value.intentType).toMatchObject({
      case: 'workflowActionUpload',
      value: { workflowActionIds: ['flush'] },
    });
    expect(intent.requestType.value.sessionId).toBe(sdk.sessionId);
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'logUploadIntent',
          value: create(Api.LogUploadIntentResponseSchema, {
            intentUuid: intent.requestType.value.intentUuid,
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
    const upload = await waitForFrame(socket, 'logUpload');
    if (upload.requestType.case !== 'logUpload') throw new Error('unreachable');
    expect(
      upload.requestType.value.protoLogs.map(
        (bytes) => fromBinary(LogSchema, bytes).sessionId,
      ),
    ).toEqual([sdk.sessionId]);
    const uploadedLog = fromBinary(
      LogSchema,
      upload.requestType.value.protoLogs[0],
    );
    const uploadedFields = uploadedLog.fields.map((field) => field.key);
    expect(uploadedFields).not.toContain('secret');
    expect(uploadedFields).not.toContain('internal');
    expect(logFieldData(uploadedLog, 'public')).toEqual({
      case: 'stringData',
      value: '<removed> visible',
    });
    expect((await sdk.claimCapture())?.id).toBeUndefined();
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'logUpload',
          value: create(Api.LogUploadResponseSchema, {
            uploadUuid: upload.requestType.value.uploadUuid,
          }),
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await sdk.claimCapture()).toBeUndefined();
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: 'v2-clear-server-state',
            clientStateUpdates: [
              create(Api.ClientStateUpdateSchema, {
                updateType: {
                  case: 'clearClientState',
                  value: create(Api.ClientStateUpdate_ClearClientStateSchema, {
                    scope: StateScope.FEATURE_FLAG,
                    stateKey: 'server_flag',
                  }),
                },
              }),
            ],
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                bufferConfigList: create(BufferConfigListSchema),
                workflowsConfiguration: workflowConfiguration(true),
              }),
            },
          }),
        },
      }),
    );
    let clearAcknowledged = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      clearAcknowledged = socket.sent.slice(1).some((bytes) => {
        const frame = fromBinary(Api.ApiRequestSchema, bytes);
        return (
          frame.requestType.case === 'configurationUpdateAck' &&
          frame.requestType.value.lastAppliedVersionNonce ===
            'v2-clear-server-state'
        );
      });
      if (clearAcknowledged) break;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(clearAcknowledged).toBe(true);
    expect(
      await (
        sdk as unknown as { store: LogStore }
      ).store.loadWorkflowVersionNonce(),
    ).toBe('v2-clear-server-state');
    expect(
      sdk.workflows.getState(StateScope.FEATURE_FLAG, 'server_flag'),
    ).toBeUndefined();
    for (const listener of listeners.get('pagehide') ?? [])
      listener({} as Event);
    expect(socket.readyState).toBe(3);
    for (const listener of listeners.get('pageshow') ?? [])
      listener({} as Event);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    const sameDocumentHandshake = fromBinary(
      Api.ApiRequestSchema,
      sockets[1].sent[0],
    );
    if (sameDocumentHandshake.requestType.case !== 'handshake')
      throw new Error('missing same-document handshake');
    expect(
      sameDocumentHandshake.requestType.value.configurationVersionNonce,
    ).toBe('v2-clear-server-state');
    expect(sameDocumentHandshake.requestType.value.runtimeVersionNonce).toBe(
      'runtime-v1',
    );
    for (const listener of listeners.get('pagehide') ?? [])
      listener({} as Event);
    await sdk.shutdown();
    expect(clearedIntervals).toHaveBeenCalledWith(uploaderInterval);
    const restarted = await initialize(options);
    expect(restarted.sessionId).toBe(sdk.sessionId);
    expect(restarted.entityId).toBeUndefined();
    expect(restarted.getRuntimeValue('enabled')).toBe(true);
    expect(restarted.getRuntimeValue('api.min_reconnect_interval_ms')).toBe(
      1_000,
    );
    expect(
      restarted.workflows.getState(StateScope.FEATURE_FLAG, 'server_flag'),
    ).toBeUndefined();
    expect(
      restarted.workflows.getState(StateScope.FEATURE_FLAG, 'preconfig_flag'),
    ).toBe('enabled');
    expect(sockets).toHaveLength(3);
    sockets[2].open();
    const resumedHandshake = fromBinary(
      Api.ApiRequestSchema,
      sockets[2].sent[0],
    );
    if (resumedHandshake.requestType.case !== 'handshake')
      throw new Error('missing resumed handshake');
    expect(
      resumedHandshake.requestType.value.stateUpdate?.opaqueEntityUpdate
        ?.opaqueEntityId,
    ).toBeUndefined();
    expect(resumedHandshake.requestType.value.runtimeVersionNonce).toBe(
      'runtime-v1',
    );
    expect(resumedHandshake.requestType.value.configurationVersionNonce).toBe(
      'v2-clear-server-state',
    );
    await restarted.configureWorkflows(workflowConfiguration());
    expect(
      await (
        restarted as unknown as { store: LogStore }
      ).store.loadWorkflowVersionNonce(),
    ).toBeUndefined();
    for (const listener of listeners.get('pagehide') ?? [])
      listener({} as Event);
    for (const listener of listeners.get('pageshow') ?? [])
      listener({} as Event);
    expect(sockets).toHaveLength(4);
    sockets[3].open();
    const previewHandshake = fromBinary(
      Api.ApiRequestSchema,
      sockets[3].sent[0],
    );
    if (previewHandshake.requestType.case !== 'handshake')
      throw new Error('missing preview handshake');
    expect(previewHandshake.requestType.value.configurationVersionNonce).toBe(
      '',
    );
    sockets[3].receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'handshake',
          value: create(Api.HandshakeResponseSchema),
        },
      }),
    );
    const nonceStore = (restarted as unknown as { store: LogStore }).store;
    const failNonceWrite = jest
      .spyOn(nonceStore, 'saveWorkflowVersionNonce')
      .mockRejectedValueOnce(new Error('nonce write failed'));
    sockets[3].receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: 'failed-nonce',
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                workflowsConfiguration: workflowConfiguration(),
              }),
            },
          }),
        },
      }),
    );
    let nonceNack = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      nonceNack = sockets[3].sent.slice(1).some((bytes) => {
        const frame = fromBinary(Api.ApiRequestSchema, bytes);
        return (
          frame.requestType.case === 'configurationUpdateAck' &&
          frame.requestType.value.nack?.versionNonce === 'failed-nonce'
        );
      });
      if (nonceNack) break;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(nonceNack).toBe(true);
    expect(await nonceStore.loadWorkflowVersionNonce()).toBeUndefined();
    failNonceWrite.mockRestore();

    const saveNonce = nonceStore.saveWorkflowVersionNonce.bind(nonceStore);
    let releaseFirstNonce!: () => void;
    const firstNonceGate = new Promise<void>((resolve) => {
      releaseFirstNonce = resolve;
    });
    let firstNonceStarted!: () => void;
    const firstNonceEntered = new Promise<void>((resolve) => {
      firstNonceStarted = resolve;
    });
    const gatedNonceWrite = jest
      .spyOn(nonceStore, 'saveWorkflowVersionNonce')
      .mockImplementationOnce(async (nonce) => {
        firstNonceStarted();
        await firstNonceGate;
        await saveNonce(nonce);
      });
    const sendConfiguration = (nonce: string) =>
      sockets[3].receive(
        create(Api.ApiResponseSchema, {
          responseType: {
            case: 'configurationUpdate',
            value: create(Api.ConfigurationUpdateSchema, {
              versionNonce: nonce,
              updateType: {
                case: 'stateOfTheWorld',
                value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                  workflowsConfiguration: workflowConfiguration(),
                }),
              },
            }),
          },
        }),
      );
    const configurationAcks = () =>
      sockets[3].sent.slice(1).flatMap((bytes) => {
        const frame = fromBinary(Api.ApiRequestSchema, bytes);
        return frame.requestType.case === 'configurationUpdateAck' &&
          frame.requestType.value.lastAppliedVersionNonce
          ? [frame.requestType.value.lastAppliedVersionNonce]
          : [];
      });
    sendConfiguration('ordered-v1');
    await firstNonceEntered;
    sendConfiguration('ordered-v2');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(configurationAcks()).not.toContain('ordered-v2');
    releaseFirstNonce();
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (configurationAcks().includes('ordered-v2')) break;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(configurationAcks().slice(-2)).toEqual(['ordered-v1', 'ordered-v2']);
    expect(await nonceStore.loadWorkflowVersionNonce()).toBe('ordered-v2');
    gatedNonceWrite.mockRestore();

    const cachedBeforeRejection = await nonceStore.loadWorkflowConfiguration();
    const invalidWorkflow = workflowConfiguration();
    invalidWorkflow.workflows[0].states[0].transitions[0].targetStateId =
      'missing';
    sockets[3].receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: 'invalid-graph',
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                workflowsConfiguration: invalidWorkflow,
              }),
            },
          }),
        },
      }),
    );
    let graphNacked = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      graphNacked = sockets[3].sent.slice(1).some((bytes) => {
        const frame = fromBinary(Api.ApiRequestSchema, bytes);
        return (
          frame.requestType.case === 'configurationUpdateAck' &&
          frame.requestType.value.nack?.versionNonce === 'invalid-graph'
        );
      });
      if (graphNacked) break;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(graphNacked).toBe(true);
    expect(await nonceStore.loadWorkflowConfiguration()).toEqual(
      cachedBeforeRejection,
    );
    expect(await nonceStore.loadWorkflowVersionNonce()).toBe('ordered-v2');

    const duplicateWorkflow = workflowConfiguration();
    duplicateWorkflow.workflows.push(duplicateWorkflow.workflows[0]);
    sockets[3].receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: 'duplicate-workflow',
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                workflowsConfiguration: duplicateWorkflow,
              }),
            },
          }),
        },
      }),
    );
    let duplicateNacked = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      duplicateNacked = sockets[3].sent.slice(1).some((bytes) => {
        const frame = fromBinary(Api.ApiRequestSchema, bytes);
        return (
          frame.requestType.case === 'configurationUpdateAck' &&
          frame.requestType.value.nack?.versionNonce === 'duplicate-workflow'
        );
      });
      if (duplicateNacked) break;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(duplicateNacked).toBe(true);
    expect(await nonceStore.loadWorkflowConfiguration()).toEqual(
      cachedBeforeRejection,
    );
    expect(await nonceStore.loadWorkflowVersionNonce()).toBe('ordered-v2');

    const configSaves = jest.spyOn(nonceStore, 'saveWorkflowConfiguration');
    let releaseShutdownNonce!: () => void;
    const shutdownNonceGate = new Promise<void>((resolve) => {
      releaseShutdownNonce = resolve;
    });
    let shutdownNonceStarted!: () => void;
    const shutdownNonceEntered = new Promise<void>((resolve) => {
      shutdownNonceStarted = resolve;
    });
    const shutdownNonceWrite = jest
      .spyOn(nonceStore, 'saveWorkflowVersionNonce')
      .mockImplementationOnce(async (nonce) => {
        shutdownNonceStarted();
        await shutdownNonceGate;
        await saveNonce(nonce);
      });
    sendConfiguration('shutdown-active');
    await shutdownNonceEntered;
    sendConfiguration('shutdown-queued');
    const shutdown = restarted.shutdown();
    releaseShutdownNonce();
    await shutdown;
    expect(configSaves).toHaveBeenCalledTimes(1);
    expect(shutdownNonceWrite).toHaveBeenCalledTimes(1);
    configSaves.mockRestore();
    shutdownNonceWrite.mockRestore();
    for (const result of startedIntervals.mock.results)
      if (result.type === 'return')
        expect(clearedIntervals).toHaveBeenCalledWith(result.value);
    expect(
      [...listeners.values()].every((callbacks) => callbacks.size === 0),
    ).toBe(true);
    startedIntervals.mockRestore();
    clearedIntervals.mockRestore();
  });
});

it('queues a first-class issue, uploads its original session and stack, and retries with the same ID', async () => {
  const { listeners, sockets } = installBrowserGlobals();
  const onDiagnostic = jest.fn();
  const options = {
    appId: `issue-${crypto.randomUUID()}`,
    appVersion: '1.0.0',
    endpoint: 'https://example.test',
    webSocketUrl: 'wss://example.test/v1/mux/ws',
    apiKey: 'test-key',
    issueReporting: { buildId: '101', captureUnhandledErrors: true },
    onDiagnostic,
  };
  const clock = jest.spyOn(Date, 'now');
  const error = new TypeError('Can’t open product');
  error.stack =
    'TypeError: Can’t open product\n    at openProduct (https://example.test/app.js?private=1:42:9)';
  const sdk = await initialize(options);
  let restarted: typeof sdk | undefined;
  try {
    const sessionId = sdk.sessionId;
    const id = await sdk.reportError(error, { test_run_id: 'shop-run' });
    expect(id).toBeTruthy();
    expect(await sdk.reportError(error)).toBe(id);
    sockets[0].open();
    sockets[0].receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'handshake',
          value: create(Api.HandshakeResponseSchema),
        },
      }),
    );
    const firstIntent = await waitForFrame(sockets[0], 'artifactIntent');
    expect(firstIntent.requestType.value).toMatchObject({
      intentUuid: id,
      artifactId: id,
      sessionId,
      typeId: 'client_report',
    });
    await sdk.shutdown();

    clock.mockReturnValue(Date.now() + 31_000);
    restarted = await initialize(options);
    restarted.startNewSession();
    expect(restarted.sessionId).not.toBe(sessionId);
    const socket = sockets[1];
    socket.open();
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'handshake',
          value: create(Api.HandshakeResponseSchema),
        },
      }),
    );
    const intent = await waitForFrame(socket, 'artifactIntent');
    expect(intent.requestType.value).toMatchObject({
      intentUuid: id,
      artifactId: id,
      sessionId,
      typeId: 'client_report',
    });
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'artifactIntent',
          value: create(Api.UploadArtifactIntentResponseSchema, {
            intentUuid: id,
            decision: {
              case: 'uploadImmediately',
              value: create(
                Api.UploadArtifactIntentResponse_UploadImmediatelySchema,
              ),
            },
          }),
        },
      }),
    );
    const upload = (await waitForFrame(socket, 'artifactUpload')).requestType;
    if (upload.case !== 'artifactUpload')
      throw new Error('missing issue upload');
    expect(upload.value).toMatchObject({
      artifactId: id,
      uploadUuid: id,
      sessionId,
      typeId: 'client_report',
      stateMetadata: {
        test_run_id: { dataType: { case: 'stringData', value: 'shop-run' } },
        _app_version_code: { dataType: { case: 'stringData', value: '101' } },
      },
    });
    const report = Report.getRootAsReport(
      new ByteBuffer(upload.value.contents),
    );
    expect(report.type()).toBe(ReportType.JavaScriptNonFatalError);
    expect(report.deviceMetrics()?.platform()).toBe(Platform.Unknown);
    expect(report.appMetrics()?.appId()).toBe(options.appId);
    expect(report.errors(0)?.name()).toBe('TypeError');
    expect(report.errors(0)?.reason()).toBe('Can’t open product');
    const frame = report.errors(0)?.stackTrace(0);
    expect(frame?.symbolName()).toBe('openProduct');
    expect(frame?.sourceFile()?.path()).toBe('https://example.test/app.js');
    expect(frame?.sourceFile()?.line()).toBe(42n);
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'artifactUpload',
          value: create(Api.UploadArtifactResponseSchema, { uploadUuid: id }),
        },
      }),
    );
    for (const callback of listeners.get('unhandledrejection') ?? [])
      callback({ reason: 'test rejection reason' } as unknown as Event);
    const rejection = await waitForFrame(
      socket,
      'artifactIntent',
      ({ requestType }) =>
        requestType.case === 'artifactIntent' &&
        requestType.value.intentUuid !== id,
    );
    expect(rejection.requestType.value).toMatchObject({
      sessionId: restarted.sessionId,
      metadata: {
        error_source: {
          dataType: { case: 'stringData', value: 'unhandledrejection' },
        },
      },
    });
    expect(onDiagnostic).toHaveBeenCalledWith('issue_report_acknowledged', id);
  } finally {
    await restarted?.shutdown();
    await sdk.shutdown();
    clock.mockRestore();
  }
  expect(listeners.get('unhandledrejection')?.size).toBe(0);
  expect(listeners.get('error')?.size).toBe(0);
});

function installReplayBrowserGlobals() {
  const globals = installBrowserGlobals();
  const child = {
    tagName: 'BUTTON',
    children: [],
    getAttribute: () => null,
    hasAttribute: () => false,
    getBoundingClientRect: () => ({
      left: 40,
      top: 50,
      right: 100,
      bottom: 90,
    }),
  };
  const blocked = {
    ...child,
    getBoundingClientRect: () => ({ left: 1, top: 1, right: 9, bottom: 9 }),
    hasAttribute: (name: string) => name === 'data-bitdrift-replay-block',
  };
  const body = { ...child, tagName: 'BODY', children: [child, blocked] };
  Object.assign(document, { body });
  Object.assign(window, {
    document,
    innerWidth: 320,
    innerHeight: 180,
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      backgroundColor: 'transparent',
      zIndex: '0',
    }),
  });
  return globals;
}

it('records an initial wireframe and another every three seconds while the page is visible', async () => {
  const { listeners } = installReplayBrowserGlobals();
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  const sdk = await initialize({
    appId: `wireframe-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
    sessionReplay: true,
  });
  const readLayout = jest.spyOn(window, 'getComputedStyle');
  try {
    jest.advanceTimersByTime(6_000);
    expect(readLayout).not.toHaveBeenCalled();
    expect(await sdk.readCapture(await sdk.capture())).toHaveLength(0);

    const unregister = sdk.registerReplayRecorder(startWireframeReplay);
    jest.advanceTimersByTime(0);
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(logs).toHaveLength(1);
    const request = encodeCaptureUpload(batch, logs, 'unit-test').requestType;
    if (request.case !== 'logUpload') throw new Error('missing replay log');
    const log = fromBinary(LogSchema, request.value.protoLogs[0]);
    expect(log.logType).toBe(LogType.REPLAY);
    const binary = logFieldData(log, 'screen');
    if (binary?.case !== 'binaryData')
      throw new Error('missing wireframe binary');
    expect([...binary.value.payload]).toEqual([
      0xf4,
      0,
      0,
      0,
      0,
      1,
      64,
      0,
      180, // viewport
      0xf1,
      0,
      40,
      0,
      50,
      0,
      60,
      0,
      40, // button
    ]);
    const countFrames = async () =>
      (await sdk.readCapture(await sdk.capture())).length;
    jest.advanceTimersByTime(2_999);
    expect(await countFrames()).toBe(1);
    jest.advanceTimersByTime(3_001);
    expect(await countFrames()).toBe(3);
    Object.assign(document, { hidden: true });
    jest.advanceTimersByTime(3_000);
    expect(await countFrames()).toBe(3);
    for (const listener of listeners.get('pagehide') ?? [])
      listener(new Event('pagehide'));
    Object.assign(document, { hidden: false });
    jest.advanceTimersByTime(3_000);
    expect(await countFrames()).toBe(3);
    for (const listener of listeners.get('pageshow') ?? [])
      listener(new Event('pageshow'));
    jest.runAllTicks();
    jest.advanceTimersByTime(0);
    expect(await countFrames()).toBe(4);
    jest.advanceTimersByTime(3_000);
    expect(await countFrames()).toBe(5);
    unregister();
    readLayout.mockClear();
    jest.advanceTimersByTime(6_000);
    expect(await countFrames()).toBe(5);
    expect(readLayout).not.toHaveBeenCalled();
  } finally {
    readLayout.mockRestore();
    await sdk.shutdown();
    jest.useRealTimers();
  }
});

it.each([
  ['workflow', 'batch'],
  ['workflow', 'single log'],
  ['remote', 'single log'],
] as const)(
  'flushes buffered replay through the %s capture using a %s with one staging slot',
  async (kind, emission) => {
    installReplayBrowserGlobals();
    const sdk = await initialize({
      appId: crypto.randomUUID(),
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test',
      sessionReplay: true,
      maxStagedLogs: 1,
    });
    const { store } = sdk as unknown as { store: LogStore };
    const timestamp = Date.now();
    let buffered = true;
    const stop = sdk.registerReplayRecorder((emit) => ({
      stop() {},
      flush() {
        if (!buffered) return;
        buffered = false;
        const event = { timestamp, fields: { rrweb: 'W10=' } };
        if (emission === 'batch') emit.batch!([event], 2);
        else emit(event);
      },
    }));
    try {
      if (kind === 'workflow') {
        sdk.configurePreviewWorkflows([
          {
            id: 'capture',
            execution: 'exclusive',
            states: [
              {
                id: 'waiting',
                transitions: [
                  {
                    to: 'finished',
                    matcher: {
                      type: 'message',
                      predicate: { op: 'equals', value: 'trigger' },
                    },
                    actions: [{ type: 'capture' }],
                  },
                ],
              },
              { id: 'finished', transitions: [] },
            ],
          },
        ]);
        // Apply configuration before the trigger enters the queue. Otherwise
        // the in-queue fallback can hide a failure to flush at submission.
        await (sdk as unknown as { pending: Promise<void> }).pending;
        await sdk.log('info', 'trigger', {}, { timestampMs: timestamp });
      } else {
        const earlier = sdk.log(
          'info',
          'earlier',
          {},
          { timestampMs: timestamp },
        );
        await (
          sdk as unknown as {
            handleTransportResponse(response: Api.ApiResponse): Promise<void>;
          }
        ).handleTransportResponse(
          create(Api.ApiResponseSchema, {
            responseType: {
              case: 'flushBuffers',
              value: create(Api.FlushBuffersSchema),
            },
          }),
        );
        await earlier;
      }
      const capture = await store.claim('test', Date.now(), 1000);
      expect(capture).toBeDefined();
      const rows = await store.readBatch(capture!);
      expect(rows.map((row) => row.message)).toEqual(
        kind === 'workflow'
          ? ['Screen captured', 'trigger']
          : ['earlier', 'Screen captured'],
      );
      expect(sdk.getStatus().diagnosticCounts.log_staging_limit ?? 0).toBe(0);
    } finally {
      stop();
      await sdk.shutdown();
    }
  },
);

it('starts and stops one replay recorder when registration expires an idle session', async () => {
  installReplayBrowserGlobals();
  const sdk = await initialize({
    appId: crypto.randomUUID(),
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test',
    sessionReplay: true,
    inactivityTimeoutMs: 60_000,
  });
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 90_000);
  const stop = jest.fn();
  const start = jest.fn(() => ({ stop }));
  try {
    const detach = sdk.registerReplayRecorder(start);
    detach();
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
    await sdk.shutdown();
  }
});

it('replaces an expired recorder before requesting its next scheduled frame', async () => {
  installReplayBrowserGlobals();
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  const sdk = await initialize({
    appId: crypto.randomUUID(),
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test',
    sessionReplay: true,
    inactivityTimeoutMs: 2_000,
  });
  try {
    const start = jest.fn(() => ({ captureFrame: jest.fn(), stop: jest.fn() }));
    const detach = sdk.registerReplayRecorder(start);
    jest.advanceTimersByTime(3_001);
    expect(start).toHaveBeenCalledTimes(2);
    const [first, second] = start.mock.results.map(({ value }) => value);
    expect(first.stop).toHaveBeenCalledTimes(1);
    expect(first.captureFrame).toHaveBeenCalledTimes(1);
    expect(second.captureFrame).toHaveBeenCalledTimes(1);
    detach();
    expect(second.stop).toHaveBeenCalledTimes(1);
  } finally {
    await sdk.shutdown();
    jest.useRealTimers();
  }
});

it('attributes a queued replay frame to the session in which it was captured', async () => {
  installReplayBrowserGlobals();
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  const sdk = await initialize({
    appId: crypto.randomUUID(),
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test',
    sessionReplay: true,
  });
  try {
    const original = sdk.sessionId;
    const detach = sdk.registerReplayRecorder(() => ({
      stop() {},
      captureFrame: () => new Uint8Array([42]),
    }));
    jest.advanceTimersByTime(0);
    detach();
    sdk.startNewSession();
    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs.map((log) => log.sessionId)).toEqual([original]);
  } finally {
    await sdk.shutdown();
    jest.useRealTimers();
  }
});

it('drains all replay parts under a one-log staging limit after unregistering', async () => {
  installReplayBrowserGlobals();
  const diagnostic = jest.fn();
  const sdk = await initialize({
    appId: crypto.randomUUID(),
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test',
    sessionReplay: true,
    maxStagedLogs: 1,
    maxStagedBytes: 4096,
    onDiagnostic: diagnostic,
  });
  const sessionId = sdk.sessionId;
  try {
    const timestamp = Date.now();
    const detach = sdk.registerReplayRecorder((emit) => {
      expect(emit.maxLogBytes).toBe(4096);
      return {
        stop() {
          const parts = [0, 1, 2].map((part) => ({
            timestamp,
            fields: {
              rrweb: 'W10=',
              rrweb_part: String(part),
              rrweb_parts: '3',
            },
          }));
          emit.batch!(parts, 12);
        },
      };
    });
    detach();
    await sdk.log('info', 'after replay', {}, { timestampMs: timestamp });
    sdk.startNewSession();

    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs.map((log) => log.fields.rrweb_part ?? log.message)).toEqual([
      '0',
      '1',
      '2',
      'after replay',
    ]);
    expect(logs.map((log) => log.sessionId)).toEqual(Array(4).fill(sessionId));
    expect(diagnostic).not.toHaveBeenCalledWith(
      'log_staging_limit',
      expect.anything(),
    );
  } finally {
    await sdk.shutdown();
  }
});

it('snapshots persistent and provider fields once when queuing a replay batch', async () => {
  installReplayBrowserGlobals();
  const sdk = await initialize({
    appId: crypto.randomUUID(),
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test',
    sessionReplay: true,
  });
  const context = { region: 'initial' };
  const provider = jest.fn(() => ({ user: 'provider', context }));
  try {
    sdk.addFieldProvider(provider);
    sdk.addField('user', 'Alice');
    const timestamp = Date.now();
    const detach = sdk.registerReplayRecorder((emit) => ({
      stop() {
        emit.batch!(
          ['0', '1'].map((part) => ({
            timestamp,
            fields: { rrweb: 'W10=', rrweb_part: part, rrweb_parts: '2' },
          })),
          6,
        );
      },
    }));
    detach();
    sdk.addField('user', 'Bob');
    context.region = 'changed';

    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs.map(({ fields }) => fields)).toEqual([
      expect.objectContaining({
        rrweb_part: '0',
        user: 'Alice',
        context: { region: 'initial' },
      }),
      expect.objectContaining({
        rrweb_part: '1',
        user: 'Alice',
        context: { region: 'initial' },
      }),
    ]);
    expect(provider).toHaveBeenCalledTimes(1);
  } finally {
    await sdk.shutdown();
  }
});

it('routes custom replay through REPLAY logs and restarts with a new session or document', async () => {
  const { listeners } = installReplayBrowserGlobals();
  const sdk = await initialize({
    appId: crypto.randomUUID(),
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
    sessionReplay: 'custom',
  });
  const timestamp = Date.now() - 100;
  const stop = jest.fn();
  const snapshot = 'a'.repeat(132 * 1024);
  const flush = jest.fn();
  const takeSnapshot = jest.fn(() => {
    late({ timestamp: Date.now(), fields: { rrweb: snapshot } });
  });
  let late: Parameters<ReplayRecorder>[0];
  const start = jest.fn((emit: Parameters<ReplayRecorder>[0]) => {
    late = emit;
    emit({ timestamp, fields: { rrweb: 'W10=' } });
    return {
      flush,
      takeSnapshot,
      stop: () => {
        stop();
        emit({ timestamp, fields: { rrweb: 'final' } });
      },
    };
  });
  try {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(await sdk.readCapture(await sdk.capture())).toHaveLength(0);
    const unregister = sdk.registerReplayRecorder(start);
    const first = sdk.sessionId;
    const batch = await sdk.capture();
    expect(takeSnapshot).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(2);
    const logs = await sdk.readCapture(batch);
    expect(logs).toHaveLength(2);
    expect(logs[1].fields.rrweb).toBe(snapshot);
    expect(logs[0]).toMatchObject({
      sessionId: first,
      timestampMs: timestamp,
      fields: { rrweb: 'W10=' },
    });
    const request = encodeCaptureUpload(batch, logs, 'unit-test').requestType;
    if (request.case !== 'logUpload') throw new Error('missing replay log');
    const log = fromBinary(LogSchema, request.value.protoLogs[0]);
    expect(log.logType).toBe(LogType.REPLAY);
    expect(logFieldData(log, 'rrweb')).toEqual({
      case: 'stringData',
      value: 'W10=',
    });
    expect(log.fields.some((f) => f.key === 'screen')).toBe(false);
    const oldEmit = late!;
    const second = sdk.startNewSession();
    oldEmit({ timestamp, fields: { rrweb: 'stale' } });
    const rotated = await sdk.readCapture(await sdk.capture());
    expect(
      rotated.filter((l) => l.fields.rrweb === 'final').map((l) => l.sessionId),
    ).toEqual([first]);
    expect(rotated.some((l) => l.fields.rrweb === 'stale')).toBe(false);
    expect(
      rotated.some((l) => l.sessionId === second && l.fields.rrweb === 'W10='),
    ).toBe(true);
    for (const listener of listeners.get('pagehide') ?? [])
      listener(new Event('pagehide'));
    expect(stop).toHaveBeenCalledTimes(2);
    for (const listener of listeners.get('pageshow') ?? [])
      listener(new Event('pageshow'));
    await Promise.resolve();
    expect(start).toHaveBeenCalledTimes(3);
    unregister();
    unregister();
    expect(stop).toHaveBeenCalledTimes(3);
  } finally {
    await sdk.shutdown();
  }
});

it('changes replay cadence and enablement from runtime snapshots for an opted-in app', async () => {
  const { sockets } = installBrowserGlobals();
  jest.useFakeTimers({
    doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'],
  });
  const options = {
    appId: `wireframe-runtime-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    apiKey: 'test-key',
    webSocketUrl: 'wss://example.test/v1/mux/ws',
  };
  const sdk = await initialize({
    ...options,
    sessionReplay: { intervalMs: 4_000 },
  });
  try {
    const stopFrames = jest.fn();
    const startFrames = jest.fn(() => ({
      captureFrame: () => Uint8Array.of(0xf4, 0, 0, 0, 0, 1, 64, 0, 180),
      stop: stopFrames,
    }));
    const unregister = sdk.registerReplayRecorder(startFrames);
    const socket = sockets[0];
    socket.open();
    const handshake = fromBinary(Api.ApiRequestSchema, socket.sent[0]);
    if (handshake.requestType.case !== 'handshake')
      throw new Error('missing handshake');
    expect(
      handshake.requestType.value.staticDeviceMetadata._session_replay_enabled
        .dataType,
    ).toEqual({ case: 'stringData', value: 'true' });
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'handshake',
          value: create(Api.HandshakeResponseSchema),
        },
      }),
    );
    const update = async (
      versionNonce: string,
      enabled: boolean,
      ms: number,
    ) => {
      socket.receive(
        create(Api.ApiResponseSchema, {
          responseType: {
            case: 'runtimeUpdate',
            value: create(Api.RuntimeUpdateSchema, {
              versionNonce,
              runtime: create(RuntimeSchema, {
                values: {
                  'session_replay.screens.enabled': create(
                    Runtime_ValueSchema,
                    {
                      type: { case: 'boolValue', value: enabled },
                    },
                  ),
                  'session_replay.screens.interval_ms': create(
                    Runtime_ValueSchema,
                    {
                      type: { case: 'uintValue', value: ms },
                    },
                  ),
                },
              }),
            }),
          },
        }),
      );
      await waitForFrame(
        socket,
        'runtimeUpdateAck',
        ({ requestType }) =>
          requestType.case === 'runtimeUpdateAck' &&
          requestType.value.lastAppliedVersionNonce === versionNonce,
      );
    };
    const countFrames = async () =>
      (await sdk.readCapture(await sdk.capture())).length;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    jest.advanceTimersByTime(3_999);
    expect(await countFrames()).toBe(1);
    jest.advanceTimersByTime(1);
    expect(await countFrames()).toBe(2);

    await update('shorter', true, 2_000);
    expect(startFrames).toHaveBeenCalledTimes(1);
    expect(stopFrames).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1_999);
    expect(await countFrames()).toBe(2);
    jest.advanceTimersByTime(1);
    expect(await countFrames()).toBe(3);

    await update('paused', false, 2_000);
    jest.advanceTimersByTime(4_000);
    expect(await countFrames()).toBe(3);
    await update('resumed', true, 2_000);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    jest.advanceTimersByTime(2_000);
    expect(await countFrames()).toBe(5);
    expect(startFrames).toHaveBeenCalledTimes(2);
    unregister();
    expect(stopFrames).toHaveBeenCalledTimes(2);

    const stop = jest.fn();
    const start = jest.fn(() => ({ stop }));
    sdk.registerReplayRecorder(start);
    await update('custom-paused', false, 2_000);
    expect(stop).toHaveBeenCalledTimes(1);
    await update('custom-resumed', true, 2_000);
    expect(start).toHaveBeenCalledTimes(2);
    await sdk.shutdown();
    expect(stop).toHaveBeenCalledTimes(2);
    const withoutOptIn = await initialize(options);
    withoutOptIn.registerReplayRecorder(start);
    expect(start).toHaveBeenCalledTimes(2);
    try {
      expect(
        withoutOptIn.getRuntimeValue('session_replay.screens.enabled'),
      ).toBe(true);
      jest.advanceTimersByTime(4_000);
      expect(
        await withoutOptIn.readCapture(await withoutOptIn.capture()),
      ).toHaveLength(5);
    } finally {
      await withoutOptIn.shutdown();
    }
  } finally {
    await sdk.shutdown();
    jest.useRealTimers();
  }
});

it('routes filtered live logs to matching tail streams without replaying them', async () => {
  const { sockets } = installBrowserGlobals();
  const onDiagnostic = jest.fn();
  const sdk = await initialize({
    appId: `live-tail-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: 'wss://example.test/v1/mux/ws',
    apiKey: 'test-key',
    onDiagnostic,
  });
  const handshake = (socket: FakeSocket) => {
    socket.open();
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'handshake',
          value: create(Api.HandshakeResponseSchema),
        },
      }),
    );
  };
  const configure = async (
    socket: FakeSocket,
    activeStreams: BdTailStream[],
  ) => {
    socket.receive(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: activeStreams.length ? 'tail-active' : 'tail-stopped',
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                workflowsConfiguration: create(W.WorkflowsConfigurationSchema),
                bdtailConfiguration: create(BdTailConfigurationsSchema, {
                  activeStreams,
                }),
                filtersConfiguration: create(FiltersConfigurationSchema, {
                  filters: [
                    create(FilterSchema, {
                      matcher: messageMatcher('matched'),
                      transforms: [
                        create(Filter_TransformSchema, {
                          transformType: {
                            case: 'removeField',
                            value: create(Filter_Transform_RemoveFieldSchema, {
                              name: 'secret',
                            }),
                          },
                        }),
                      ],
                    }),
                  ],
                }),
              }),
            },
          }),
        },
      }),
    );
    const nonce = activeStreams.length ? 'tail-active' : 'tail-stopped';
    const ack = await waitForFrame(
      socket,
      'configurationUpdateAck',
      ({ requestType }) =>
        requestType.case === 'configurationUpdateAck' &&
        (requestType.value.lastAppliedVersionNonce === nonce ||
          requestType.value.nack?.versionNonce === nonce),
    );
    expect(ack.requestType.value).toMatchObject({
      lastAppliedVersionNonce: nonce,
    });
  };
  const uploads = (socket: FakeSocket) =>
    socket.sent.flatMap((bytes) => {
      const request = fromBinary(Api.ApiRequestSchema, bytes).requestType;
      return request.case === 'logUpload' ? [request.value] : [];
    });
  const subscriptions = [
    create(BdTailStreamSchema, { streamId: 'all' }),
    create(BdTailStreamSchema, {
      streamId: 'selective',
      matcher: messageMatcher('matched'),
    }),
    create(BdTailStreamSchema, {
      streamId: 'unsupported',
      matcher: create(L.LogMatcherSchema),
    }),
  ];
  try {
    const socket = sockets[0];
    handshake(socket);
    await sdk.log('info', 'historical');
    await configure(socket, subscriptions);
    expect(uploads(socket)).toHaveLength(0);
    expect(onDiagnostic).toHaveBeenCalledWith(
      'live_tail_matcher_rejected',
      expect.any(String),
    );

    await sdk.setFeatureFlagExposure('checkout', 'enabled');
    await sdk.log('info', 'matched', { secret: 'private', visible: 'yes' });
    await sdk.log('warning', 'unmatched');
    const tailUploads = uploads(socket);
    expect(tailUploads).toHaveLength(2);
    for (const upload of tailUploads) {
      expect(upload.bufferUuid).toBe('streamed');
      expect(upload.ackless).toBe(true);
      expect(upload.protoLogs).toHaveLength(1);
    }
    const [matched, unmatched] = tailUploads.map((upload) =>
      fromBinary(LogSchema, upload.protoLogs[0]),
    );
    expect(matched.streamIds).toEqual(['all', 'selective']);
    expect(matched.sessionId).toBe(sdk.sessionId);
    expect(matched.fields.map((field) => field.key)).toContain('visible');
    expect(matched.fields.map((field) => field.key)).not.toContain('secret');
    expect(unmatched.streamIds).toEqual(['all']);

    socket.bufferedAmount = 256 * 1024;
    await sdk.log('info', 'backpressured');
    socket.bufferedAmount = 0;
    await sdk.log('info', 'resumed');
    expect(uploads(socket)).toHaveLength(3);
    expect(onDiagnostic).toHaveBeenCalledWith(
      'live_tail_log_dropped',
      undefined,
    );

    sdk.setSleepMode(true);
    await sdk.log('info', 'sleeping');
    sdk.setSleepMode(false);
    expect(sockets).toHaveLength(2);
    const reconnect = sockets[1];
    handshake(reconnect);
    expect(
      fromBinary(Api.ApiRequestSchema, reconnect.sent[0]).requestType.value,
    ).toMatchObject({ configurationVersionNonce: '' });
    await sdk.log('info', 'before-fresh-subscription');
    expect(uploads(reconnect)).toHaveLength(0);

    await configure(reconnect, subscriptions);
    await sdk.log('info', 'after-fresh-subscription');
    expect(uploads(reconnect)).toHaveLength(1);
    await configure(reconnect, []);
    await sdk.log('info', 'after-tail-stopped');
    expect(uploads(reconnect)).toHaveLength(1);
    const retained = await sdk.readCapture(await sdk.capture());
    expect(retained.map((log) => log.message)).toEqual([
      'historical',
      'matched',
      'unmatched',
      'backpressured',
      'resumed',
      'sleeping',
      'before-fresh-subscription',
      'after-fresh-subscription',
      'after-tail-stopped',
    ]);
  } finally {
    await sdk.shutdown();
  }
});
