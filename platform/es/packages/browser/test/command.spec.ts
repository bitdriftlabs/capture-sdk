// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create } from '@bufbuild/protobuf';
import { DurationSchema } from '@bufbuild/protobuf/wkt';
import { CommandRegistry, compileCommandSelector } from '../src/command.js';
import {
  initialize,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowProto as W,
} from '../src/index.js';
import {
  BinaryDataSchema,
  DataSchema,
  LogType,
} from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import {
  WorkflowCommandSelectorSchema,
  WorkflowCommandSelector_RegisteredCommandSchema,
} from '../src/generated/bitdrift_public/protobuf/workflow/v1/workflow_command_pb.js';

function browserGlobals(): (name: string) => void {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const listeners = new Map<string, Set<() => void>>();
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
      addEventListener: (name: string, listener: () => void) => {
        const callbacks = listeners.get(name) ?? new Set<() => void>();
        callbacks.add(listener);
        listeners.set(name, callbacks);
      },
      removeEventListener: (name: string, listener: () => void) => {
        listeners.get(name)?.delete(listener);
      },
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
  return (name) => {
    for (const callback of listeners.get(name) ?? []) callback();
  };
}

function selector() {
  return create(WorkflowCommandSelectorSchema, {
    commandSelector: {
      case: 'registeredCommand',
      value: create(WorkflowCommandSelector_RegisteredCommandSchema, {
        registeredCommandId: 'lookup',
      }),
    },
    arguments: {
      query: create(DataSchema, {
        dataType: { case: 'stringData', value: 'item-42' },
      }),
      limit: create(DataSchema, {
        dataType: { case: 'intData', value: 7n },
      }),
      bytes: create(DataSchema, {
        dataType: {
          case: 'binaryData',
          value: create(BinaryDataSchema, { payload: new Uint8Array([1, 2]) }),
        },
      }),
    },
  });
}

function workflow() {
  const matcher = create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'messageMatch',
          value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
            stringValueMatch: create(V.StringValueMatchSchema, {
              operator: V.Operator.REGEX,
              stringValueMatchType: { case: 'matchValue', value: '.+' },
            }),
          }),
        },
      }),
    },
  });
  return create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: 'command-action',
        execution: create(W.Workflow_ExecutionSchema, {
          executionType: {
            case: 'executionParallel',
            value: create(W.Workflow_Execution_ExecutionParallelSchema),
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
                      case: 'actionRunCommand',
                      value: create(W.Workflow_Action_ActionRunCommandSchema, {
                        commandSelector: selector(),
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

function messageMatch(value: string) {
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

function commandMatcherWorkflow(
  successOnly = false,
  chainAfterCompletion = false,
) {
  const outcomeLogMatcher = successOnly
    ? create(L.LogMatcherSchema, {
        matcher: {
          case: 'baseMatcher',
          value: create(L.LogMatcher_BaseLogMatcherSchema, {
            matchType: {
              case: 'tagMatch',
              value: create(L.LogMatcher_BaseLogMatcher_TagMatchSchema, {
                tagKey: '_result',
                valueMatch: {
                  case: 'stringValueMatch',
                  value: create(V.StringValueMatchSchema, {
                    operator: V.Operator.EQUALS,
                    stringValueMatchType: {
                      case: 'matchValue',
                      value: 'success',
                    },
                  }),
                },
              }),
            },
          }),
        },
      })
    : undefined;
  return create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: 'command-matcher',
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
                targetStateId: 'command',
                rule: create(W.Workflow_RuleSchema, {
                  ruleType: {
                    case: 'ruleLogMatch',
                    value: create(W.Workflow_RuleLogMatchSchema, {
                      logMatcher: messageMatch('begin'),
                      count: 1,
                    }),
                  },
                }),
              }),
            ],
          }),
          create(W.Workflow_StateSchema, {
            id: 'command',
            transitions: [
              create(W.Workflow_TransitionSchema, {
                targetStateId: chainAfterCompletion
                  ? 'after-command'
                  : 'command',
                rule: create(W.Workflow_RuleSchema, {
                  ruleType: {
                    case: 'matchRunCommand',
                    value: create(W.Workflow_MatchRunCommandSchema, {
                      commandSelector: selector(),
                      minimumExecutionInterval: create(DurationSchema, {
                        seconds: 60n,
                      }),
                      outcomeLogMatcher,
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
                          id: 'after-command',
                        },
                      ),
                    },
                  }),
                ],
              }),
            ],
          }),
          ...(chainAfterCompletion
            ? [
                create(W.Workflow_StateSchema, {
                  id: 'after-command',
                  transitions: [
                    create(W.Workflow_TransitionSchema, {
                      targetStateId: 'done',
                      rule: create(W.Workflow_RuleSchema, {
                        ruleType: {
                          case: 'ruleLogMatch',
                          value: create(W.Workflow_RuleLogMatchSchema, {
                            logMatcher: messageMatch('follow-up'),
                            count: 1,
                          }),
                        },
                      }),
                      actions: [
                        create(W.Workflow_ActionSchema, {
                          actionType: {
                            case: 'actionEmitMetric',
                            value: create(
                              W.Workflow_Action_ActionEmitMetricSchema,
                              {
                                id: 'command-chain',
                                metricType: {
                                  case: 'counter',
                                  value: create(
                                    W.Workflow_Action_ActionEmitMetric_CounterSchema,
                                  ),
                                },
                                valueExtractorType: { case: 'fixed', value: 1 },
                              },
                            ),
                          },
                        }),
                      ],
                    }),
                  ],
                }),
                create(W.Workflow_StateSchema, { id: 'done' }),
              ]
            : []),
        ],
      }),
    ],
  });
}

describe('CMD-01 registered workflow commands', () => {
  it('preserves typed arguments and rejects concurrent work for one key', async () => {
    const registry = new CommandRegistry();
    const parsed = compileCommandSelector(selector());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const unregister = registry.register(
      'lookup',
      async ({ arguments: args }) => {
        expect(args).toEqual({
          query: 'item-42',
          limit: 7n,
          bytes: new Uint8Array([1, 2]),
        });
        await gate;
        return { message: 'done' };
      },
    );
    const first = registry.run(parsed, 'first');
    expect(await registry.run(parsed, 'second')).toMatchObject({
      succeeded: false,
      message: 'command busy',
    });
    release();
    expect(await first).toMatchObject({ succeeded: true, message: 'done' });
    unregister();
    expect(await registry.run(parsed, 'third')).toMatchObject({
      succeeded: false,
      message: 'command unknown',
    });
    registry.register('lookup', () => {
      throw new Error('handler failed');
    });
    expect(await registry.run(parsed, 'fourth')).toMatchObject({
      succeeded: false,
      message: 'Error: handler failed',
    });
    registry.close();
  });

  it('rejects missing or built-in selectors before workflow execution', () => {
    expect(() => compileCommandSelector(undefined)).toThrow(
      'registered JavaScript handler',
    );
    expect(() =>
      compileCommandSelector(create(WorkflowCommandSelectorSchema)),
    ).toThrow('registered JavaScript handler');
    const oversized = selector();
    oversized.arguments.query = create(DataSchema, {
      dataType: { case: 'stringData', value: 'x'.repeat(17_000) },
    });
    expect(() => compileCommandSelector(oversized)).toThrow(
      'argument byte limit',
    );
  });

  it('finishes an active invocation as canceled when the registry closes', async () => {
    const registry = new CommandRegistry();
    let signal: AbortSignal | undefined;
    registry.register('lookup', ({ signal: current }) => {
      signal = current;
      return new Promise(() => undefined);
    });
    const pending = registry.run(compileCommandSelector(selector()), 'active');
    await Promise.resolve();
    registry.close();
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual({
      succeeded: false,
      message: 'command canceled',
      cancellationReason: 'sdk_shutdown',
    });
  });

  it('bounds handler execution with the native default deadline semantics', async () => {
    const registry = new CommandRegistry(10);
    let signal: AbortSignal | undefined;
    registry.register('lookup', (invocation) => {
      signal = invocation.signal;
      return new Promise(() => undefined);
    });
    const outcome = await registry.run(
      compileCommandSelector(selector()),
      'id',
    );
    expect(signal?.aborted).toBe(true);
    expect(outcome).toEqual({
      succeeded: false,
      message: 'command timed out',
      cancellationReason: undefined,
    });
    registry.close();
  });

  it('runs a canonical action after commit and emits bounded native-shaped outcome logs', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `command-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    const calls: string[] = [];
    sdk.registerCommand('lookup', ({ arguments: args }) => {
      calls.push(String(args.query));
      return {
        message: 'found',
        fields: { item: '42', _span_id: 'spoofed' },
      };
    });
    await sdk.configureWorkflows(workflow());
    await sdk.log('info', 'go');
    for (let i = 0; i < 20; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (calls.length === 1) break;
    }
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(calls).toEqual(['item-42']);
    expect(logs.map((log) => log.message)).toEqual([
      'go',
      'Command started',
      'Command completed',
    ]);
    expect(logs.slice(1).map((log) => log.logType)).toEqual([
      LogType.SPAN,
      LogType.SPAN,
    ]);
    expect(logs[2].fields).toMatchObject({
      item: '42',
      _result: 'success',
      _command_message: 'found',
      _span_type: 'end',
    });
    expect(logs[2].fields._span_id).not.toBe('spoofed');
    expect(
      await (
        sdk as unknown as {
          store: {
            loadPendingWorkflowCommands(tabId: string): Promise<unknown[]>;
          };
        }
      ).store.loadPendingWorkflowCommands(sdk.tabId),
    ).toEqual([]);
    expect(sdk.unregisterCommand('lookup')).toBe(true);
    await sdk.log('info', 'again');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const failed = await sdk.capture();
    const failedLogs = await sdk.readCapture(failed);
    expect(failedLogs.slice(-3).map((log) => log.message)).toEqual([
      'again',
      'Command started',
      'Command completed',
    ]);
    expect(failedLogs.at(-1)?.fields).toMatchObject({
      _result: 'failure',
      _command_message: 'command unknown',
    });
    await sdk.shutdown();
  });

  it('parks a command matcher until its trusted outcome, then applies cooldown', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `command-matcher-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    let release: (() => void) | undefined;
    let calls = 0;
    sdk.registerCommand('lookup', () => {
      calls += 1;
      return new Promise((resolve) => {
        release = () => resolve({ message: 'found' });
      });
    });
    await sdk.configureWorkflows(commandMatcherWorkflow());
    await sdk.log('info', 'begin');
    await sdk.log('info', 'execute');
    for (let i = 0; i < 20 && !release; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 1));
    expect(calls).toBe(1);
    await sdk.log('info', 'Command completed', {
      _span_id: 'forged',
      _result: 'success',
    });
    expect(await sdk.claimCapture()).toBeUndefined();
    release!();
    let capture;
    for (let i = 0; i < 20 && !capture; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      capture = await sdk.claimCapture();
    }
    expect(capture).toBeDefined();
    expect((await sdk.readCapture(capture!)).at(-1)?.message).toBe(
      'Command completed',
    );
    await sdk.acknowledgeCapture(capture!.id);
    await sdk.log('info', 'again');
    expect(calls).toBe(1);
    expect(await sdk.claimCapture()).toBeUndefined();
    await sdk.shutdown();
  });

  it('advances from a trusted command outcome into a later log action exactly once', async () => {
    browserGlobals();
    const metrics: string[] = [];
    const sdk = await initialize({
      appId: `command-chain-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      onMetric: (name, value) => metrics.push(`${name}:${value}`),
    });
    let release: (() => void) | undefined;
    sdk.registerCommand(
      'lookup',
      () =>
        new Promise((resolve) => {
          release = () => resolve({ message: 'found' });
        }),
    );
    await sdk.configureWorkflows(commandMatcherWorkflow(true, true));
    await sdk.log('info', 'begin');
    await sdk.log('info', 'execute');
    for (let i = 0; i < 20 && !release; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 1));
    expect(release).toBeDefined();

    await sdk.log('info', 'follow-up');
    expect(metrics).toEqual([]);
    release!();
    let capture;
    for (let i = 0; i < 20 && !capture; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      capture = await sdk.claimCapture();
    }
    expect(capture).toBeDefined();
    expect((await sdk.readCapture(capture!)).at(-1)?.message).toBe(
      'Command completed',
    );
    await sdk.acknowledgeCapture(capture!.id);

    await sdk.log('info', 'follow-up');
    await sdk.log('info', 'follow-up');
    expect(metrics).toEqual(['command-chain:1']);
    await sdk.shutdown();
  });

  it('restores the post-command state without replaying its action after a proven reload', async () => {
    const fire = browserGlobals();
    const metrics: string[] = [];
    const options = {
      appId: `command-chain-recovery-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      onMetric: (name: string, value: number) =>
        metrics.push(`${name}:${value}`),
    };
    let sdk = await initialize(options);
    let calls = 0;
    sdk.registerCommand('lookup', () => {
      calls += 1;
      return { message: 'found' };
    });
    await sdk.configureWorkflows(commandMatcherWorkflow(true, true));
    await sdk.log('info', 'begin');
    await sdk.log('info', 'execute');
    let capture;
    for (let i = 0; i < 20 && !capture; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      capture = await sdk.claimCapture();
    }
    expect(capture).toBeDefined();
    await sdk.acknowledgeCapture(capture!.id);
    expect(calls).toBe(1);
    fire('pagehide');
    await sdk.shutdown();

    sdk = await initialize(options);
    await sdk.log('info', 'follow-up');
    await sdk.log('info', 'follow-up');
    expect(metrics).toEqual(['command-chain:1']);
    expect(calls).toBe(1);
    await sdk.shutdown();
  });

  it('abandons a pending traversal when its one authorized outcome fails the matcher', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `command-failure-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    let calls = 0;
    sdk.registerCommand('lookup', () => {
      calls += 1;
      throw new Error('not found');
    });
    await sdk.configureWorkflows(commandMatcherWorkflow(true));
    await sdk.log('info', 'begin');
    await sdk.log('info', 'execute');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(calls).toBe(1);
    expect(await sdk.claimCapture()).toBeUndefined();
    await sdk.log('info', 'execute');
    expect(calls).toBe(1);
    expect(await sdk.claimCapture()).toBeUndefined();
    const batch = await sdk.capture();
    expect((await sdk.readCapture(batch)).at(-2)?.fields._result).toBe(
      'failure',
    );
    await sdk.shutdown();
  });

  it('cancels a checkpointed pending command after a proven same-tab reload', async () => {
    const fire = browserGlobals();
    const options = {
      appId: `command-recovery-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    };
    let sdk = await initialize(options);
    let invoked = 0;
    sdk.registerCommand('lookup', () => {
      invoked += 1;
      return new Promise(() => undefined);
    });
    await sdk.configureWorkflows(commandMatcherWorkflow());
    await sdk.log('info', 'begin');
    await sdk.log('info', 'execute');
    for (let i = 0; i < 20 && !invoked; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 1));
    expect(invoked).toBe(1);
    const sessionId = sdk.sessionId;
    fire('pagehide');
    await sdk.shutdown();
    sdk = await initialize(options);
    expect(sdk.sessionId).toBe(sessionId);
    expect(await sdk.claimCapture()).toBeUndefined();
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(logs.map((log) => log.message)).toEqual([
      'begin',
      'execute',
      'Command started',
      'Command completed',
    ]);
    expect(logs.at(-1)?.fields).toMatchObject({
      _result: 'canceled',
      _command_cancellation_reason: 'sdk_restart',
    });
    await sdk.shutdown();
  });

  it('CMD-02/WF-10 cancels an action-only command after reload without reinvoking its handler', async () => {
    const fire = browserGlobals();
    const options = {
      appId: `command-action-recovery-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    };
    let sdk = await initialize(options);
    let invoked = 0;
    sdk.registerCommand('lookup', () => {
      invoked += 1;
      return new Promise(() => undefined);
    });
    await sdk.configureWorkflows(workflow());
    await sdk.log('info', 'go');
    for (let i = 0; i < 20 && !invoked; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 1));
    expect(invoked).toBe(1);
    const originalSession = sdk.sessionId;
    fire('pagehide');
    await sdk.shutdown();

    sdk = await initialize(options);
    expect(sdk.sessionId).toBe(originalSession);
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(logs.map((log) => log.message)).toEqual([
      'go',
      'Command started',
      'Command completed',
    ]);
    expect(logs.at(-1)?.fields).toMatchObject({
      _result: 'canceled',
      _command_cancellation_reason: 'sdk_restart',
      _span_id: logs[1].fields._span_id,
    });
    expect(logs.at(-1)?.sessionId).toBe(originalSession);
    expect(invoked).toBe(1);
    await sdk.shutdown();
  });

  it('cancels an active matcher command on session rotation and attributes its outcome to the original session', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `command-session-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    let signal: AbortSignal | undefined;
    sdk.registerCommand('lookup', (invocation) => {
      signal = invocation.signal;
      return new Promise(() => undefined);
    });
    await sdk.configureWorkflows(commandMatcherWorkflow());
    await sdk.log('info', 'begin');
    await sdk.log('info', 'execute');
    for (let i = 0; i < 20 && !signal; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 1));
    expect(signal).toBeDefined();
    const originalSession = sdk.sessionId;
    const nextSession = sdk.startNewSession();
    expect(nextSession).not.toBe(originalSession);
    expect(signal?.aborted).toBe(true);
    await sdk.log('info', 'new-session');
    let logs = await sdk.readCapture(await sdk.capture());
    for (let i = 0; i < 20 && logs.length < 5; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      logs = await sdk.readCapture(await sdk.capture());
    }
    const completed = logs.find((log) => log.message === 'Command completed');
    expect(completed?.sessionId).toBe(originalSession);
    expect(completed?.previousSessionId).toBeUndefined();
    expect(completed?.fields).toMatchObject({
      _result: 'canceled',
      _command_cancellation_reason: 'session_changed',
    });
    expect(logs.find((log) => log.message === 'new-session')?.sessionId).toBe(
      nextSession,
    );
    await sdk.shutdown();
  });
});
