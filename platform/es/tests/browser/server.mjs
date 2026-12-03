import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { TimestampSchema } from '@bufbuild/protobuf/wkt';
import { WebSocketServer } from 'ws';
import {
  MUX_PROTOCOL,
  muxProtocols,
  onMuxPayload,
  writeMux,
  maxMuxMessageBytes,
} from './mux-wire.mjs';
import {
  ClientApiProto as Api,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowProto as W,
} from '../../packages/browser/dist/index.js';
import { LogSchema } from '../../packages/browser/dist/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import {
  BdTailConfigurationsSchema,
  BdTailStreamSchema,
  DeviceCommandRequestSchema,
} from '../../packages/browser/dist/generated/bitdrift_public/protobuf/bdtail/v1/bdtail_config_pb.js';
import {
  WorkflowCommandSelectorSchema,
  WorkflowCommandSelector_RegisteredCommandSchema,
} from '../../packages/browser/dist/generated/bitdrift_public/protobuf/workflow/v1/workflow_command_pb.js';
import { DataSchema } from '../../packages/browser/dist/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import {
  BufferConfigListSchema,
  BufferConfigSchema,
  BufferConfig_BufferFilterSchema,
  BufferConfig_BufferSizesSchema,
  LogMatcherSchema,
  LogMatcher_BaseLogMatcherSchema,
  LogMatcher_BaseLogMatcher_LogLevelMatchSchema,
  LogMatcher_BaseLogMatcher_TagMatchSchema,
  LogMatcher_BaseLogMatcher_StringMatchType,
} from '../../packages/browser/dist/generated/bitdrift_public/protobuf/config/v1/config_pb.js';
import {
  FilterSchema,
  FiltersConfigurationSchema,
  Filter_TransformSchema,
  Filter_Transform_RemoveFieldSchema,
  Filter_Transform_RegexMatchAndSubstituteFieldSchema,
} from '../../packages/browser/dist/generated/bitdrift_public/protobuf/filter/v1/filter_pb.js';
import { StateScope } from '../../packages/browser/dist/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import { StateValueSchema } from '../../packages/browser/dist/generated/bitdrift_public/protobuf/state/v1/state_payload_pb.js';
import { StateValueMatchSchema } from '../../packages/browser/dist/generated/bitdrift_public/protobuf/state/v1/matcher_pb.js';

const uploads = new Set();
const logUploadAttempts = [];
const received = [];
const activeSockets = new Set();
const handshakes = new Map();
const commandUpdates = [];
const commandOwners = new Map();
const sankeyPaths = new Map();
const sankeyIntents = [];
const metrics = [];
const metricUploads = [];
const appliedMetricUploadIds = new Set();
const benchmarkResults = [];
const logIntents = [];
let intentCount = 0;
let dropNextAck = false;
let dropNextCommandAck = false;
let dropNextTerminalCommandAck = false;
let dropNextSankeyAck = false;
let dropNextMetricAck = false;
let serverStateMode = false;
let histogramRetryMode = false;
let bufferLimitMode = false;
let multiBufferMode = false;
let timeoutWorkflowMode = false;
let generatedChainMode = false;
const generatedChainFixture = JSON.parse(
  readFileSync(
    new URL(
      '../../packages/browser/test/fixtures/native-generated-log-chain.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const backendWebSocketUrl = process.env.BROWSER_BACKEND_WS_URL;
const backendApiKey = process.env.BROWSER_API_KEY;
const tlsCertPath = process.env.BROWSER_TLS_CERT_PATH;
const tlsKeyPath = process.env.BROWSER_TLS_KEY_PATH;
if (Boolean(tlsCertPath) !== Boolean(tlsKeyPath)) {
  throw new Error(
    'BROWSER_TLS_CERT_PATH and BROWSER_TLS_KEY_PATH must be set together',
  );
}
if (backendWebSocketUrl && !backendApiKey) {
  throw new Error('BROWSER_API_KEY is required in backend mode');
}

function filterConfiguration() {
  return create(FiltersConfigurationSchema, {
    filters: [
      create(FilterSchema, {
        matcher: create(L.LogMatcherSchema, {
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
                      value: 'filter-trigger',
                    },
                  }),
                }),
              },
            }),
          },
        }),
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
                  scrubbingTarget: { case: 'name', value: 'public' },
                  pattern: '^(?<secret>sensitive)(?<rest>.*)$',
                  substitution: '<removed>${rest}',
                },
              ),
            },
          }),
        ],
      }),
    ],
  });
}

function workflowConfiguration() {
  const matcher = create(L.LogMatcherSchema, {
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
  const result = create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: 'demo-trigger',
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
                        {
                          id: 'demo-flush',
                          bufferIds: multiBufferMode
                            ? ['demo-alpha', 'demo-beta']
                            : [],
                        },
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
  const journeyMatcher = (text) =>
    create(L.LogMatcherSchema, {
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
  const journeyTransition = (to, text, actions = [], extensions = []) =>
    create(W.Workflow_TransitionSchema, {
      targetStateId: to,
      rule: create(W.Workflow_RuleSchema, {
        ruleType: {
          case: 'ruleLogMatch',
          value: create(W.Workflow_RuleLogMatchSchema, {
            logMatcher: journeyMatcher(text),
            count: 1,
          }),
        },
      }),
      actions,
      extensions,
    });
  result.workflows.push(
    create(W.WorkflowSchema, {
      id: 'demo-sankey',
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
            journeyTransition(
              'middle',
              'journey-start',
              [],
              [
                create(W.Workflow_TransitionExtensionSchema, {
                  extensionType: {
                    case: 'sankeyDiagramValueExtraction',
                    value: create(
                      W.Workflow_TransitionExtension_SankeyDiagramValueExtractionSchema,
                      {
                        sankeyDiagramId: 'browser_journey',
                        valueType: { case: 'fixed', value: 'start' },
                      },
                    ),
                  },
                }),
              ],
            ),
          ],
        }),
        create(W.Workflow_StateSchema, {
          id: 'middle',
          transitions: [
            journeyTransition(
              'end',
              'journey-done',
              [
                create(W.Workflow_ActionSchema, {
                  actionType: {
                    case: 'actionEmitSankeyDiagram',
                    value: create(
                      W.Workflow_Action_ActionEmitSankeyDiagramSchema,
                      {
                        id: 'browser_journey',
                        limit: 10,
                      },
                    ),
                  },
                }),
              ],
              [
                create(W.Workflow_TransitionExtensionSchema, {
                  extensionType: {
                    case: 'sankeyDiagramValueExtraction',
                    value: create(
                      W.Workflow_TransitionExtension_SankeyDiagramValueExtractionSchema,
                      {
                        sankeyDiagramId: 'browser_journey',
                        valueType: { case: 'fixed', value: 'done' },
                      },
                    ),
                  },
                }),
              ],
            ),
          ],
        }),
        create(W.Workflow_StateSchema, { id: 'end' }),
      ],
    }),
  );
  result.workflows.push(
    create(W.WorkflowSchema, {
      id: 'demo-command-recovery',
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
            journeyTransition('end', 'command-recovery', [
              create(W.Workflow_ActionSchema, {
                actionType: {
                  case: 'actionRunCommand',
                  value: create(W.Workflow_Action_ActionRunCommandSchema, {
                    commandSelector: create(WorkflowCommandSelectorSchema, {
                      commandSelector: {
                        case: 'registeredCommand',
                        value: create(
                          WorkflowCommandSelector_RegisteredCommandSchema,
                          { registeredCommandId: 'browser-demo.pending' },
                        ),
                      },
                    }),
                  }),
                },
              }),
            ]),
          ],
        }),
        create(W.Workflow_StateSchema, { id: 'end' }),
      ],
    }),
  );
  if (serverStateMode) {
    const stateMatcher = (scope, stateKey, matchValue) =>
      create(L.LogMatcherSchema, {
        matcher: {
          case: 'baseMatcher',
          value: create(L.LogMatcher_BaseLogMatcherSchema, {
            matchType: {
              case: 'stateMatch',
              value: create(L.LogMatcher_BaseLogMatcher_StateMatchSchema, {
                scope,
                stateKey,
                stateValueMatch: create(StateValueMatchSchema, {
                  valueMatch: {
                    case: 'stringValueMatch',
                    value: create(V.StringValueMatchSchema, {
                      operator: V.Operator.EQUALS,
                      stringValueMatchType: {
                        case: 'matchValue',
                        value: matchValue,
                      },
                    }),
                  },
                }),
              }),
            },
          }),
        },
      });
    const matcher = create(L.LogMatcherSchema, {
      matcher: {
        case: 'andMatcher',
        value: create(L.LogMatcher_MatcherListSchema, {
          logMatchers: [
            journeyMatcher('retained'),
            stateMatcher(StateScope.FEATURE_FLAG, 'server_flag', 'enabled'),
            stateMatcher(StateScope.SYSTEM, 'known_entity', 'true'),
          ],
        }),
      },
    });
    result.workflows.push(
      create(W.WorkflowSchema, {
        id: 'demo-server-state',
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
                        id: 'server-state-counter',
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
    );
  }
  if (histogramRetryMode) {
    result.workflows.push(
      create(W.WorkflowSchema, {
        id: 'demo-histogram-retry',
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
                      logMatcher: journeyMatcher('retained'),
                      count: 1,
                    }),
                  },
                }),
                actions: [
                  create(W.Workflow_ActionSchema, {
                    actionType: {
                      case: 'actionEmitMetric',
                      value: create(W.Workflow_Action_ActionEmitMetricSchema, {
                        id: 'server-histogram-retry',
                        metricType: {
                          case: 'histogram',
                          value: create(
                            W.Workflow_Action_ActionEmitMetric_HistogramSchema,
                          ),
                        },
                        valueExtractorType: { case: 'fixed', value: 42 },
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
    );
  }
  if (timeoutWorkflowMode) {
    result.workflows.push(
      create(W.WorkflowSchema, {
        id: 'demo-suspended-timeout',
        execution: create(W.Workflow_ExecutionSchema, {
          executionType: {
            case: 'executionExclusive',
            value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
          },
        }),
        states: [
          create(W.Workflow_StateSchema, {
            id: 'start',
            transitions: [journeyTransition('waiting', 'retained')],
          }),
          create(W.Workflow_StateSchema, {
            id: 'waiting',
            timeout: create(W.Workflow_TransitionTimeoutSchema, {
              targetStateId: 'end',
              timeoutMs: 300n,
              actions: [
                create(W.Workflow_ActionSchema, {
                  actionType: {
                    case: 'actionEmitMetric',
                    value: create(W.Workflow_Action_ActionEmitMetricSchema, {
                      id: 'suspended-timeout-counter',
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
          create(W.Workflow_StateSchema, { id: 'end' }),
        ],
      }),
    );
  }
  if (generatedChainMode) {
    const native = fromBinary(
      W.WorkflowsConfigurationSchema,
      Buffer.from(generatedChainFixture.workflowBytesBase64, 'base64'),
    );
    const chain = native.workflows[0];
    const finalTransition = chain?.states.find((state) => state.id === 'C')
      ?.transitions[0];
    if (!finalTransition)
      throw new Error('native generated-chain fixture has no final transition');
    finalTransition.actions.push(
      create(W.Workflow_ActionSchema, {
        actionType: {
          case: 'actionFlushBuffers',
          value: create(W.Workflow_Action_ActionFlushBuffersSchema, {
            id: 'native-chain-capture',
          }),
        },
      }),
    );
    result.workflows.push(chain);
  }
  return result;
}

function serverStateUpdate(scope, stateKey, valueType) {
  return create(Api.ClientStateUpdateSchema, {
    updateType: {
      case: 'setClientState',
      value: create(Api.ClientStateUpdate_SetClientStateSchema, {
        scope,
        stateKey,
        stateValue: create(StateValueSchema, { valueType }),
      }),
    },
  });
}

function bufferConfiguration() {
  if (multiBufferMode) {
    const bufferForPage = (id, page) =>
      create(BufferConfigSchema, {
        id,
        filters: [
          create(BufferConfig_BufferFilterSchema, {
            filter: create(LogMatcherSchema, {
              matchType: {
                case: 'baseMatcher',
                value: create(LogMatcher_BaseLogMatcherSchema, {
                  matchType: {
                    case: 'tagMatch',
                    value: create(LogMatcher_BaseLogMatcher_TagMatchSchema, {
                      tagKey: 'page',
                      matchType:
                        LogMatcher_BaseLogMatcher_StringMatchType.EXACT,
                      matchValue: page,
                    }),
                  },
                }),
              },
            }),
          }),
        ],
      });
    return create(BufferConfigListSchema, {
      bufferConfig: [
        bufferForPage('demo-alpha', '?page=alpha'),
        bufferForPage('demo-beta', '?page=beta'),
      ],
    });
  }
  return create(BufferConfigListSchema, {
    bufferConfig: [
      create(BufferConfigSchema, {
        id: 'demo-trigger',
        bufferSizes: bufferLimitMode
          ? create(BufferConfig_BufferSizesSchema, {
              volatileBufferSizeBytes: 256,
              nonVolatileBufferSizeBytes: 2048,
            })
          : undefined,
        filters: [
          create(BufferConfig_BufferFilterSchema, {
            filter: create(LogMatcherSchema, {
              matchType: {
                case: 'baseMatcher',
                value: create(LogMatcher_BaseLogMatcherSchema, {
                  matchType: {
                    case: 'logLevelMatch',
                    value: create(
                      LogMatcher_BaseLogMatcher_LogLevelMatchSchema,
                      {
                        operator: 4,
                        logLevel: 0,
                      },
                    ),
                  },
                }),
              },
            }),
          }),
        ],
      }),
      create(BufferConfigSchema, { id: 'demo-continuous', type: 1 }),
    ],
  });
}

function send(socket, response) {
  writeMux(
    socket,
    toBinary(Api.ApiResponseSchema, response),
    response.responseType.case === 'configurationUpdate',
  );
}

const handleRequest = async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/__benchmark') {
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(benchmarkResults));
      return;
    }
    if (request.method === 'POST') {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 64 * 1024) {
          response.writeHead(413);
          response.end('Benchmark result too large');
          return;
        }
        chunks.push(chunk);
      }
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof result.marker !== 'string' || result.marker.length > 128)
          throw new Error('Invalid benchmark marker');
        if (benchmarkResults.length >= 32) benchmarkResults.shift();
        benchmarkResults.push(result);
        response.writeHead(204);
        response.end();
      } catch {
        response.writeHead(400);
        response.end('Invalid benchmark result');
      }
      return;
    }
    response.writeHead(405);
    response.end();
    return;
  }
  if (url.pathname === '/__sdk-config') {
    const address = server.address();
    const origin = `${tlsCertPath ? 'https' : 'http'}://127.0.0.1:${address.port}`;
    response.writeHead(200, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
    response.end(
      JSON.stringify({
        endpoint: backendWebSocketUrl
          ? new URL(backendWebSocketUrl).origin
          : origin,
        webSocketUrl:
          backendWebSocketUrl ??
          `${tlsCertPath ? 'wss' : 'ws'}://127.0.0.1:${address.port}/v1/mux/ws`,
        apiKey: backendApiKey ?? 'local-dev-key',
      }),
    );
    return;
  }
  if (url.pathname === '/__received') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify(
        backendWebSocketUrl
          ? {
              mode: 'backend',
              message: 'Query logs through the local Loop API.',
            }
          : {
              uploads: [...uploads],
              logUploadAttempts,
              logs: received,
              activeConnections: activeSockets.size,
              intentCount,
              logIntents,
              commandUpdates,
              sankeyPaths: [...sankeyPaths.values()],
              sankeyIntents,
              metrics,
              metricUploads,
            },
      ),
    );
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__drop-next-ack') {
    dropNextAck = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__drop-next-sankey-ack') {
    dropNextSankeyAck = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__drop-next-metric-ack') {
    dropNextMetricAck = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (
    request.method === 'POST' &&
    url.pathname === '/__drop-next-command-ack'
  ) {
    dropNextCommandAck = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (
    request.method === 'POST' &&
    url.pathname === '/__drop-next-command-terminal-ack'
  ) {
    dropNextTerminalCommandAck = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__disconnect') {
    const socket = activeSockets.values().next().value;
    if (backendWebSocketUrl || !socket) {
      response.writeHead(409);
      response.end('No simulator client connected');
      return;
    }
    socket.close();
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__send-command') {
    const socket = activeSockets.values().next().value;
    const handshake = handshakes.get(socket);
    if (backendWebSocketUrl || !handshake) {
      response.writeHead(409);
      response.end('No simulator client connected');
      return;
    }
    const commandId = randomUUID();
    commandOwners.set(commandId, handshake.sdkInstanceId);
    send(
      socket,
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'configurationUpdate',
          value: create(Api.ConfigurationUpdateSchema, {
            versionNonce: `command-${commandId}`,
            updateType: {
              case: 'stateOfTheWorld',
              value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                workflowsConfiguration: workflowConfiguration(),
                bufferConfigList: bufferConfiguration(),
                filtersConfiguration: filterConfiguration(),
                bdtailConfiguration: create(BdTailConfigurationsSchema, {
                  activeStreams: [
                    create(BdTailStreamSchema, {
                      streamId: commandId,
                      deviceCommand: create(DeviceCommandRequestSchema, {
                        commandId,
                        sdkInstanceId: handshake.sdkInstanceId,
                        expiresAt: create(TimestampSchema, {
                          seconds: BigInt(Math.ceil(Date.now() / 1000) + 60),
                        }),
                        commandSelector: create(WorkflowCommandSelectorSchema, {
                          commandSelector: {
                            case: 'registeredCommand',
                            value: create(
                              WorkflowCommandSelector_RegisteredCommandSchema,
                              {
                                registeredCommandId: 'browser-demo.echo',
                              },
                            ),
                          },
                          arguments: {
                            message: create(DataSchema, {
                              dataType: {
                                case: 'stringData',
                                value: 'browser-matrix',
                              },
                            }),
                          },
                        }),
                      }),
                    }),
                  ],
                }),
              }),
            },
          }),
        },
      }),
    );
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ commandId }));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__remote-flush') {
    if (backendWebSocketUrl || !activeSockets.size) {
      response.writeHead(409);
      response.end('No simulator client connected');
      return;
    }
    send(
      activeSockets.values().next().value,
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'flushBuffers',
          value: create(Api.FlushBuffersSchema, {
            bufferIdList: ['demo-trigger'],
            streaming: create(
              W.Workflow_Action_ActionFlushBuffers_StreamingSchema,
              {
                destinationStreamingBufferIds: ['demo-continuous'],
                terminationCriteria: [
                  create(
                    W.Workflow_Action_ActionFlushBuffers_Streaming_TerminationCriterionSchema,
                    {
                      type: {
                        case: 'logsCount',
                        value: create(
                          W.Workflow_Action_ActionFlushBuffers_Streaming_TerminationCriterion_LogsCountSchema,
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
      }),
    );
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__reset') {
    uploads.clear();
    logUploadAttempts.length = 0;
    received.length = 0;
    dropNextAck = false;
    dropNextCommandAck = false;
    dropNextTerminalCommandAck = false;
    commandUpdates.length = 0;
    commandOwners.clear();
    sankeyPaths.clear();
    sankeyIntents.length = 0;
    metrics.length = 0;
    metricUploads.length = 0;
    appliedMetricUploadIds.clear();
    benchmarkResults.length = 0;
    dropNextSankeyAck = false;
    dropNextMetricAck = false;
    intentCount = 0;
    logIntents.length = 0;
    serverStateMode = false;
    histogramRetryMode = false;
    bufferLimitMode = false;
    multiBufferMode = false;
    timeoutWorkflowMode = false;
    generatedChainMode = false;
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__enable-server-state') {
    serverStateMode = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (
    request.method === 'POST' &&
    url.pathname === '/__enable-histogram-retry'
  ) {
    histogramRetryMode = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__enable-buffer-limit') {
    bufferLimitMode = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'POST' && url.pathname === '/__enable-multi-buffer') {
    multiBufferMode = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (
    request.method === 'POST' &&
    url.pathname === '/__enable-timeout-workflow'
  ) {
    timeoutWorkflowMode = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (
    request.method === 'POST' &&
    url.pathname === '/__enable-generated-chain'
  ) {
    generatedChainMode = true;
    response.writeHead(204);
    response.end();
    return;
  }
  if (url.pathname === '/blank') {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(
      '<!doctype html><html><body>Browser SDK test page</body></html>',
    );
    return;
  }
  if (url.pathname === '/sdk.js' || url.pathname === '/sdk-regex-worker.js') {
    const bundle =
      url.pathname === '/sdk.js' ? 'browser.js' : 'browser.regex-worker.js';
    try {
      const content = await readFile(
        new URL(`../../packages/browser/dist/${bundle}`, import.meta.url),
      );
      if (
        url.pathname === '/sdk-regex-worker.js' &&
        url.searchParams.has('cold-start')
      )
        await delay(200);
      response.writeHead(200, { 'content-type': 'text/javascript' });
      response.end(content);
    } catch {
      response.writeHead(404);
      response.end('Build the browser SDK first');
    }
    return;
  }
  const filename =
    url.pathname === '/demo.js'
      ? 'demo.js'
      : url.pathname === '/mobile-performance'
        ? 'mobile-performance.html'
        : 'index.html';
  try {
    const content = await readFile(
      new URL(
        filename === 'demo.js'
          ? './public/demo.js'
          : filename === 'mobile-performance.html'
            ? './mobile-performance.html'
            : './index.html',
        import.meta.url,
      ),
    );
    response.writeHead(200, {
      'content-type': filename === 'demo.js' ? 'text/javascript' : 'text/html',
    });
    response.end(content);
  } catch {
    response.writeHead(404);
    response.end('Build the demo first');
  }
};

const server = tlsCertPath
  ? createHttpsServer(
      { cert: await readFile(tlsCertPath), key: await readFile(tlsKeyPath) },
      handleRequest,
    )
  : createHttpServer(handleRequest);

const localProtocols = muxProtocols('local-dev-key');
const sockets = new WebSocketServer({
  server,
  path: '/v1/mux/ws',
  maxPayload: maxMuxMessageBytes,
  verifyClient: ({ req }, done) => {
    const protocols =
      req.headers['sec-websocket-protocol']
        ?.split(',')
        .map((protocol) => protocol.trim()) ?? [];
    const authenticated = localProtocols.every((protocol) =>
      protocols.includes(protocol),
    );
    done(authenticated, authenticated ? 101 : 401);
  },
  handleProtocols: () => MUX_PROTOCOL,
});
sockets.on('connection', (socket) => {
  const connectionId = randomUUID();
  let handshaken = false;
  onMuxPayload(
    socket,
    (payload) => {
      const request = fromBinary(Api.ApiRequestSchema, payload);
      if (!handshaken) {
        if (request.requestType.case !== 'handshake')
          throw new Error('handshake required');
        const platform =
          request.requestType.value.staticDeviceMetadata.platform?.dataType;
        if (platform?.case !== 'stringData' || platform.value !== 'android')
          throw new Error('this demo configuration targets Android');
        handshaken = true;
        activeSockets.add(socket);
        handshakes.set(socket, request.requestType.value);
        send(
          socket,
          create(Api.ApiResponseSchema, {
            responseType: {
              case: 'handshake',
              value: create(Api.HandshakeResponseSchema, {
                clientStateUpdates: serverStateMode
                  ? [
                      serverStateUpdate(
                        StateScope.FEATURE_FLAG,
                        'server_flag',
                        {
                          case: 'stringValue',
                          value: 'enabled',
                        },
                      ),
                    ]
                  : [],
              }),
            },
          }),
        );
        send(
          socket,
          create(Api.ApiResponseSchema, {
            responseType: {
              case: 'configurationUpdate',
              value: create(Api.ConfigurationUpdateSchema, {
                versionNonce: 'demo-v1',
                clientStateUpdates: serverStateMode
                  ? [
                      serverStateUpdate(StateScope.SYSTEM, 'known_entity', {
                        case: 'boolValue',
                        value: true,
                      }),
                    ]
                  : [],
                updateType: {
                  case: 'stateOfTheWorld',
                  value: create(Api.ConfigurationUpdate_StateOfTheWorldSchema, {
                    workflowsConfiguration: workflowConfiguration(),
                    bufferConfigList: bufferConfiguration(),
                    filtersConfiguration: filterConfiguration(),
                  }),
                },
              }),
            },
          }),
        );
        return;
      }
      if (request.requestType.case === 'logUploadIntent') {
        intentCount += 1;
        const intent = request.requestType.value;
        logIntents.push({
          intentUuid: intent.intentUuid,
          bufferId: intent.bufferId,
          sessionId: intent.sessionId,
          logCount: intent.logCount,
          byteCount: intent.byteCount,
          workflowActionIds:
            intent.intentType.case === 'workflowActionUpload'
              ? intent.intentType.value.workflowActionIds
              : [],
        });
        send(
          socket,
          create(Api.ApiResponseSchema, {
            responseType: {
              case: 'logUploadIntent',
              value: create(Api.LogUploadIntentResponseSchema, {
                intentUuid: request.requestType.value.intentUuid,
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
        return;
      }
      if (request.requestType.case === 'statsUpload') {
        const upload = request.requestType.value;
        metricUploads.push(upload.uploadUuid);
        if (!appliedMetricUploadIds.has(upload.uploadUuid)) {
          appliedMetricUploadIds.add(upload.uploadUuid);
          for (const snapshot of upload.snapshot)
            if (snapshot.snapshotType.case === 'metrics')
              for (const metric of snapshot.snapshotType.value.metric)
                metrics.push({
                  uploadUuid: upload.uploadUuid,
                  name:
                    metric.metricNameType.case === 'metricId'
                      ? metric.metricNameType.value
                      : '',
                  tags: metric.tags,
                  kind: metric.data.case,
                  value:
                    metric.data.case === 'inlineHistogramValues'
                      ? metric.data.value.values[0]
                      : metric.data.case === 'counter'
                        ? Number(metric.data.value.value)
                        : null,
                });
        }
        if (dropNextMetricAck) {
          dropNextMetricAck = false;
          return;
        }
        send(
          socket,
          create(Api.ApiResponseSchema, {
            responseType: {
              case: 'statsUpload',
              value: create(Api.StatsUploadResponseSchema, {
                uploadUuid: upload.uploadUuid,
              }),
            },
          }),
        );
        return;
      }
      if (request.requestType.case === 'sankeyIntent') {
        const intent = request.requestType.value;
        const key = `${intent.sankeyDiagramId}:${intent.pathId}`;
        sankeyIntents.push({
          id: intent.intentUuid,
          diagramId: intent.sankeyDiagramId,
          pathId: intent.pathId,
        });
        send(
          socket,
          create(Api.ApiResponseSchema, {
            responseType: {
              case: 'sankeyIntentResponse',
              value: create(Api.SankeyIntentResponseSchema, {
                intentUuid: intent.intentUuid,
                decision: sankeyPaths.has(key)
                  ? {
                      case: 'drop',
                      value: create(Api.SankeyIntentResponse_DropSchema),
                    }
                  : {
                      case: 'uploadImmediately',
                      value: create(
                        Api.SankeyIntentResponse_UploadImmediatelySchema,
                      ),
                    },
              }),
            },
          }),
        );
        return;
      }
      if (request.requestType.case === 'sankeyPathUpload') {
        const upload = request.requestType.value;
        const key = `${upload.id}:${upload.pathId}`;
        if (!sankeyPaths.has(key))
          sankeyPaths.set(key, {
            uploadUuid: upload.uploadUuid,
            diagramId: upload.id,
            pathId: upload.pathId,
            nodes: upload.nodes.map((node) => node.extractedValue),
          });
        if (dropNextSankeyAck) {
          dropNextSankeyAck = false;
          return;
        }
        send(
          socket,
          create(Api.ApiResponseSchema, {
            responseType: {
              case: 'sankeyDiagramUpload',
              value: create(Api.SankeyPathUploadResponseSchema, {
                uploadUuid: upload.uploadUuid,
              }),
            },
          }),
        );
        return;
      }
      if (request.requestType.case === 'deviceCommandUpdate') {
        const update = request.requestType.value;
        const validOwner =
          !commandOwners.has(update.commandId) ||
          commandOwners.get(update.commandId) ===
            handshakes.get(socket)?.sdkInstanceId;
        commandUpdates.push({
          commandId: update.commandId,
          sequence: String(update.updateSequenceNumber),
          outcome: update.updateType.case,
          echo:
            update.updateType.case === 'completed'
              ? update.updateType.value.context?.fields.echo?.dataType.value
              : undefined,
          validOwner,
          connectionId,
        });
        if (!validOwner) {
          send(
            socket,
            create(Api.ApiResponseSchema, {
              responseType: {
                case: 'deviceCommandUpdateAck',
                value: create(Api.DeviceCommandUpdateAckSchema, {
                  commandId: update.commandId,
                  updateSequenceNumber: update.updateSequenceNumber,
                  disposition: Api.DeviceCommandUpdateAck_Disposition.RETIRED,
                }),
              },
            }),
          );
          return;
        }
        if (dropNextCommandAck) {
          dropNextCommandAck = false;
          return;
        }
        if (update.updateSequenceNumber === 2n && dropNextTerminalCommandAck) {
          dropNextTerminalCommandAck = false;
          return;
        }
        send(
          socket,
          create(Api.ApiResponseSchema, {
            responseType: {
              case: 'deviceCommandUpdateAck',
              value: create(Api.DeviceCommandUpdateAckSchema, {
                commandId: update.commandId,
                updateSequenceNumber: update.updateSequenceNumber,
                disposition: Api.DeviceCommandUpdateAck_Disposition.APPLIED,
              }),
            },
          }),
        );
        return;
      }
      if (request.requestType.case !== 'logUpload') return;
      const upload = request.requestType.value;
      logUploadAttempts.push(upload.uploadUuid);
      if (!uploads.has(upload.uploadUuid)) {
        uploads.add(upload.uploadUuid);
        for (const bytes of upload.protoLogs) {
          const log = fromBinary(LogSchema, bytes);
          received.push({
            uploadUuid: upload.uploadUuid,
            sessionId: log.sessionId,
            message:
              log.message?.dataType.case === 'stringData'
                ? log.message.dataType.value
                : '',
            fields: log.fields.map((field) => field.key),
            stringFields: Object.fromEntries(
              log.fields
                .filter((field) => field.value?.dataType.case === 'stringData')
                .map((field) => [field.key, field.value.dataType.value]),
            ),
          });
        }
      }
      if (dropNextAck) {
        dropNextAck = false;
        return;
      }
      send(
        socket,
        create(Api.ApiResponseSchema, {
          responseType: {
            case: 'logUpload',
            value: create(Api.LogUploadResponseSchema, {
              uploadUuid: upload.uploadUuid,
            }),
          },
        }),
      );
    },
    (error) => socket.close(1008, String(error).slice(0, 120)),
  );
  socket.on('close', () => {
    activeSockets.delete(socket);
    handshakes.delete(socket);
  });
});

const port = Number(process.env.PORT ?? 4175);
server.listen(port, '127.0.0.1', () => {
  process.stdout.write(
    `Browser Capture demo: ${tlsCertPath ? 'https' : 'http'}://127.0.0.1:${server.address().port}\n`,
  );
});
