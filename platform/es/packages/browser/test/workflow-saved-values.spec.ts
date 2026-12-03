// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Checks that workflow transitions save fields and timestamps, including
 * regex captures that later actions and recovered runs can use.
 */
import { create } from '@bufbuild/protobuf';
import {
  compileWorkflows,
  LogMatcherProto as L,
  matches,
  ValueMatcherProto as V,
  WorkflowEngine,
  WorkflowProto as W,
} from '../src/index.js';
import { SaveFieldSchema } from '../src/generated/bitdrift_public/protobuf/workflow/v1/save_field_pb.js';
import type { BrowserLog } from '../src/types.js';
import type { WorkflowDefinition } from '../src/workflow.js';

function log(message: string, fields: BrowserLog['fields'] = {}): BrowserLog {
  return {
    id: `${message}-${Object.keys(fields).join('-')}`,
    sessionId: 'session',
    tabId: 'tab',
    timestampMs: 100,
    level: 'info',
    message,
    fields,
    bytes: 100,
  };
}

const savedWorkflow: WorkflowDefinition = {
  id: 'saved',
  execution: 'exclusive',
  states: [
    {
      id: 'start',
      transitions: [
        {
          to: 'waiting',
          matcher: {
            type: 'message',
            predicate: { op: 'equals', value: 'start' },
          },
          extractions: [
            { type: 'field', id: 'user', key: 'user' },
            { type: 'timestamp', id: 'started_at' },
          ],
        },
      ],
    },
    {
      id: 'waiting',
      transitions: [
        {
          to: 'end',
          matcher: {
            type: 'field',
            key: 'user',
            predicate: { op: 'equals', savedFieldId: 'user' },
          },
          actions: [{ type: 'metric', name: 'saved-hit', value: 1 }],
        },
      ],
    },
    { id: 'end', transitions: [] },
  ],
};

describe('WF-07 saved transition values', () => {
  it('replaces a parallel run with the same saved-field signature and retains a different one', () => {
    const parallel: WorkflowDefinition = {
      id: 'parallel-saved',
      execution: 'parallel',
      maxActiveRuns: 2,
      states: [
        {
          id: 'start',
          transitions: [
            {
              to: 'waiting',
              matcher: {
                type: 'message',
                predicate: { op: 'equals', value: 'start' },
              },
              extractions: [{ type: 'field', id: 'user', key: 'user' }],
            },
          ],
        },
        {
          id: 'waiting',
          transitions: [
            {
              to: 'advanced',
              matcher: {
                type: 'message',
                predicate: { op: 'equals', value: 'finish' },
              },
            },
          ],
        },
        {
          id: 'advanced',
          transitions: [
            {
              to: 'end',
              matcher: {
                type: 'message',
                predicate: { op: 'equals', value: 'done' },
              },
            },
          ],
        },
        { id: 'end', transitions: [] },
      ],
    };
    const engine = new WorkflowEngine();
    engine.configure([parallel]);
    engine.process(log('start', { user: 'alice' }));
    engine.process(log('noop'));
    engine.process(log('finish'));
    expect(engine.snapshot().runs[0][1].map((run) => run.states)).toEqual([
      ['start'],
      ['advanced'],
    ]);
    engine.process(log('start', { user: 'alice' }));
    expect(engine.snapshot().runs[0][1].map((run) => run.states)).toEqual([
      ['waiting'],
    ]);
    engine.process(log('start', { user: 'bob' }));
    expect(
      engine.snapshot().runs[0][1].map((run) => run.savedFields?.[0]),
    ).toEqual([{ user: 'bob' }, { user: 'alice' }]);
    engine.process(log('start', { user: 'alice' }));
    expect(
      engine.snapshot().runs[0][1].map((run) => run.savedFields?.[0]),
    ).toEqual([{ user: 'bob' }, { user: 'alice' }]);
  });

  it('uses strict native-style conversion for saved numeric match values', () => {
    const matcher = {
      type: 'field' as const,
      key: 'amount',
      predicate: {
        op: 'equals' as const,
        savedFieldId: 'expected',
        kind: 'int' as const,
      },
    };
    expect(
      matches(log('number', { amount: '7.9' }), matcher, 0, new Map(), {
        expected: '7',
      }),
    ).toBe(true);
    expect(
      matches(log('number', { amount: '7.9' }), matcher, 0, new Map(), {
        expected: '7.9',
      }),
    ).toBe(false);
    expect(
      matches(log('number', { amount: '7.9' }), matcher, 0, new Map(), {
        expected: '2147483648',
      }),
    ).toBe(false);
    expect(matches(log('number', { amount: '7.9' }), matcher)).toBe(false);
  });

  it('matches only the saved value after checkpoint recovery', () => {
    const first = new WorkflowEngine();
    first.configure([savedWorkflow]);
    expect(first.process(log('start', { user: 'alice' }))).toEqual([]);
    expect(first.snapshot().runs[0][1][0].savedFields).toEqual([
      { user: 'alice' },
    ]);
    const recovered = new WorkflowEngine();
    recovered.configure([savedWorkflow]);
    expect(recovered.restore(first.snapshot(), 'session')).toBe(true);
    expect(recovered.process(log('check', { user: 'bob' }))).toEqual([]);
    const effects = recovered.process(log('check', { user: 'alice' }));
    expect(effects.map((effect) => effect.action)).toEqual([
      { type: 'metric', name: 'saved-hit', value: 1 },
    ]);
    expect(effects[0].savedFields).toEqual({ user: 'alice' });
    expect(effects[0].savedTimestamps).toEqual({ started_at: 100 });
  });

  it('compiles canonical saved-field references and single-group regex capture', () => {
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
                  case: 'saveFieldId',
                  value: 'saved_message',
                },
              }),
            }),
          },
        }),
      },
    });
    const extension = create(W.Workflow_TransitionExtensionSchema, {
      extensionType: {
        case: 'saveField',
        value: create(SaveFieldSchema, {
          id: 'saved_message',
          saveFieldType: { case: 'message', value: true },
        }),
      },
    });
    const configuration = create(W.WorkflowsConfigurationSchema, {
      workflows: [
        create(W.WorkflowSchema, {
          id: 'canonical-saved',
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
                  extensions: [extension],
                }),
              ],
            }),
            create(W.Workflow_StateSchema, { id: 'end' }),
          ],
        }),
      ],
    });
    expect(
      compileWorkflows(configuration)[0].states[0].transitions[0],
    ).toMatchObject({
      matcher: { predicate: { savedFieldId: 'saved_message' } },
      extractions: [{ type: 'message', id: 'saved_message' }],
    });
    if (extension.extensionType.case !== 'saveField')
      throw new Error('fixture');
    extension.extensionType.value.regexCapture = '(.*)';
    expect(
      compileWorkflows(configuration)[0].states[0].transitions[0].extractions,
    ).toEqual([{ type: 'message', id: 'saved_message', regexCapture: '(.*)' }]);
    extension.extensionType.value.regexCapture = '(a)(b)';
    expect(() => compileWorkflows(configuration)).toThrow(
      'exactly one capture group',
    );
  });

  it('extracts one capture from a message and preserves it through checkpoint recovery', () => {
    const workflow: WorkflowDefinition = structuredClone(savedWorkflow);
    workflow.states[0].transitions[0].extractions = [
      {
        type: 'message',
        id: 'user',
        regexCapture: 'uid=(u\\d+)',
      },
    ];
    workflow.states[0].transitions[0].matcher = {
      type: 'message',
      predicate: { op: 'equals', value: 'start uid=u123' },
    };
    const first = new WorkflowEngine();
    first.configure([workflow]);
    first.process(log('start uid=u123'));
    expect(first.snapshot().runs[0][1][0].savedFields).toEqual([
      { user: 'u123' },
    ]);
    const recovered = new WorkflowEngine();
    recovered.configure([workflow]);
    expect(recovered.restore(first.snapshot(), 'session')).toBe(true);
    expect(recovered.process(log('check', { user: 'u999' }))).toEqual([]);
    expect(
      recovered
        .process(log('check', { user: 'u123' }))
        .map((effect) =>
          effect.action.type === 'metric'
            ? effect.action.name
            : effect.action.type,
        ),
    ).toEqual(['saved-hit']);
  });

  it('uses a Rust-compatible lazy capture for a later action after recovery', () => {
    const workflow: WorkflowDefinition = structuredClone(savedWorkflow);
    workflow.states[0].transitions[0].extractions = [
      { type: 'message', id: 'user', regexCapture: 'uid=(u\\d+?)' },
    ];
    workflow.states[0].transitions[0].matcher = {
      type: 'message',
      predicate: { op: 'equals', value: 'start uid=u123' },
    };
    const first = new WorkflowEngine();
    first.configure([workflow]);
    first.process(log('start uid=u123'));
    expect(first.snapshot().runs[0][1][0].savedFields).toEqual([
      { user: 'u1' },
    ]);
    const recovered = new WorkflowEngine();
    recovered.configure([workflow]);
    expect(recovered.restore(first.snapshot(), 'session')).toBe(true);
    expect(recovered.process(log('check', { user: 'u123' }))).toEqual([]);
    expect(
      recovered
        .process(log('check', { user: 'u1' }))
        .map(({ action }) =>
          action.type === 'metric' ? action.name : action.type,
        ),
    ).toEqual(['saved-hit']);
  });

  it('does not save a field when its capture does not match', () => {
    const workflow: WorkflowDefinition = structuredClone(savedWorkflow);
    workflow.states[0].transitions[0].extractions = [
      { type: 'field', id: 'user', key: 'user', regexCapture: '^id-(\\d+)$' },
    ];
    const engine = new WorkflowEngine();
    engine.configure([workflow]);
    engine.process(log('start', { user: 'u123' }));
    expect(engine.snapshot().runs[0][1][0].savedFields).toEqual([{}]);
  });
});
