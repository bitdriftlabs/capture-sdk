// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Verifies canonical protobuf decoding and the browser workflow behavior
 * produced by the resulting matcher and action definitions.
 */
import { create } from '@bufbuild/protobuf';
import {
  compileWorkflows,
  decodeWorkflows,
  encodeWorkflows,
  LogMatcherProto,
  ValueMatcherProto,
  WorkflowEngine,
  WorkflowProto,
} from '../src/index.js';

const { Operator } = ValueMatcherProto;

function configuration(operator = Operator.EQUALS, pattern = 'trigger') {
  const value = create(ValueMatcherProto.StringValueMatchSchema, {
    operator,
    stringValueMatchType: { case: 'matchValue', value: pattern },
  });
  const logMatcher = create(LogMatcherProto.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(LogMatcherProto.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'messageMatch',
          value: create(
            LogMatcherProto.LogMatcher_BaseLogMatcher_MessageMatchSchema,
            {
              stringValueMatch: value,
            },
          ),
        },
      }),
    },
  });
  const transition = create(WorkflowProto.Workflow_TransitionSchema, {
    targetStateId: 'end',
    rule: create(WorkflowProto.Workflow_RuleSchema, {
      ruleType: {
        case: 'ruleLogMatch',
        value: create(WorkflowProto.Workflow_RuleLogMatchSchema, {
          logMatcher,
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
            {
              id: 'capture',
            },
          ),
        },
      }),
    ],
  });
  return create(WorkflowProto.WorkflowsConfigurationSchema, {
    workflows: [
      create(WorkflowProto.WorkflowSchema, {
        id: 'test-workflow',
        states: [
          create(WorkflowProto.Workflow_StateSchema, {
            id: 'start',
            transitions: [transition],
          }),
          create(WorkflowProto.Workflow_StateSchema, { id: 'end' }),
        ],
        execution: create(WorkflowProto.Workflow_ExecutionSchema, {
          executionType: {
            case: 'executionExclusive',
            value: create(
              WorkflowProto.Workflow_Execution_ExecutionExclusiveSchema,
            ),
          },
        }),
      }),
    ],
  });
}

function numericConfiguration(
  kind: 'int' | 'double',
  operator: ValueMatcherProto.Operator,
  expected: number,
) {
  const config = configuration();
  const valueMatch =
    kind === 'int'
      ? {
          case: 'intValueMatch' as const,
          value: create(ValueMatcherProto.IntValueMatchSchema, {
            operator,
            intValueMatchType: { case: 'matchValue', value: expected },
          }),
        }
      : {
          case: 'doubleValueMatch' as const,
          value: create(ValueMatcherProto.DoubleValueMatchSchema, {
            operator,
            doubleValueMatchType: { case: 'matchValue', value: expected },
          }),
        };
  const logMatcher = create(LogMatcherProto.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(LogMatcherProto.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'tagMatch',
          value: create(
            LogMatcherProto.LogMatcher_BaseLogMatcher_TagMatchSchema,
            {
              tagKey: 'amount',
              valueMatch,
            },
          ),
        },
      }),
    },
  });
  const rule = config.workflows[0].states[0].transitions[0].rule?.ruleType;
  if (rule?.case !== 'ruleLogMatch') throw new Error('invalid test fixture');
  rule.value.logMatcher = logMatcher;
  return config;
}

function versionConfiguration(
  operator: ValueMatcherProto.Operator,
  expected: string,
) {
  const config = configuration();
  const logMatcher = create(LogMatcherProto.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(LogMatcherProto.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'tagMatch',
          value: create(
            LogMatcherProto.LogMatcher_BaseLogMatcher_TagMatchSchema,
            {
              tagKey: 'amount',
              valueMatch: {
                case: 'semVerValueMatch',
                value: create(ValueMatcherProto.SemVerValueMatchSchema, {
                  operator,
                  matchValue: expected,
                }),
              },
            },
          ),
        },
      }),
    },
  });
  const rule = config.workflows[0].states[0].transitions[0].rule?.ruleType;
  if (rule?.case !== 'ruleLogMatch') throw new Error('invalid test fixture');
  rule.value.logMatcher = logMatcher;
  return config;
}

function sampledConfiguration(rate: number) {
  const config = configuration();
  const logMatcher = create(LogMatcherProto.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(LogMatcherProto.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'sampledMatch',
          value: create(
            LogMatcherProto.LogMatcher_BaseLogMatcher_SampledMatchSchema,
            {
              sampleRate: rate,
            },
          ),
        },
      }),
    },
  });
  const rule = config.workflows[0].states[0].transitions[0].rule?.ruleType;
  if (rule?.case !== 'ruleLogMatch') throw new Error('invalid test fixture');
  rule.value.logMatcher = logMatcher;
  return config;
}

function sampledActions(
  config: ReturnType<typeof configuration>,
  roll: number,
) {
  const engine = new WorkflowEngine(() => roll);
  engine.configure(compileWorkflows(decodeWorkflows(encodeWorkflows(config))));
  return engine
    .process({
      id: 'event',
      sessionId: 'session',
      tabId: 'tab',
      timestampMs: 100,
      level: 'info',
      message: 'any',
      fields: {},
      bytes: 100,
    })
    .filter((effect) => effect.action.type === 'capture');
}

function firesForAmount(
  config: ReturnType<typeof configuration>,
  amount?: string | number | boolean,
) {
  const engine = new WorkflowEngine();
  engine.configure(compileWorkflows(decodeWorkflows(encodeWorkflows(config))));
  return engine
    .process({
      id: 'event',
      sessionId: 'session',
      tabId: 'tab',
      timestampMs: 100,
      level: 'info',
      message: 'measurement',
      fields: amount === undefined ? {} : { amount },
      bytes: 100,
    })
    .some((effect) => effect.action.type === 'capture');
}

function specialTagConfiguration(
  key: string,
  operator: ValueMatcherProto.Operator,
  expected: number,
) {
  const config = numericConfiguration('int', operator, expected);
  const matcher = config.workflows[0].states[0].transitions[0].rule?.ruleType;
  if (matcher?.case !== 'ruleLogMatch') throw new Error('invalid test fixture');
  const base = matcher.value.logMatcher?.matcher;
  if (base?.case !== 'baseMatcher' || base.value.matchType.case !== 'tagMatch')
    throw new Error('invalid test fixture');
  base.value.matchType.value.tagKey = key;
  return config;
}

function firesForSpecialTag(
  config: ReturnType<typeof configuration>,
  level: 'debug' | 'info' | 'warning',
  logType = 0,
  fields: Record<string, number> = {},
) {
  const engine = new WorkflowEngine();
  engine.configure(compileWorkflows(decodeWorkflows(encodeWorkflows(config))));
  return engine
    .process({
      id: 'event',
      sessionId: 'session',
      tabId: 'tab',
      timestampMs: 100,
      level,
      logType,
      message: 'special-tag',
      fields,
      bytes: 100,
    })
    .some((effect) => effect.action.type === 'capture');
}

describe('WF-00 canonical workflow protobufs', () => {
  it('decodes native workflow bytes and executes the supported capture rule', () => {
    const decoded = decodeWorkflows(encodeWorkflows(configuration()));
    const engine = new WorkflowEngine();
    engine.configure(compileWorkflows(decoded));
    const event = {
      id: 'event',
      sessionId: 'session',
      tabId: 'tab',
      timestampMs: 100,
      level: 'info' as const,
      message: 'trigger',
      fields: {},
      bytes: 100,
    };
    expect(engine.process(event).map((effect) => effect.action.type)).toEqual([
      'capture',
    ]);
  });

  it('WF-07/WF-11 rejects multiple timestamp extractions like the native compiler', () => {
    const config = configuration();
    const transition = config.workflows[0].states[0].transitions[0];
    const saveTimestamp = (id: string) =>
      create(WorkflowProto.Workflow_TransitionExtensionSchema, {
        extensionType: {
          case: 'saveTimestamp',
          value: create(
            WorkflowProto.Workflow_TransitionExtension_SaveTimestampSchema,
            { id },
          ),
        },
      });
    transition.extensions = [saveTimestamp('first')];
    expect(
      compileWorkflows(decodeWorkflows(encodeWorkflows(config)))[0].states[0]
        .transitions[0].extractions,
    ).toEqual([{ type: 'timestamp', id: 'first' }]);
    transition.extensions.push(saveTimestamp('second'));
    expect(() =>
      compileWorkflows(decodeWorkflows(encodeWorkflows(config))),
    ).toThrow('multiple timestamp extractions');
  });

  it('WF-00 defaults legacy absent and empty execution messages to exclusive', () => {
    for (const legacyExecution of [
      undefined,
      create(WorkflowProto.Workflow_ExecutionSchema),
    ]) {
      const config = configuration();
      config.workflows[0].execution = legacyExecution;
      const [definition] = compileWorkflows(
        decodeWorkflows(encodeWorkflows(config)),
      );
      expect(definition.execution).toBe('exclusive');
      const engine = new WorkflowEngine();
      engine.configure([definition]);
      expect(
        engine
          .process({
            id: 'legacy-event',
            sessionId: 'session',
            tabId: 'tab',
            timestampMs: 100,
            level: 'info',
            message: 'trigger',
            fields: {},
            bytes: 100,
          })
          .map((effect) => effect.action.type),
      ).toEqual(['capture']);
    }
  });

  it('WF-03 fires capture for a browser regex message rule with lookahead', () => {
    const engine = new WorkflowEngine();
    engine.configure(
      compileWorkflows(configuration(Operator.REGEX, 'trigger(?= after)')),
    );
    expect(
      engine
        .process({
          id: 'regex-log',
          sessionId: 'regex-session',
          tabId: 'tab',
          timestampMs: 100,
          level: 'info',
          message: 'before trigger after',
          fields: {},
          bytes: 100,
        })
        .map((effect) => effect.action.type),
    ).toEqual(['capture']);
  });

  it('WF-03 rejects Rust-only syntax before activating a workflow', () => {
    expect(() =>
      compileWorkflows(configuration(Operator.REGEX, '(?i)trigger')),
    ).toThrow(SyntaxError);
  });

  it('WF-03 applies native int32 field conversion before firing capture', () => {
    const equal = numericConfiguration('int', Operator.EQUALS, 13);
    expect(firesForAmount(equal, '13.9')).toBe(true);
    expect(firesForAmount(equal, 13.9)).toBe(true);
    expect(firesForAmount(equal, '13x')).toBe(false);
    expect(firesForAmount(equal, '')).toBe(false);
    expect(firesForAmount(equal, true)).toBe(false);
    expect(firesForAmount(equal, 2147483648)).toBe(false);
    expect(
      firesForAmount(numericConfiguration('int', Operator.NOT_EQUALS, 13)),
    ).toBe(false);
  });

  it('WF-03 compares parsed double fields and rejects invalid operators', () => {
    const greater = numericConfiguration('double', Operator.GREATER_THAN, 2.5);
    expect(firesForAmount(greater, '2.75')).toBe(true);
    expect(firesForAmount(greater, 2)).toBe(false);
    expect(firesForAmount(greater, ' 3')).toBe(false);
    expect(
      firesForAmount(
        numericConfiguration('double', Operator.EQUALS, 0.3),
        0.1 + 0.2,
      ),
    ).toBe(true);
    expect(() =>
      compileWorkflows(numericConfiguration('int', Operator.REGEX, 13)),
    ).toThrow('numeric operator');
  });

  it('WF-03 follows native double matcher cases for NaN and infinities', () => {
    const atMostTwelve = numericConfiguration(
      'double',
      Operator.LESS_THAN_OR_EQUAL,
      12,
    );
    for (const [candidate, expected] of [
      ['13.0', false],
      ['12.0', true],
      ['11', true],
      ['NaN', false],
      ['+Inf', false],
      ['-Inf', true],
    ] as const)
      expect(firesForAmount(atMostTwelve, candidate)).toBe(expected);
    expect(
      firesForAmount(
        numericConfiguration('double', Operator.EQUALS, NaN),
        'NaN',
      ),
    ).toBe(true);
    expect(
      firesForAmount(
        numericConfiguration('double', Operator.LESS_THAN_OR_EQUAL, Infinity),
        '+Inf',
      ),
    ).toBe(true);
    expect(
      firesForAmount(numericConfiguration('int', Operator.EQUALS, 0), 'NaN'),
    ).toBe(true);
  });

  it('WF-03 matches native log_level outside ordinary fields', () => {
    const config = specialTagConfiguration(
      'log_level',
      Operator.GREATER_THAN_OR_EQUAL,
      2,
    );
    expect(firesForSpecialTag(config, 'debug', 0, { log_level: 5 })).toBe(
      false,
    );
    expect(firesForSpecialTag(config, 'info')).toBe(true);
    expect(firesForSpecialTag(config, 'warning')).toBe(true);
  });

  it('WF-03 matches native log_type equality regardless of operator', () => {
    const config = specialTagConfiguration('log_type', Operator.REGEX, 3);
    expect(firesForSpecialTag(config, 'info', 0, { log_type: 3 })).toBe(false);
    expect(firesForSpecialTag(config, 'info', 3)).toBe(true);
    expect(firesForSpecialTag(config, 'info', 8)).toBe(false);
    const legacy = specialTagConfiguration('log_type', Operator.UNSPECIFIED, 3);
    const legacyRule =
      legacy.workflows[0].states[0].transitions[0].rule?.ruleType;
    if (legacyRule?.case !== 'ruleLogMatch')
      throw new Error('invalid test fixture');
    const legacyBase = legacyRule.value.logMatcher?.matcher;
    if (
      legacyBase?.case !== 'baseMatcher' ||
      legacyBase.value.matchType.case !== 'tagMatch'
    )
      throw new Error('invalid test fixture');
    const legacyMatch = legacyBase.value.matchType.value.valueMatch;
    if (legacyMatch.case !== 'intValueMatch')
      throw new Error('invalid test fixture');
    legacyMatch.value.intValueMatchType = { case: undefined };
    expect(firesForSpecialTag(legacy, 'info', 0)).toBe(true);
    expect(firesForSpecialTag(legacy, 'info', 3)).toBe(false);
    expect(() =>
      compileWorkflows(
        specialTagConfiguration('log_type', Operator.EQUALS, -1),
      ),
    ).toThrow('log_type must be a nonnegative value');

    const saved = specialTagConfiguration('log_type', Operator.EQUALS, 3);
    const rule = saved.workflows[0].states[0].transitions[0].rule?.ruleType;
    if (rule?.case !== 'ruleLogMatch') throw new Error('invalid test fixture');
    const base = rule.value.logMatcher?.matcher;
    if (
      base?.case !== 'baseMatcher' ||
      base.value.matchType.case !== 'tagMatch'
    )
      throw new Error('invalid test fixture');
    const match = base.value.matchType.value.valueMatch;
    if (match.case !== 'intValueMatch') throw new Error('invalid test fixture');
    match.value.intValueMatchType = { case: 'saveFieldId', value: 'type' };
    expect(() => compileWorkflows(saved)).toThrow(
      'log_type must be a nonnegative value',
    );
  });

  it('WF-03 treats double log_level matching as an ordinary field', () => {
    const config = numericConfiguration('double', Operator.EQUALS, 9);
    const rule = config.workflows[0].states[0].transitions[0].rule?.ruleType;
    if (rule?.case !== 'ruleLogMatch') throw new Error('invalid test fixture');
    const base = rule.value.logMatcher?.matcher;
    if (
      base?.case !== 'baseMatcher' ||
      base.value.matchType.case !== 'tagMatch'
    )
      throw new Error('invalid test fixture');
    base.value.matchType.value.tagKey = 'log_level';
    expect(firesForSpecialTag(config, 'info', 0, { log_level: 9 })).toBe(true);
    expect(firesForSpecialTag(config, 'info')).toBe(false);
  });

  it.each([
    ['1.5.2', Operator.LESS_THAN_OR_EQUAL, '1.5.19.0', true],
    ['1.5.19', Operator.EQUALS, '1.5.19.0', true],
    ['1.5.19.0-rc2', Operator.EQUALS, '1.5.19.0', true],
    ['1.5.19.0.4', Operator.EQUALS, '1.5.19.0', false],
    ['1.5.20', Operator.GREATER_THAN, '1.5.19.0', true],
    ['1.5.19', Operator.NOT_EQUALS, '1.5.19.0', false],
    ['1.5.19.1', Operator.NOT_EQUALS, '1.5.19.0', true],
    ['1.5.19.0-rc2', Operator.GREATER_THAN_OR_EQUAL, '1.5.19.0', true],
    ['17', Operator.LESS_THAN, '17.1', true],
    ['1.2.10a', Operator.LESS_THAN, '1.2.2a', true],
    ['1.2.10-alpha', Operator.GREATER_THAN, '1.2.2-alpha', true],
    ['1.01', Operator.LESS_THAN, '1.1.1', true],
    ['1.5.1.0', Operator.LESS_THAN_OR_EQUAL, '1.5.foo.0', true],
    ['1.5.fox', Operator.LESS_THAN_OR_EQUAL, '1.5.foo.0', false],
    ['1.2.0439740b', Operator.LESS_THAN, '1.2.1b39740b', true],
    ['1.4294967296', Operator.LESS_THAN, '1.5', true],
  ] as const)(
    'WF-03 follows Rust version order for %s against %s',
    (candidate, operator, expected, result) => {
      expect(
        firesForAmount(versionConfiguration(operator, expected), candidate),
      ).toBe(result);
    },
  );

  it('WF-03 matches version regex and still rejects missing fields', () => {
    expect(
      firesForAmount(versionConfiguration(Operator.NOT_EQUALS, '1.0')),
    ).toBe(false);
    expect(
      firesForAmount(versionConfiguration(Operator.REGEX, '^1\\.5'), '1.5.2'),
    ).toBe(true);
    expect(
      firesForAmount(versionConfiguration(Operator.REGEX, '^1\\.5'), '2.5.1'),
    ).toBe(false);
  });

  // Mirrors shared-core/bd-log-matcher/src/matcher_test.rs sampled_match_* cases.
  it.each([
    [0, 0, false],
    [0, 999_999, false],
    [1_000_000, 0, true],
    [1_000_000, 999_999, true],
    [1_000_001, 999_999, true],
    [500_000, 0, true],
    [500_000, 499_999, true],
    [500_000, 500_000, false],
    [500_000, 999_999, false],
  ])(
    'WF-03 sampled rate %i with roll %i selects capture=%s',
    (rate, roll, expected) => {
      expect(sampledActions(sampledConfiguration(rate), roll).length > 0).toBe(
        expected,
      );
    },
  );

  it('WF-03 shares one roll across workflows evaluating the same log', () => {
    const config = sampledConfiguration(500_000);
    const second = sampledConfiguration(500_000).workflows[0];
    second.id = 'second';
    config.workflows.push(second);
    let calls = 0;
    const engine = new WorkflowEngine(() => {
      calls += 1;
      return calls === 1 ? 499_999 : 999_999;
    });
    engine.configure(
      compileWorkflows(decodeWorkflows(encodeWorkflows(config))),
    );
    expect(
      engine
        .process({
          id: 'event',
          sessionId: 'session',
          tabId: 'tab',
          timestampMs: 100,
          level: 'info',
          message: 'any',
          fields: {},
          bytes: 100,
        })
        .filter((effect) => effect.action.type === 'capture'),
    ).toHaveLength(2);
    expect(calls).toBe(1);
  });

  it('WF-03 shares the roll across nested boolean predicates', () => {
    const config = sampledConfiguration(500_000);
    const rule = config.workflows[0].states[0].transitions[0].rule?.ruleType;
    const other =
      sampledConfiguration(500_000).workflows[0].states[0].transitions[0].rule
        ?.ruleType;
    if (
      rule?.case !== 'ruleLogMatch' ||
      other?.case !== 'ruleLogMatch' ||
      !rule.value.logMatcher ||
      !other.value.logMatcher
    )
      throw new Error('invalid test fixture');
    rule.value.logMatcher = create(LogMatcherProto.LogMatcherSchema, {
      matcher: {
        case: 'andMatcher',
        value: create(LogMatcherProto.LogMatcher_MatcherListSchema, {
          logMatchers: [
            rule.value.logMatcher,
            create(LogMatcherProto.LogMatcherSchema, {
              matcher: { case: 'notMatcher', value: other.value.logMatcher },
            }),
          ],
        }),
      },
    });
    expect(sampledActions(config, 499_999)).toHaveLength(0);
    expect(sampledActions(config, 500_000)).toHaveLength(0);
  });
});
