// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { create } from '@bufbuild/protobuf';
import {
  compileWorkflows,
  decodeWorkflows,
  encodeWorkflows,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowEngine,
  WorkflowProto as W,
} from '../src/index.js';
import type { BrowserLog } from '../src/types.js';
import { StateScope } from '../src/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import { SaveFieldSchema } from '../src/generated/bitdrift_public/protobuf/workflow/v1/save_field_pb.js';
import { selectMetricEffects } from '../src/metric-value.js';

// WF-00/WF-02/WF-05/OUT-01: every case goes through the canonical wire schema.
// Run/branch expectations follow shared-core/bd-workflows/src/workflow_test.rs
// (basic_exclusive_workflow, branching_exclusive_workflow, parallel_execution_*)
// and engine_test.rs (parallel_runs_matching_same_log_do_not_dedupe_emit_metric_actions).
function message(value: string, operator = V.Operator.EQUALS): L.LogMatcher {
  return create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'messageMatch',
          value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
            stringValueMatch: create(V.StringValueMatchSchema, {
              operator,
              stringValueMatchType: { case: 'matchValue', value },
            }),
          }),
        },
      }),
    },
  });
}

function field(key: string, value?: string): L.LogMatcher {
  const tag = create(L.LogMatcher_BaseLogMatcher_TagMatchSchema, {
    tagKey: key,
    valueMatch:
      value === undefined
        ? { case: 'isSetMatch', value: create(V.IsSetMatchSchema) }
        : {
            case: 'stringValueMatch',
            value: create(V.StringValueMatchSchema, {
              operator: V.Operator.EQUALS,
              stringValueMatchType: { case: 'matchValue', value },
            }),
          },
  });
  return create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: { case: 'tagMatch', value: tag },
      }),
    },
  });
}

function all(...items: L.LogMatcher[]): L.LogMatcher {
  return create(L.LogMatcherSchema, {
    matcher: {
      case: 'andMatcher',
      value: create(L.LogMatcher_MatcherListSchema, { logMatchers: items }),
    },
  });
}

function any(...items: L.LogMatcher[]): L.LogMatcher {
  return create(L.LogMatcherSchema, {
    matcher: {
      case: 'orMatcher',
      value: create(L.LogMatcher_MatcherListSchema, { logMatchers: items }),
    },
  });
}

function not(item: L.LogMatcher): L.LogMatcher {
  return create(L.LogMatcherSchema, {
    matcher: { case: 'notMatcher', value: item },
  });
}

function capture(id = 'capture'): W.Workflow_Action {
  return create(W.Workflow_ActionSchema, {
    actionType: {
      case: 'actionFlushBuffers',
      value: create(W.Workflow_Action_ActionFlushBuffersSchema, { id }),
    },
  });
}

function streamingCapture(
  maxLogsCount: bigint,
  bufferIds: string[] = [],
  destinationStreamingBufferIds: string[] = [],
): W.Workflow_Action {
  return create(W.Workflow_ActionSchema, {
    actionType: {
      case: 'actionFlushBuffers',
      value: create(W.Workflow_Action_ActionFlushBuffersSchema, {
        id: 'streaming-capture',
        bufferIds,
        streaming: create(
          W.Workflow_Action_ActionFlushBuffers_StreamingSchema,
          {
            destinationStreamingBufferIds,
            terminationCriteria: [
              create(
                W.Workflow_Action_ActionFlushBuffers_Streaming_TerminationCriterionSchema,
                {
                  type: {
                    case: 'logsCount',
                    value: create(
                      W.Workflow_Action_ActionFlushBuffers_Streaming_TerminationCriterion_LogsCountSchema,
                      { maxLogsCount },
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
}

function startTracing(): W.Workflow_Action {
  return create(W.Workflow_ActionSchema, {
    actionType: {
      case: 'actionStartTracing',
      value: create(W.Workflow_Action_ActionStartTracingSchema),
    },
  });
}

function counter(id: string, value: number): W.Workflow_Action {
  return create(W.Workflow_ActionSchema, {
    actionType: {
      case: 'actionEmitMetric',
      value: create(W.Workflow_Action_ActionEmitMetricSchema, {
        id,
        metricType: {
          case: 'counter',
          value: create(W.Workflow_Action_ActionEmitMetric_CounterSchema),
        },
        valueExtractorType: { case: 'fixed', value },
      }),
    },
  });
}

function histogram(
  id: string,
  value: number,
  tags: Record<string, string> = {},
): W.Workflow_Action {
  return create(W.Workflow_ActionSchema, {
    actionType: {
      case: 'actionEmitMetric',
      value: create(W.Workflow_Action_ActionEmitMetricSchema, {
        id,
        metricType: {
          case: 'histogram',
          value: create(W.Workflow_Action_ActionEmitMetric_HistogramSchema),
        },
        valueExtractorType: { case: 'fixed', value },
        tags: Object.entries(tags).map(([name, tagValue]) =>
          create(W.Workflow_Action_TagSchema, {
            name,
            tagType: { case: 'fixedValue', value: tagValue },
          }),
        ),
      }),
    },
  });
}

function extractedCounter(
  id: string,
  fieldName: string,
  path?: Array<string | number>,
  tags: W.Workflow_Action_Tag[] = [],
): W.Workflow_Action {
  return create(W.Workflow_ActionSchema, {
    actionType: {
      case: 'actionEmitMetric',
      value: create(W.Workflow_Action_ActionEmitMetricSchema, {
        id,
        metricType: {
          case: 'counter',
          value: create(W.Workflow_Action_ActionEmitMetric_CounterSchema),
        },
        valueExtractorType: {
          case: 'fieldExtracted',
          value: create(W.Workflow_FieldExtractedSchema, {
            fieldName,
            extractionType: path
              ? {
                  case: 'jsonPath',
                  value: create(W.Workflow_FieldExtracted_JsonPathSchema, {
                    keyOrIndex: path.map((segment) =>
                      create(V.JsonPathValueMatch_KeyOrIndexSchema, {
                        keyOrIndex:
                          typeof segment === 'string'
                            ? { case: 'key', value: segment }
                            : { case: 'index', value: segment },
                      }),
                    ),
                  }),
                }
              : { case: undefined },
          }),
        },
        tags,
      }),
    },
  });
}

function transition(
  to: string,
  match: L.LogMatcher,
  actions: W.Workflow_Action[] = [],
  count = 1,
): W.Workflow_Transition {
  return create(W.Workflow_TransitionSchema, {
    targetStateId: to,
    rule: create(W.Workflow_RuleSchema, {
      ruleType: {
        case: 'ruleLogMatch',
        value: create(W.Workflow_RuleLogMatchSchema, {
          logMatcher: match,
          count,
        }),
      },
    }),
    actions,
  });
}

function onNewSession(
  to: string,
  actions: W.Workflow_Action[] = [],
  extensions: W.Workflow_TransitionExtension[] = [],
): W.Workflow_Transition {
  return create(W.Workflow_TransitionSchema, {
    targetStateId: to,
    rule: create(W.Workflow_RuleSchema, {
      ruleType: { case: 'onNewSession', value: true },
    }),
    actions,
    extensions,
  });
}

function state(
  id: string,
  ...transitions: W.Workflow_Transition[]
): W.Workflow_State {
  return create(W.Workflow_StateSchema, { id, transitions });
}

function timedState(
  id: string,
  to: string,
  timeoutMs: bigint,
  timeoutActions: W.Workflow_Action[],
  ...transitions: W.Workflow_Transition[]
): W.Workflow_State {
  return create(W.Workflow_StateSchema, {
    id,
    transitions,
    timeout: create(W.Workflow_TransitionTimeoutSchema, {
      targetStateId: to,
      timeoutMs,
      actions: timeoutActions,
    }),
  });
}

function workflow(
  id: string,
  states: W.Workflow_State[],
  mode: 'exclusive' | 'parallel' = 'exclusive',
  maxActiveRuns?: number,
  limits?: { count?: number; durationMs?: bigint },
): W.Workflow {
  return create(W.WorkflowSchema, {
    id,
    states,
    limitMatchedLogsCount:
      limits?.count === undefined
        ? undefined
        : create(W.Workflow_LimitMatchedLogsCountSchema, {
            count: limits.count,
          }),
    limitDuration:
      limits?.durationMs === undefined
        ? undefined
        : create(W.Workflow_LimitDurationSchema, {
            durationMs: limits.durationMs,
          }),
    execution: create(W.Workflow_ExecutionSchema, {
      executionType:
        mode === 'exclusive'
          ? {
              case: 'executionExclusive',
              value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
            }
          : {
              case: 'executionParallel',
              value: create(W.Workflow_Execution_ExecutionParallelSchema, {
                maxActiveRuns,
              }),
            },
    }),
  });
}

function configure(engine: WorkflowEngine, ...workflows: W.Workflow[]): void {
  const configuration = create(W.WorkflowsConfigurationSchema, { workflows });
  engine.configure(
    compileWorkflows(decodeWorkflows(encodeWorkflows(configuration))),
  );
}

let eventNumber = 0;
function event(
  text: string,
  fields: BrowserLog['fields'] = {},
  sessionId = 'session',
): BrowserLog {
  eventNumber += 1;
  return {
    id: `event-${eventNumber}`,
    timestampMs: eventNumber * 100,
    sessionId,
    tabId: 'tab',
    level: 'info',
    message: text,
    fields,
    bytes: 100,
  };
}

function actions(
  engine: WorkflowEngine,
  log: BrowserLog,
  processingNowMs = log.timestampMs,
): string[] {
  return engine
    .process(log, processingNowMs)
    .map(({ workflowId, action }) =>
      action.type === 'metric'
        ? `${workflowId}:metric:${action.name}:${action.value}`
        : `${workflowId}:${action.type}`,
    );
}

beforeEach(() => {
  eventNumber = 0;
});

describe('BUF-04 post-trigger streaming', () => {
  it('rejects the native-invalid zero limit without replacing an active workflow', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('active', [
        state('start', transition('end', message('trigger'), [capture()])),
        state('end'),
      ]),
    );
    const invalid = workflow('replacement', [
      state(
        'start',
        transition('end', message('trigger'), [streamingCapture(0n)]),
      ),
      state('end'),
    ]);
    expect(() => configure(engine, invalid)).toThrow(
      'invalid streaming log count',
    );
    expect(actions(engine, event('trigger'))).toEqual(['active:capture']);
  });

  it('streams the configured number of later logs and restores the remaining count', () => {
    const definition = workflow('stream', [
      state(
        'start',
        transition('end', message('trigger'), [streamingCapture(2n)]),
      ),
      state('end'),
    ]);
    const first = new WorkflowEngine();
    configure(first, definition);
    expect(actions(first, event('trigger'))).toEqual(['stream:capture']);
    expect(actions(first, event('later-one'))).toEqual(['stream:stream']);
    const checkpoint = first.snapshot();
    const resumed = new WorkflowEngine();
    configure(resumed, definition);
    expect(resumed.restore(checkpoint, 'session')).toBe(true);
    expect(actions(resumed, event('later-two'))).toEqual(['stream:stream']);
    expect(actions(resumed, event('later-three'))).toEqual([]);
    const rotated = new WorkflowEngine();
    configure(rotated, definition);
    expect(rotated.restore(checkpoint, 'session')).toBe(true);
    expect(actions(rotated, event('other-session', {}, 'new-session'))).toEqual(
      [],
    );
  });

  it('counts only source-trigger matches and keeps destination routing through recovery', () => {
    const definition = workflow('routed-stream', [
      state(
        'start',
        transition('end', message('trigger'), [
          streamingCapture(2n, ['trigger-buffer'], ['continuous-buffer']),
        ]),
      ),
      state('end'),
    ]);
    const first = new WorkflowEngine();
    configure(first, definition);
    actions(first, { ...event('trigger'), bufferIds: ['trigger-buffer'] });
    expect(
      first.process({ ...event('unmatched'), bufferIds: ['other-buffer'] }),
    ).toEqual([]);
    const checkpoint = first.snapshot();
    const resumed = new WorkflowEngine();
    configure(resumed, definition);
    expect(resumed.restore(checkpoint, 'session')).toBe(true);
    const stream = resumed.process({
      ...event('matching'),
      bufferIds: ['trigger-buffer'],
    });
    expect(stream.map((effect) => effect.action)).toEqual([
      {
        type: 'stream',
        sourceBufferIds: ['trigger-buffer'],
        destinationBufferIds: ['continuous-buffer'],
      },
    ]);
    expect(
      resumed.process({
        ...event('still unmatched'),
        bufferIds: ['other-buffer'],
      }),
    ).toEqual([]);
    expect(
      resumed
        .process({ ...event('second match'), bufferIds: ['trigger-buffer'] })
        .map((effect) => effect.action.type),
    ).toEqual(['stream']);
    expect(
      resumed.process({
        ...event('third match'),
        bufferIds: ['trigger-buffer'],
      }),
    ).toEqual([]);
  });
});

describe('OUT-03 workflow trace leases', () => {
  it('stacks tracing across workflows and ends it with their runs', () => {
    const first = workflow('first', [
      state(
        'start',
        transition('active', message('start-1'), [startTracing()]),
      ),
      state('active', transition('end', message('stop-1'))),
      state('end'),
    ]);
    const second = workflow('second', [
      state(
        'start',
        transition('active', message('start-2'), [startTracing()]),
      ),
      state('active', transition('end', message('stop-2'))),
      state('end'),
    ]);
    const engine = new WorkflowEngine();
    configure(engine, first, second);
    expect(engine.isTracingActive()).toBe(false);
    expect(actions(engine, event('start-1'))).toEqual(['first:startTracing']);
    expect(engine.isTracingActive()).toBe(true);
    actions(engine, event('start-2'));
    actions(engine, event('stop-1'));
    expect(engine.isTracingActive()).toBe(true);
    actions(engine, event('stop-2'));
    expect(engine.isTracingActive()).toBe(false);
  });

  it('recovers a trace lease, clears it on session rotation and config replacement', () => {
    const definition = workflow('trace', [
      state('start', transition('active', message('start'), [startTracing()])),
      state('active', transition('end', message('stop'))),
      state('end'),
    ]);
    const first = new WorkflowEngine();
    configure(first, definition);
    actions(first, event('start'));
    const checkpoint = first.snapshot();
    const resumed = new WorkflowEngine();
    configure(resumed, definition);
    expect(resumed.restore(checkpoint, 'session')).toBe(true);
    expect(resumed.isTracingActive()).toBe(true);
    actions(resumed, event('other session', {}, 'new-session'));
    expect(resumed.isTracingActive()).toBe(false);
    expect(first.isTracingActive()).toBe(true);
    first.configure([]);
    expect(first.isTracingActive()).toBe(false);
  });

  it('carries tracing through a terminating streaming capture', () => {
    const definition = workflow('trace-stream', [
      state(
        'start',
        transition('end', message('trigger'), [
          startTracing(),
          streamingCapture(1n),
        ]),
      ),
      state('end'),
    ]);
    const first = new WorkflowEngine();
    configure(first, definition);
    expect(actions(first, event('trigger'))).toEqual([
      'trace-stream:startTracing',
      'trace-stream:capture',
    ]);
    expect(first.isTracingActive()).toBe(true);
    const resumed = new WorkflowEngine();
    configure(resumed, definition);
    expect(resumed.restore(first.snapshot(), 'session')).toBe(true);
    expect(actions(resumed, event('streamed'))).toEqual([
      'trace-stream:stream',
    ]);
    expect(resumed.isTracingActive()).toBe(true);
    expect(actions(resumed, event('after stream'))).toEqual([]);
    expect(resumed.isTracingActive()).toBe(false);
  });

  it('does not hold tracing when a run ends without streaming', () => {
    const definition = workflow('terminal', [
      state('start', transition('end', message('finish'), [startTracing()])),
      state('end'),
    ]);
    const engine = new WorkflowEngine();
    configure(engine, definition);
    actions(engine, event('finish'));
    expect(engine.isTracingActive()).toBe(false);
  });
});

describe('WF-04 session-start transitions', () => {
  it('processes session start before the first ordinary log and only once per session', () => {
    const definition = workflow('session', [
      state('start', onNewSession('ready', [counter('session-start', 1)])),
      state(
        'ready',
        transition('end', message('first'), [counter('first-log', 2)]),
      ),
      state('end'),
    ]);
    const engine = new WorkflowEngine();
    configure(engine, definition);
    expect(actions(engine, event('first'))).toEqual([
      'session:metric:session-start:1',
      'session:metric:first-log:2',
    ]);
    expect(actions(engine, event('first'))).toEqual([]);
    expect(actions(engine, event('first', {}, 'next-session'))).toEqual([
      'session:metric:session-start:1',
      'session:metric:first-log:2',
    ]);
  });

  it('saves the first log payload before later matching and recovers it', () => {
    const save = create(W.Workflow_TransitionExtensionSchema, {
      extensionType: {
        case: 'saveField',
        value: create(SaveFieldSchema, {
          id: 'session-entry',
          saveFieldType: { case: 'message', value: true },
        }),
      },
    });
    const definition = workflow('session-save', [
      state('start', onNewSession('ready', [], [save])),
      state('ready', transition('end', message('later'), [capture()])),
      state('end'),
    ]);
    const first = new WorkflowEngine();
    configure(first, definition);
    expect(actions(first, event('entry'))).toEqual([]);
    expect(
      first
        .snapshot()
        .runs[0][1].some(
          (run) => run.savedFields?.[0]?.['session-entry'] === 'entry',
        ),
    ).toBe(true);
    const resumed = new WorkflowEngine();
    configure(resumed, definition);
    expect(resumed.restore(first.snapshot(), 'session')).toBe(true);
    expect(actions(resumed, event('later'))).toEqual(['session-save:capture']);
  });

  it('rejects false session rules', () => {
    const definition = workflow('invalid-session', [
      state('start', onNewSession('end')),
      state('end'),
    ]);
    const rule = definition.states[0].transitions[0].rule?.ruleType;
    if (rule?.case !== 'onNewSession') throw new Error('invalid fixture');
    rule.value = false;
    expect(() => configure(new WorkflowEngine(), definition)).toThrow(
      'false on-new-session rule',
    );
  });
});

describe('WF-02 log matching and action selection', () => {
  it('ignores unrelated logs, then captures only on a matching message', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('one', [
        state('start', transition('end', message('hit'), [capture()])),
        state('end'),
      ]),
    );
    expect(actions(engine, event('miss'))).toEqual([]);
    expect(actions(engine, event('hit'))).toEqual(['one:capture']);
    expect(actions(engine, event('miss'))).toEqual([]);
  });

  it('requires the right log order across two states', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('sequence', [
        state('start', transition('armed', message('start'))),
        state('armed', transition('end', message('finish'), [capture()])),
        state('end'),
      ]),
    );
    expect(actions(engine, event('finish'))).toEqual([]);
    expect(actions(engine, event('start'))).toEqual([]);
    expect(actions(engine, event('noise'))).toEqual([]);
    expect(actions(engine, event('finish'))).toEqual(['sequence:capture']);
  });

  it('combines message and fields with AND, OR, NOT, and is-set', () => {
    const engine = new WorkflowEngine();
    const match = all(
      any(message('checkout'), field('event', 'checkout')),
      field('cartId'),
      not(field('skip', 'true')),
    );
    configure(
      engine,
      workflow('compound', [
        state('start', transition('end', match, [capture()])),
        state('end'),
      ]),
    );
    expect(actions(engine, event('other', { cartId: '1' }))).toEqual([]);
    expect(actions(engine, event('checkout', { cartId: null }))).toEqual([]);
    expect(
      actions(engine, event('checkout', { cartId: '1', skip: 'true' })),
    ).toEqual([]);
    expect(
      actions(engine, event('other', { event: 'checkout', cartId: '1' })),
    ).toEqual(['compound:capture']);
  });

  it('does not match a string predicate against a different field type', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('typed', [
        state('start', transition('end', field('value', '1'), [capture()])),
        state('end'),
      ]),
    );
    expect(actions(engine, event('x', { value: 1 }))).toEqual([]);
    expect(actions(engine, event('x', { value: '1' }))).toEqual([
      'typed:capture',
    ]);
  });

  it('applies ordered string comparison to message values', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('ordered', [
        state(
          'start',
          transition('end', message('m', V.Operator.GREATER_THAN), [capture()]),
        ),
        state('end'),
      ]),
    );
    expect(actions(engine, event('a'))).toEqual([]);
    expect(actions(engine, event('z'))).toEqual(['ordered:capture']);
  });
});

describe('WF-06 state timeouts', () => {
  const definition = workflow('timed', [
    state('start', transition('waiting', message('start'))),
    timedState(
      'waiting',
      'end',
      1000n,
      [counter('expired', 1)],
      transition('end', message('finish'), [counter('finished', 1)]),
    ),
    state('end'),
  ]);

  it('takes the timeout at its inclusive deadline after an unrelated log', () => {
    const engine = new WorkflowEngine();
    configure(engine, definition);
    expect(actions(engine, { ...event('start'), timestampMs: 100 })).toEqual(
      [],
    );
    expect(actions(engine, { ...event('noise'), timestampMs: 1099 })).toEqual(
      [],
    );
    expect(actions(engine, { ...event('noise'), timestampMs: 1100 })).toEqual([
      'timed:metric:expired:1',
    ]);
    expect(actions(engine, { ...event('finish'), timestampMs: 1101 })).toEqual(
      [],
    );
  });

  it('lets a normal transition win on the deadline', () => {
    const engine = new WorkflowEngine();
    configure(engine, definition);
    actions(engine, { ...event('start'), timestampMs: 100 });
    expect(actions(engine, { ...event('finish'), timestampMs: 1100 })).toEqual([
      'timed:metric:finished:1',
    ]);
  });

  it('restores deadlines without restarting their clock', () => {
    const first = new WorkflowEngine();
    configure(first, definition);
    actions(first, { ...event('start'), timestampMs: 100 });
    const resumed = new WorkflowEngine();
    configure(resumed, definition);
    expect(resumed.restore(first.snapshot(), 'session')).toBe(true);
    expect(actions(resumed, { ...event('noise'), timestampMs: 1100 })).toEqual([
      'timed:metric:expired:1',
    ]);
  });

  it('uses processing time for deadlines while retaining event timestamps', () => {
    const first = new WorkflowEngine();
    configure(first, definition);
    expect(
      actions(first, { ...event('start'), timestampMs: 100 }, 10_000),
    ).toEqual([]);
    expect(first.snapshot().runs[0][1][0].deadlines).toEqual([11_000]);
    const recovered = new WorkflowEngine();
    configure(recovered, definition);
    expect(recovered.restore(first.snapshot(), 'session')).toBe(true);
    expect(
      actions(recovered, { ...event('noise'), timestampMs: 50_000 }, 10_999),
    ).toEqual([]);
    expect(
      actions(recovered, { ...event('noise'), timestampMs: 200 }, 11_000),
    ).toEqual(['timed:metric:expired:1']);
  });

  it('keeps a timeout-only destination active after a normal transition', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('timeout-only', [
        state('start', transition('waiting', message('start'))),
        timedState('waiting', 'end', 1000n, [capture()]),
        state('end'),
      ]),
    );
    actions(engine, { ...event('start'), timestampMs: 100 });
    expect(actions(engine, { ...event('noise'), timestampMs: 1100 })).toEqual([
      'timeout-only:capture',
    ]);
  });

  it('rejects a malformed recovered deadline', () => {
    const first = new WorkflowEngine();
    configure(first, definition);
    actions(first, { ...event('start'), timestampMs: 100 });
    const checkpoint = first.snapshot();
    checkpoint.runs[0][1][0].deadlines[0] = Number.NaN;
    const resumed = new WorkflowEngine();
    configure(resumed, definition);
    expect(resumed.restore(checkpoint, 'session')).toBe(false);
  });

  it('arms an initial timeout and re-arms a dormant exclusive run', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('initial', [
        timedState('start', 'end', 1000n, [capture()]),
        state('end'),
      ]),
    );
    actions(engine, { ...event('noise'), timestampMs: 100 });
    actions(engine, { ...event('noise'), timestampMs: 200 });
    expect(actions(engine, { ...event('noise'), timestampMs: 1100 })).toEqual([
      'initial:capture',
    ]);
    expect(actions(engine, { ...event('noise'), timestampMs: 2100 })).toEqual([
      'initial:capture',
    ]);
  });

  it('accepts an immediate timeout and rejects invalid targets', () => {
    const engine = new WorkflowEngine();
    const states = (duration: bigint, to = 'end') => [
      timedState('start', to, duration, [capture()]),
      state('end'),
    ];
    configure(engine, workflow('immediate', states(0n)));
    expect(actions(engine, { ...event('noise'), timestampMs: 100 })).toEqual([
      'immediate:capture',
    ]);
    configure(
      engine,
      workflow('next-log', [
        state('start', transition('waiting', message('enter'))),
        timedState('waiting', 'end', 0n, [capture()]),
        state('end'),
      ]),
    );
    expect(actions(engine, { ...event('enter'), timestampMs: 200 })).toEqual(
      [],
    );
    expect(actions(engine, { ...event('next'), timestampMs: 201 })).toEqual([
      'next-log:capture',
    ]);
    expect(() =>
      configure(
        engine,
        workflow('invalid', states(BigInt(Number.MAX_SAFE_INTEGER) + 1n)),
      ),
    ).toThrow('invalid state timeout');
    expect(() =>
      configure(engine, workflow('invalid', states(1000n, 'missing'))),
    ).toThrow('invalid workflow graph');
  });
});

describe('WF-05A counted log transitions', () => {
  const counted = workflow('counted', [
    state('start', transition('end', message('hit'), [capture()], 2)),
    state('end'),
  ]);

  it('advances on the required match and then starts a fresh run', () => {
    const engine = new WorkflowEngine();
    configure(engine, counted);
    expect(actions(engine, event('hit'))).toEqual([]);
    expect(actions(engine, event('miss'))).toEqual([]);
    expect(actions(engine, event('hit'))).toEqual(['counted:capture']);
    expect(actions(engine, event('hit'))).toEqual([]);
    expect(actions(engine, event('hit'))).toEqual(['counted:capture']);
  });

  it('recovers per-transition match counts', () => {
    const first = new WorkflowEngine();
    configure(first, counted);
    actions(first, event('hit'));
    const resumed = new WorkflowEngine();
    configure(resumed, counted);
    expect(resumed.restore(first.snapshot(), 'session')).toBe(true);
    expect(actions(resumed, event('hit'))).toEqual(['counted:capture']);
  });

  it('keeps separate counters for competing transitions', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('competing', [
        state(
          'start',
          transition('end', message('hit'), [capture()], 2),
          transition('end', message('other'), [counter('other', 1)], 2),
        ),
        state('end'),
      ]),
    );
    expect(actions(engine, event('hit'))).toEqual([]);
    expect(actions(engine, event('other'))).toEqual([]);
    expect(actions(engine, event('other'))).toEqual([
      'competing:metric:other:1',
    ]);
  });

  it('counts a partial match against the run limit', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('limited-count', counted.states, 'exclusive', undefined, {
        count: 1,
      }),
    );
    expect(actions(engine, event('hit'))).toEqual([]);
    expect(actions(engine, event('hit'))).toEqual([]);
    expect(actions(engine, event('hit'))).toEqual([]);
  });

  it('lets a timeout win when a count threshold is still unmet', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('timed-count', [
        state('start', transition('waiting', message('start'))),
        timedState(
          'waiting',
          'end',
          1000n,
          [counter('timeout', 1)],
          transition('end', message('hit'), [capture()], 2),
        ),
        state('end'),
      ]),
    );
    actions(engine, { ...event('start'), timestampMs: 100 });
    expect(actions(engine, { ...event('hit'), timestampMs: 1100 })).toEqual([
      'timed-count:metric:timeout:1',
    ]);
  });

  it('rejects a zero count in the canonical protobuf', () => {
    const engine = new WorkflowEngine();
    configure(engine, counted);
    const invalid = workflow('zero', [
      state('start', transition('end', message('hit'), [capture()], 0)),
      state('end'),
    ]);
    expect(() => configure(engine, invalid)).toThrow('zero transition count');
  });
});

describe('WF-05 workflow runs and branches', () => {
  it('evaluates both matching branches and emits both continuation actions', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('branch', [
        state(
          'start',
          transition('left', message('fork')),
          transition('right', message('fork')),
        ),
        state('left', transition('end', message('join'), [counter('left', 2)])),
        state(
          'right',
          transition('end', message('join'), [counter('right', 3)]),
        ),
        state('end'),
      ]),
    );
    expect(actions(engine, event('fork'))).toEqual([]);
    expect(actions(engine, event('join'))).toEqual([
      'branch:metric:left:2',
      'branch:metric:right:3',
    ]);
  });

  it('supports a loop and emits an action for each matching pass', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('loop', [
        state('start', transition('repeat', message('start'))),
        state(
          'repeat',
          transition('repeat', message('tick'), [counter('ticks', 1)]),
        ),
      ]),
    );
    actions(engine, event('start'));
    expect(actions(engine, event('tick'))).toEqual(['loop:metric:ticks:1']);
    expect(actions(engine, event('tick'))).toEqual(['loop:metric:ticks:1']);
  });

  it('lets a new initial match reset an exclusive active run', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('reset', [
        state('start', transition('middle', message('start'))),
        state('middle', transition('ready', message('advance'))),
        state('ready', transition('end', message('finish'), [capture()])),
        state('end'),
      ]),
    );
    actions(engine, event('start'));
    actions(engine, event('advance'));
    actions(engine, event('start'));
    expect(actions(engine, event('finish'))).toEqual([]);
    actions(engine, event('advance'));
    expect(actions(engine, event('finish'))).toEqual(['reset:capture']);
  });

  it('does not also fire an initial transition when the exclusive active run advances', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('exclusive', [
        state('start', transition('waiting', message('go'), [capture()])),
        state(
          'waiting',
          transition('end', message('go'), [counter('finished', 1)]),
        ),
        state('end'),
      ]),
    );
    expect(actions(engine, event('go'))).toEqual(['exclusive:capture']);
    expect(actions(engine, event('go'))).toEqual([
      'exclusive:metric:finished:1',
    ]);
  });

  it('emits one action for each parallel run matching the same log', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow(
        'parallel',
        [
          state('start', transition('waiting', message('start'))),
          state(
            'waiting',
            transition('end', message('hit'), [counter('hits', 1)]),
          ),
          state('end'),
        ],
        'parallel',
        3,
      ),
    );
    actions(engine, event('start'));
    actions(engine, event('start'));
    expect(actions(engine, event('hit'))).toEqual([
      'parallel:metric:hits:1',
      'parallel:metric:hits:1',
    ]);
  });

  it('uses the first matching workflow run count for an identical metric action', () => {
    const engine = new WorkflowEngine();
    const metricWorkflow = (id: string, limit: number) =>
      workflow(
        id,
        [
          state('start', transition('waiting', message('start'))),
          state(
            'waiting',
            transition('end', message('hit'), [counter('hits', 1)]),
          ),
          state('end'),
        ],
        'parallel',
        limit,
      );
    configure(engine, metricWorkflow('first', 2), metricWorkflow('second', 3));
    for (let index = 0; index < 3; index += 1) actions(engine, event('start'));
    const all = engine.process(event('hit'));
    expect(
      all.filter((effect) => effect.action.type === 'metric'),
    ).toHaveLength(5);
    expect(
      selectMetricEffects(all, (id) => engine.executionOf(id)).map(
        (effect) => effect.workflowId,
      ),
    ).toEqual(['first', 'first']);
  });

  it('evicts the oldest parallel run when the configured cap is reached', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow(
        'capped',
        [
          state('start', transition('waiting', message('start'))),
          state('waiting', transition('end', message('hit'), [capture()])),
          state('end'),
        ],
        'parallel',
        2,
      ),
    );
    actions(engine, event('start'));
    actions(engine, event('start'));
    actions(engine, event('noise'));
    expect(actions(engine, event('hit'))).toEqual(['capped:capture']);
  });

  it('clears partial runs when the session changes', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('session', [
        state('start', transition('waiting', message('start'))),
        state('waiting', transition('end', message('finish'), [capture()])),
        state('end'),
      ]),
    );
    actions(engine, event('start', {}, 'first'));
    expect(actions(engine, event('finish', {}, 'second'))).toEqual([]);
    actions(engine, event('start', {}, 'second'));
    expect(actions(engine, event('finish', {}, 'second'))).toEqual([
      'session:capture',
    ]);
  });
});

describe('WF-09/OUT-01 configuration and action results', () => {
  it('binds an extracted metric to the log that advanced its transition', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('extracted', [
        state(
          'start',
          transition('end', message('go'), [
            extractedCounter('amount', 'count'),
          ]),
        ),
        state('end'),
      ]),
    );
    expect(actions(engine, event('noise', { count: '100' }))).toEqual([]);
    const effects = engine.process(event('go', { count: '2.9' }));
    expect(effects).toMatchObject([
      {
        workflowId: 'extracted',
        action: { type: 'metric', name: 'amount', valueField: 'count' },
        trigger: { fields: { count: '2.9' } },
      },
    ]);
  });
  it('parses a JSON-path metric extractor from the canonical protobuf', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('json-metric', [
        state(
          'start',
          transition('end', message('go'), [
            extractedCounter('amount', 'payload', ['metrics', 0, 'amount']),
          ]),
        ),
        state('end'),
      ]),
    );
    const effects = engine.process(
      event('go', { payload: { metrics: [{ amount: 2.5 }] } }),
    );
    expect(effects).toMatchObject([
      {
        action: {
          type: 'metric',
          name: 'amount',
          valueField: 'payload',
          valuePath: ['metrics', 0, 'amount'],
        },
      },
    ]);
  });
  it('compiles fixed and dynamic metric tag sources from protobuf', () => {
    const tags = [
      create(W.Workflow_Action_TagSchema, {
        name: 'fixed',
        tagType: { case: 'fixedValue', value: 'web' },
      }),
      create(W.Workflow_Action_TagSchema, {
        name: 'page',
        tagType: {
          case: 'fieldExtracted',
          value: create(W.Workflow_FieldExtractedSchema, { fieldName: 'page' }),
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
    ];
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('tagged', [
        state(
          'start',
          transition('end', message('go'), [
            extractedCounter('amount', 'count', undefined, tags),
          ]),
        ),
        state('end'),
      ]),
    );
    expect(
      engine.process(event('go', { count: '3', page: 'checkout' })),
    ).toMatchObject([
      {
        action: {
          tags: { fixed: 'web' },
          dynamicTags: [
            { name: 'page', source: 'field', fieldName: 'page' },
            { name: 'body', source: 'message' },
            {
              name: 'variant',
              source: 'state',
              scope: StateScope.FEATURE_FLAG,
              key: 'checkout',
            },
          ],
        },
      },
    ]);
  });
  it('emits a fixed histogram sample only for the matching log', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('sample', [
        state(
          'start',
          transition('end', message('go'), [
            histogram('latency', 42, { page: 'checkout' }),
          ]),
        ),
        state('end'),
      ]),
    );
    expect(actions(engine, event('noise'))).toEqual([]);
    const effects = engine.process(event('go'));
    expect(effects).toMatchObject([
      {
        workflowId: 'sample',
        action: {
          type: 'metric',
          kind: 'histogram',
          name: 'latency',
          value: 42,
          tags: { page: 'checkout' },
        },
      },
    ]);
    expect(actions(engine, event('noise'))).toEqual([]);
  });
  it('emits capture and fixed counter actions in transition order', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('actions', [
        state(
          'start',
          transition('end', message('go'), [capture(), counter('metric', 7)]),
        ),
        state('end'),
      ]),
    );
    expect(actions(engine, event('go'))).toEqual([
      'actions:capture',
      'actions:metric:metric:7',
    ]);
  });

  it('evaluates independent workflows against the same incoming log', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('first', [
        state('start', transition('end', message('go'), [capture()])),
        state('end'),
      ]),
      workflow('second', [
        state('start', transition('end', message('go'), [counter('m', 2)])),
        state('end'),
      ]),
    );
    expect(actions(engine, event('go'))).toEqual([
      'first:capture',
      'second:metric:m:2',
    ]);
  });

  it('removes old workflow actions after replacement', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('old', [
        state('start', transition('end', message('go'), [capture()])),
        state('end'),
      ]),
    );
    configure(
      engine,
      workflow('new', [
        state('start', transition('end', message('go'), [counter('new', 1)])),
        state('end'),
      ]),
    );
    expect(actions(engine, event('go'))).toEqual(['new:metric:new:1']);
  });

  it('resets progress when a workflow with the same ID changes shape', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow('changed', [
        state('start', transition('waiting', message('start'))),
        state('waiting', transition('end', message('finish'), [capture()])),
        state('end'),
      ]),
    );
    actions(engine, event('start'));
    configure(
      engine,
      workflow('changed', [
        state('start', transition('waiting', message('begin'))),
        state('waiting', transition('end', message('finish'), [capture()])),
        state('end'),
      ]),
    );
    expect(actions(engine, event('finish'))).toEqual([]);
    actions(engine, event('begin'));
    expect(actions(engine, event('finish'))).toEqual(['changed:capture']);
  });

  it('retains a partial run when the identical configuration is re-delivered', () => {
    const engine = new WorkflowEngine();
    const current = workflow('stable', [
      state('start', transition('waiting', message('start'))),
      state('waiting', transition('end', message('finish'), [capture()])),
      state('end'),
    ]);
    configure(engine, current);
    actions(engine, event('start'));
    configure(engine, current);
    expect(actions(engine, event('finish'))).toEqual(['stable:capture']);
  });

  it('retains a counted run and checkpoint when workflow delivery order changes', () => {
    const counted = workflow('counted', [
      state('start', transition('end', message('hit'), [capture()], 2)),
      state('end'),
    ]);
    const other = workflow('other', [
      state(
        'start',
        transition('end', message('other'), [counter('other', 1)]),
      ),
      state('end'),
    ]);
    const original = new WorkflowEngine();
    configure(original, counted, other);
    expect(actions(original, event('hit'))).toEqual([]);
    configure(original, other, counted);
    const checkpoint = original.snapshot();
    const resumed = new WorkflowEngine();
    configure(resumed, counted, other);
    expect(resumed.restore(checkpoint, 'session')).toBe(true);
    expect(actions(resumed, event('hit'))).toEqual(['counted:capture']);
  });

  it('resets only a changed workflow while preserving another run through recovery', () => {
    const version = (startMessage: string) =>
      workflow('changed', [
        state('start', transition('waiting', message(startMessage))),
        state(
          'waiting',
          transition('end', message('finish-changed'), [counter('changed', 1)]),
        ),
        state('end'),
      ]);
    const stable = workflow('stable', [
      state('start', transition('waiting', message('start-stable'))),
      state(
        'waiting',
        transition('end', message('finish-stable'), [counter('stable', 1)]),
      ),
      state('end'),
    ]);
    const engine = new WorkflowEngine();
    configure(engine, version('start-changed'), stable);
    expect(actions(engine, event('start-changed'))).toEqual([]);
    expect(actions(engine, event('start-stable'))).toEqual([]);

    configure(engine, stable, version('new-start-changed'));
    const checkpoint = engine.snapshot();
    const recovered = new WorkflowEngine();
    configure(recovered, version('new-start-changed'), stable);
    expect(recovered.restore(checkpoint, 'session')).toBe(true);
    for (const candidate of [engine, recovered]) {
      expect(actions(candidate, event('finish-changed'))).toEqual([]);
      expect(actions(candidate, event('finish-stable'))).toEqual([
        'stable:metric:stable:1',
      ]);
      expect(actions(candidate, event('new-start-changed'))).toEqual([]);
      expect(actions(candidate, event('finish-changed'))).toEqual([
        'changed:metric:changed:1',
      ]);
    }
  });

  it('resets a counted run when its threshold changes', () => {
    const states = (count: number) => [
      state('start', transition('end', message('hit'), [capture()], count)),
      state('end'),
    ];
    const engine = new WorkflowEngine();
    configure(engine, workflow('changed-count', states(2)));
    expect(actions(engine, event('hit'))).toEqual([]);
    configure(engine, workflow('changed-count', states(3)));
    expect(actions(engine, event('hit'))).toEqual([]);
    expect(actions(engine, event('hit'))).toEqual([]);
    expect(actions(engine, event('hit'))).toEqual(['changed-count:capture']);
  });
});

describe('WF-10 workflow checkpoint recovery', () => {
  it('resumes a partially matched run only with the same configuration and session', () => {
    const definition = workflow('recovery', [
      state('start', transition('waiting', message('start'))),
      state('waiting', transition('end', message('finish'), [capture()])),
      state('end'),
    ]);
    const original = new WorkflowEngine();
    configure(original, definition);
    actions(original, event('start'));
    const checkpoint = original.snapshot();

    const resumed = new WorkflowEngine();
    configure(resumed, definition);
    expect(resumed.restore(checkpoint, 'other-session')).toBe(false);
    expect(resumed.restore(checkpoint, 'session')).toBe(true);
    expect(actions(resumed, event('finish'))).toEqual(['recovery:capture']);

    const changed = new WorkflowEngine();
    configure(
      changed,
      workflow('recovery', [
        state('start', transition('waiting', message('different'))),
        state('waiting', transition('end', message('finish'), [capture()])),
        state('end'),
      ]),
    );
    expect(changed.restore(checkpoint, 'session')).toBe(false);
    expect(actions(changed, event('finish'))).toEqual([]);
  });
});

describe('WF-06 workflow run limits', () => {
  function limited(limits: { count?: number; durationMs?: bigint }) {
    return workflow(
      'limited',
      [
        state('start', transition('waiting', message('start'))),
        state('waiting', transition('end', message('finish'), [capture()])),
        state('end'),
      ],
      'exclusive',
      undefined,
      limits,
    );
  }

  it('allows the count boundary but drops actions when the next match exceeds it', () => {
    const one = new WorkflowEngine();
    configure(one, limited({ count: 1 }));
    expect(actions(one, event('start'))).toEqual([]);
    expect(actions(one, event('finish'))).toEqual([]);
    const two = new WorkflowEngine();
    configure(two, limited({ count: 2 }));
    expect(actions(two, event('start'))).toEqual([]);
    expect(actions(two, event('finish'))).toEqual(['limited:capture']);
  });

  it('discards every action when one log exceeds the count across branches', () => {
    const engine = new WorkflowEngine();
    configure(
      engine,
      workflow(
        'branched',
        [
          state(
            'start',
            transition('one', message('hit'), [capture()]),
            transition('two', message('hit'), [counter('count', 1)]),
          ),
          state('one'),
          state('two'),
        ],
        'exclusive',
        undefined,
        { count: 1 },
      ),
    );
    expect(actions(engine, event('hit'))).toEqual([]);
  });

  it('starts duration at first progress and allows the exact boundary', () => {
    const definition = limited({ durationMs: 1000n });
    const onBoundary = new WorkflowEngine();
    configure(onBoundary, definition);
    actions(onBoundary, { ...event('noise'), timestampMs: 0 });
    actions(onBoundary, { ...event('start'), timestampMs: 10_000 });
    expect(
      actions(onBoundary, { ...event('finish'), timestampMs: 11_000 }),
    ).toEqual(['limited:capture']);

    const expired = new WorkflowEngine();
    configure(expired, definition);
    actions(expired, { ...event('noise'), timestampMs: 0 });
    actions(expired, { ...event('start'), timestampMs: 10_000 });
    expect(
      actions(expired, { ...event('finish'), timestampMs: 11_001 }),
    ).toEqual([]);
    actions(expired, { ...event('start'), timestampMs: 20_000 });
    expect(
      actions(expired, { ...event('finish'), timestampMs: 20_001 }),
    ).toEqual(['limited:capture']);
  });

  it('preserves the first-progress clock in a recovered run', () => {
    const definition = limited({ durationMs: 1000n });
    const first = new WorkflowEngine();
    configure(first, definition);
    actions(first, { ...event('start'), timestampMs: 10_000 });
    const resumed = new WorkflowEngine();
    configure(resumed, definition);
    expect(resumed.restore(first.snapshot(), 'session')).toBe(true);
    expect(
      actions(resumed, { ...event('finish'), timestampMs: 11_001 }),
    ).toEqual([]);
  });

  it('uses event time, not processing time, for the run duration limit', () => {
    const engine = new WorkflowEngine();
    configure(engine, limited({ durationMs: 1000n }));
    actions(engine, { ...event('start'), timestampMs: 10_000 }, 1_000_000);
    expect(
      actions(engine, { ...event('finish'), timestampMs: 11_000 }, 2_000_000),
    ).toEqual(['limited:capture']);
  });

  it('rejects zero and unsafe protobuf limits', () => {
    const engine = new WorkflowEngine();
    expect(() => configure(engine, limited({ count: 0 }))).toThrow(
      'zero matched-log limit',
    );
    expect(() => configure(engine, limited({ durationMs: 0n }))).toThrow(
      'invalid duration limit',
    );
    expect(() =>
      configure(
        engine,
        limited({ durationMs: BigInt(Number.MAX_SAFE_INTEGER) + 1n }),
      ),
    ).toThrow('invalid duration limit');
  });
});
