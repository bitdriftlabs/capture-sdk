// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { create } from '@bufbuild/protobuf';
import { resolveGeneratedFields } from '../src/generated-log.js';
import {
  compileWorkflows,
  LogMatcherProto as L,
  ValueMatcherProto as V,
  WorkflowEngine,
  WorkflowProto as W,
} from '../src/index.js';
import type { BrowserLog } from '../src/types.js';
import { SaveFieldSchema } from '../src/generated/bitdrift_public/protobuf/workflow/v1/save_field_pb.js';

function reference(
  valueReferenceType: W.Workflow_Action_ActionGenerateLog_ValueReference['valueReferenceType'],
): W.Workflow_Action_ActionGenerateLog_ValueReference {
  return create(W.Workflow_Action_ActionGenerateLog_ValueReferenceSchema, {
    valueReferenceType,
  });
}

function field(
  name: string,
  generatedFieldValueType: W.Workflow_Action_ActionGenerateLog_GeneratedField['generatedFieldValueType'],
): W.Workflow_Action_ActionGenerateLog_GeneratedField {
  return create(W.Workflow_Action_ActionGenerateLog_GeneratedFieldSchema, {
    name,
    generatedFieldValueType,
  });
}

function configuration(
  fields: W.Workflow_Action_ActionGenerateLog_GeneratedField[],
) {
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
  return create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: 'generated-fields',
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
                      case: 'actionGenerateLog',
                      value: create(W.Workflow_Action_ActionGenerateLogSchema, {
                        id: 'generate',
                        message: 'derived',
                        fields,
                        logType: 8,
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

const trigger: BrowserLog = {
  id: 'event',
  sessionId: 'session',
  tabId: 'tab',
  timestampMs: 100,
  level: 'info',
  message: 'trigger',
  fields: { amount: '10', invalid: true },
  bytes: 100,
};

describe('WF-08 generated log fields and action selection', () => {
  it('resolves fixed/current/UUID/arithmetic fields from an incoming matching log', () => {
    const fields = [
      field('current', {
        case: 'single',
        value: reference({ case: 'fieldFromCurrentLog', value: 'amount' }),
      }),
      field('missing', {
        case: 'single',
        value: reference({ case: 'fieldFromCurrentLog', value: 'missing' }),
      }),
      field('boolean', {
        case: 'single',
        value: reference({ case: 'fieldFromCurrentLog', value: 'invalid' }),
      }),
      field('uuid', {
        case: 'single',
        value: reference({ case: 'uuid', value: true }),
      }),
      field('sum', {
        case: 'add',
        value: create(
          W.Workflow_Action_ActionGenerateLog_ValueReferencePairSchema,
          {
            lhs: reference({ case: 'fixed', value: '2' }),
            rhs: reference({ case: 'fieldFromCurrentLog', value: 'amount' }),
          },
        ),
      }),
      field('bad_math', {
        case: 'divide',
        value: create(
          W.Workflow_Action_ActionGenerateLog_ValueReferencePairSchema,
          {
            lhs: reference({ case: 'fixed', value: '1' }),
            rhs: reference({ case: 'fixed', value: 'bad' }),
          },
        ),
      }),
      field('infinite', {
        case: 'divide',
        value: create(
          W.Workflow_Action_ActionGenerateLog_ValueReferencePairSchema,
          {
            lhs: reference({ case: 'fixed', value: '1' }),
            rhs: reference({ case: 'fixed', value: '0' }),
          },
        ),
      }),
    ];
    const engine = new WorkflowEngine();
    engine.configure(compileWorkflows(configuration(fields)));
    expect(engine.process({ ...trigger, message: 'other' })).toEqual([]);
    const effects = engine.process(trigger);
    expect(effects).toHaveLength(1);
    expect(effects[0].action).toMatchObject({
      type: 'generatedLog',
      logType: 8,
    });
    if (effects[0].action.type !== 'generatedLog')
      throw new Error('missing generated log');
    const resolved = resolveGeneratedFields(
      trigger,
      effects[0].action.generatedFields ?? [],
    );
    expect(resolved).toMatchObject({
      current: '10',
      sum: '12',
      bad_math: 'NaN',
      infinite: 'inf',
    });
    expect(resolved).not.toHaveProperty('missing');
    expect(resolved).not.toHaveProperty('boolean');
    expect(resolved.uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('uses transition-saved fields and timestamps in generated log actions', () => {
    const config = configuration([
      field('saved', {
        case: 'single',
        value: reference({ case: 'savedFieldId', value: 'previous' }),
      }),
      field('saved_at', {
        case: 'single',
        value: reference({ case: 'savedTimestampId', value: 'when' }),
      }),
    ]);
    config.workflows[0].states[0].transitions[0].extensions = [
      create(W.Workflow_TransitionExtensionSchema, {
        extensionType: {
          case: 'saveField',
          value: create(SaveFieldSchema, {
            id: 'previous',
            saveFieldType: { case: 'fieldName', value: 'amount' },
          }),
        },
      }),
      create(W.Workflow_TransitionExtensionSchema, {
        extensionType: {
          case: 'saveTimestamp',
          value: create(W.Workflow_TransitionExtension_SaveTimestampSchema, {
            id: 'when',
          }),
        },
      }),
    ];
    const engine = new WorkflowEngine();
    engine.configure(compileWorkflows(config));
    const [effect] = engine.process(trigger);
    if (effect.action.type !== 'generatedLog')
      throw new Error('missing action');
    expect(effect.savedFields).toEqual({ previous: '10' });
    expect(effect.savedTimestamps).toEqual({ when: 100 });
    expect(
      resolveGeneratedFields(
        trigger,
        effect.action.generatedFields ?? [],
        effect.savedFields,
        effect.savedTimestamps,
      ),
    ).toEqual({ saved: '10', saved_at: '100' });
  });

  it('rejects unknown generated-log types before activating the workflow', () => {
    const config = configuration([]);
    const action =
      config.workflows[0].states[0].transitions[0].actions[0].actionType;
    if (action.case !== 'actionGenerateLog') throw new Error('invalid fixture');
    action.value.logType = 99;
    expect(() => compileWorkflows(config)).toThrow('generated log type');
  });
});
