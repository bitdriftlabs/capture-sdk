// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { create } from '@bufbuild/protobuf';
/**
 * Runs shared workflow fixtures against the browser engine to check transition
 * and action behavior where Web and native share the same contract.
 */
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
import { resolveGeneratedFields } from '../src/generated-log.js';
import { resolveMetricValue } from '../src/metric-value.js';
import { sankeyPathId } from '../src/sankey.js';

// These hand-ported cases complement the Rust-generated protobuf fixtures
// below; the latter compare native actions and run states after each event.
interface ActionCase {
  type: 'capture' | 'metric';
  id?: string;
  value?: number;
}
interface TransitionCase {
  to: string;
  message: string;
  count?: number;
  actions?: ActionCase[];
}
interface StateCase {
  id: string;
  transitions?: TransitionCase[];
  timeout?: { to: string; durationMs: number; actions?: ActionCase[] };
}
interface EventCase {
  message: string;
  level?: BrowserLog['level'];
  logType?: number;
  generatedLogId?: string;
  nowMs: number;
  occurredAtMs?: number;
  sampledRoll?: number;
  sessionId?: string;
  fields?: Record<string, string>;
  stateChange?: { scope: number; key: string; value: string | null } | null;
  actions: string[];
  generatedLogs?: Array<{
    id: string;
    message: string;
    logType: number;
    fields: Record<string, string>;
  }>;
  tracingActive?: boolean;
  runs?: string[][];
  savedFields?: Record<string, string>[][];
}
interface Case {
  id: string;
  source: string;
  workflow: {
    id: string;
    mode: 'exclusive' | 'parallel';
    maxActiveRuns?: number;
    states: StateCase[];
  };
  events: EventCase[];
}
const fixtures = JSON.parse(
  readFileSync(
    join(__dirname, 'fixtures/native-workflow-reference.json'),
    'utf8',
  ),
) as { sourceRevision: string; cases: Case[] };
interface NativeFixture {
  id: string;
  source: string;
  workflowBytesBase64: string;
  events: EventCase[];
}
const nativeFixtureDir = execFileSync(
  process.execPath,
  [join(__dirname, 'support/generate-workflow-fixtures.mjs')],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
).trim();

const nativeFixtures = [
  'native-generated-counted.json',
  'native-generated-boolean-log.json',
  'native-generated-timeout.json',
  'native-generated-zero-timeout.json',
  'native-generated-duration-limit.json',
  'native-generated-matched-log-limit.json',
  'native-generated-parallel.json',
  'native-generated-long-parallel-count.json',
  'native-generated-separate-clock.json',
  'native-generated-branch-loop.json',
  'native-generated-long-branch-loop.json',
  'native-generated-exclusive-reset.json',
  'native-generated-saved-signature.json',
  'native-generated-saved-value-match.json',
  'native-generated-saved-int.json',
  'native-generated-saved-double.json',
  'native-generated-sampled.json',
  'native-generated-numeric-field.json',
  'native-generated-int-zero.json',
  'native-generated-int-max.json',
  'native-generated-version-field.json',
  'native-generated-json-path.json',
  'native-generated-special-log-tags.json',
  'native-generated-default-string-value.json',
  'native-generated-new-session.json',
  'native-generated-state-change.json',
  'native-generated-generated-log.json',
  'native-generated-log-chain.json',
  'native-generated-tracing.json',
].map(
  (name) =>
    JSON.parse(
      readFileSync(join(nativeFixtureDir, name), 'utf8'),
    ) as NativeFixture,
);

function action(value: ActionCase): W.Workflow_Action {
  if (value.type === 'capture')
    return create(W.Workflow_ActionSchema, {
      actionType: {
        case: 'actionFlushBuffers',
        value: create(W.Workflow_Action_ActionFlushBuffersSchema, {
          id: value.id ?? 'capture',
        }),
      },
    });
  return create(W.Workflow_ActionSchema, {
    actionType: {
      case: 'actionEmitMetric',
      value: create(W.Workflow_Action_ActionEmitMetricSchema, {
        id: value.id ?? '',
        metricType: {
          case: 'counter',
          value: create(W.Workflow_Action_ActionEmitMetric_CounterSchema),
        },
        valueExtractorType: { case: 'fixed', value: value.value ?? 0 },
      }),
    },
  });
}

function transition(value: TransitionCase): W.Workflow_Transition {
  const predicate = create(V.StringValueMatchSchema, {
    operator: V.Operator.EQUALS,
    stringValueMatchType: { case: 'matchValue', value: value.message },
  });
  const matcher = create(L.LogMatcherSchema, {
    matcher: {
      case: 'baseMatcher',
      value: create(L.LogMatcher_BaseLogMatcherSchema, {
        matchType: {
          case: 'messageMatch',
          value: create(L.LogMatcher_BaseLogMatcher_MessageMatchSchema, {
            stringValueMatch: predicate,
          }),
        },
      }),
    },
  });
  return create(W.Workflow_TransitionSchema, {
    targetStateId: value.to,
    rule: create(W.Workflow_RuleSchema, {
      ruleType: {
        case: 'ruleLogMatch',
        value: create(W.Workflow_RuleLogMatchSchema, {
          logMatcher: matcher,
          count: value.count ?? 1,
        }),
      },
    }),
    actions: (value.actions ?? []).map(action),
  });
}

function definition(value: Case) {
  const workflow = value.workflow;
  const configuration = create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: workflow.id,
        execution: create(W.Workflow_ExecutionSchema, {
          executionType:
            workflow.mode === 'parallel'
              ? {
                  case: 'executionParallel',
                  value: create(W.Workflow_Execution_ExecutionParallelSchema, {
                    maxActiveRuns: workflow.maxActiveRuns,
                  }),
                }
              : {
                  case: 'executionExclusive',
                  value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
                },
        }),
        states: workflow.states.map((state) =>
          create(W.Workflow_StateSchema, {
            id: state.id,
            transitions: (state.transitions ?? []).map(transition),
            timeout: state.timeout
              ? create(W.Workflow_TransitionTimeoutSchema, {
                  targetStateId: state.timeout.to,
                  timeoutMs: BigInt(state.timeout.durationMs),
                  actions: (state.timeout.actions ?? []).map(action),
                })
              : undefined,
          }),
        ),
      }),
    ],
  });
  return compileWorkflows(decodeWorkflows(encodeWorkflows(configuration)));
}

function observed(
  engine: WorkflowEngine,
  log: BrowserLog,
  processingNowMs: number,
  stateChange?: EventCase['stateChange'],
): { actions: string[]; generatedLogs: EventCase['generatedLogs'] } {
  const effects = stateChange
    ? engine.processStateChange(
        stateChange.scope,
        stateChange.key,
        stateChange.value ?? undefined,
        log,
        processingNowMs,
      )
    : engine.process(log, processingNowMs);
  return {
    actions: effects
      .filter(({ action }) => action.type !== 'generatedLog')
      .map(({ action }) =>
        action.type === 'metric'
          ? `metric:${action.name}:${action.value}`
          : action.type,
      ),
    generatedLogs: effects
      .filter(({ action }) => action.type === 'generatedLog')
      .map((effect) => {
        if (effect.action.type !== 'generatedLog')
          throw new Error('expected generated log action');
        return {
          id: effect.action.id ?? '',
          message: effect.action.message,
          logType: effect.action.logType ?? 0,
          fields: resolveGeneratedFields(
            log,
            effect.action.generatedFields ?? [],
            effect.savedFields,
            effect.savedTimestamps,
          ) as Record<string, string>,
        };
      }),
  };
}

function runSequence(
  id: string,
  definitions: ReturnType<typeof compileWorkflows>,
  events: EventCase[],
): void {
  let sampledRoll = 0;
  const continuous = new WorkflowEngine(() => sampledRoll);
  let recovered = new WorkflowEngine(() => sampledRoll);
  continuous.configure(definitions);
  recovered.configure(definitions);
  events.forEach((step, index) => {
    sampledRoll = step.sampledRoll ?? 0;
    const log: BrowserLog = {
      id: `${id}-${index}`,
      timestampMs: step.occurredAtMs ?? step.nowMs,
      sessionId: step.sessionId ?? 'conformance',
      tabId: 'tab',
      level: step.level ?? 'info',
      logType: step.logType,
      message: step.message,
      generatedLogId: step.generatedLogId,
      fields: step.fields ?? {},
      bytes: 0,
    };
    const expected = {
      actions: step.actions,
      generatedLogs: step.generatedLogs ?? [],
    };
    expect(observed(continuous, log, step.nowMs, step.stateChange)).toEqual(
      expected,
    );
    expect(observed(recovered, log, step.nowMs, step.stateChange)).toEqual(
      expected,
    );
    if (step.tracingActive !== undefined) {
      expect(continuous.isTracingActive()).toBe(step.tracingActive);
      expect(recovered.isTracingActive()).toBe(step.tracingActive);
    }
    if (step.runs || step.savedFields) {
      const runs = continuous
        .snapshot()
        .runs.find(([workflowId]) => workflowId === definitions[0].id)?.[1];
      if (step.runs) {
        expect({ index, runs: runs?.map((run) => run.states) }).toEqual({
          index,
          runs: step.runs,
        });
      }
      if (step.savedFields) {
        expect({
          index,
          savedFields: runs?.map((run) => run.savedFields),
        }).toEqual({
          index,
          savedFields: step.savedFields,
        });
      }
    }
    const checkpoint = recovered.snapshot();
    recovered = new WorkflowEngine(() => sampledRoll);
    recovered.configure(definitions);
    expect(recovered.restore(checkpoint, step.sessionId ?? 'conformance')).toBe(
      true,
    );
    if (step.savedFields) {
      const restoredRuns = recovered
        .snapshot()
        .runs.find(([workflowId]) => workflowId === definitions[0].id)?.[1];
      expect({
        index,
        savedFields: restoredRuns?.map((run) => run.savedFields),
      }).toEqual({
        index,
        savedFields: step.savedFields,
      });
    }
  });
}

describe('WF-05/WF-05A/WF-06 native-reference workflow cases', () => {
  it.each(fixtures.cases)('$id ($source)', (fixture) => {
    runSequence(fixture.id, definition(fixture), fixture.events);
  });
});

describe('WF-05/WF-05A/WF-06/WF-07 Rust-generated workflow fixtures', () => {
  it.each(nativeFixtures)('$id ($source)', (fixture) => {
    const bytes = Buffer.from(fixture.workflowBytesBase64, 'base64');
    runSequence(
      fixture.id,
      compileWorkflows(decodeWorkflows(bytes)),
      fixture.events,
    );
  });
});

interface NativeCommandFixture {
  source: string;
  startTimeMs: number;
  workflowBytesBase64: string;
  steps: Array<{
    kind: 'log' | 'completion' | 'cancelled';
    message: string;
    offsetMs: number;
    actions: string[];
    runs: string[][];
  }>;
}

const nativeCommandFixture = JSON.parse(
  readFileSync(
    join(nativeFixtureDir, 'native-generated-command-chain.json'),
    'utf8',
  ),
) as NativeCommandFixture;

it(`CMD-02 matches Rust command completion, cooldown, cancellation, and later actions (${nativeCommandFixture.source})`, () => {
  const [definition] = compileWorkflows(
    decodeWorkflows(
      Buffer.from(nativeCommandFixture.workflowBytesBase64, 'base64'),
    ),
  );
  const engine = new WorkflowEngine();
  engine.configure([definition]);
  let token = '';
  let recoveredToken = '';
  let recovered: WorkflowEngine | undefined;
  for (const [index, step] of nativeCommandFixture.steps.entries()) {
    const nowMs = nativeCommandFixture.startTimeMs + step.offsetMs;
    const log: BrowserLog = {
      id: `command-${index}`,
      sessionId: 'conformance',
      tabId: 'tab',
      timestampMs: nowMs,
      level: 'info',
      message: step.message,
      fields: {},
      bytes: 0,
    };
    const effects =
      step.kind === 'log'
        ? engine.process(log, nowMs)
        : engine.processCommandTelemetry(log, step.kind, token, nowMs);
    const command = effects.find(
      (effect) => effect.action.type === 'runCommand',
    );
    if (command?.action.type === 'runCommand') token = command.action.token;
    expect(
      effects.map(({ action }) =>
        action.type === 'metric'
          ? `metric:${action.name}:${action.value}`
          : action.type,
      ),
    ).toEqual(step.actions);
    const runs =
      engine
        .snapshot()
        .runs.find(([workflowId]) => workflowId === definition.id)?.[1]
        .map((run) => run.states) ?? [];
    expect({ index, runs }).toEqual({ index, runs: step.runs });
    if (step.kind === 'completion') {
      recovered = new WorkflowEngine();
      recovered.configure([definition]);
      expect(recovered.restore(engine.snapshot(), log.sessionId)).toBe(true);
    } else if (recovered) {
      const recoveredEffects =
        step.kind === 'log'
          ? recovered.process(log, nowMs)
          : recovered.processCommandTelemetry(
              log,
              step.kind,
              recoveredToken,
              nowMs,
            );
      const recoveredCommand = recoveredEffects.find(
        (effect) => effect.action.type === 'runCommand',
      );
      if (recoveredCommand?.action.type === 'runCommand')
        recoveredToken = recoveredCommand.action.token;
      expect(
        recoveredEffects.map(({ action }) =>
          action.type === 'metric'
            ? `metric:${action.name}:${action.value}`
            : action.type,
        ),
      ).toEqual(step.actions);
      expect(
        recovered
          .snapshot()
          .runs.find(([workflowId]) => workflowId === definition.id)?.[1]
          .map((run) => run.states) ?? [],
      ).toEqual(step.runs);
    }
  }
});

interface NativeSankeyFixture {
  source: string;
  workflowBytesBase64: string;
  steps: Array<{ message: string; fields: Record<string, string> }>;
  sankey: { id: string; pathId: string; nodes: string[] };
}

const nativeSankeyFixture = JSON.parse(
  readFileSync(join(nativeFixtureDir, 'native-generated-sankey.json'), 'utf8'),
) as NativeSankeyFixture;

it(`OUT-02 matches Rust Sankey extraction and path identity (${nativeSankeyFixture.source})`, async () => {
  const [definition] = compileWorkflows(
    decodeWorkflows(
      Buffer.from(nativeSankeyFixture.workflowBytesBase64, 'base64'),
    ),
  );
  const engine = new WorkflowEngine();
  engine.configure([definition]);
  let recovered: WorkflowEngine | undefined;
  for (const [index, step] of nativeSankeyFixture.steps.entries()) {
    const log: BrowserLog = {
      id: `sankey-${index}`,
      sessionId: 'conformance',
      tabId: 'tab',
      timestampMs: 1_767_225_600_000 + index,
      level: 'info',
      message: step.message,
      fields: step.fields,
      bytes: 0,
    };
    const effects = engine.process(log);
    if (index === 2) {
      recovered = new WorkflowEngine();
      recovered.configure([definition]);
      expect(recovered.restore(engine.snapshot(), log.sessionId)).toBe(true);
    } else if (recovered) {
      expect(recovered.process(log)).toEqual(effects);
    }
    if (index !== nativeSankeyFixture.steps.length - 1) {
      expect(effects).toEqual([]);
      continue;
    }
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({
      action: { type: 'sankey', id: nativeSankeyFixture.sankey.id },
      sankeyPath: { nodes: nativeSankeyFixture.sankey.nodes },
    });
    expect(await sankeyPathId(effects[0].sankeyPath!.nodes)).toBe(
      nativeSankeyFixture.sankey.pathId,
    );
  }
});

interface NativeHistogramFixture {
  source: string;
  workflowBytesBase64: string;
  steps: Array<{
    message: string;
    fields: Record<string, string>;
    actions: string[];
  }>;
}

const nativeHistogramFixture = JSON.parse(
  readFileSync(
    join(nativeFixtureDir, 'native-generated-histogram.json'),
    'utf8',
  ),
) as NativeHistogramFixture;

it(`OUT-01 matches Rust histogram extraction (${nativeHistogramFixture.source})`, () => {
  const [definition] = compileWorkflows(
    decodeWorkflows(
      Buffer.from(nativeHistogramFixture.workflowBytesBase64, 'base64'),
    ),
  );
  const engine = new WorkflowEngine();
  engine.configure([definition]);
  for (const [index, step] of nativeHistogramFixture.steps.entries()) {
    const log: BrowserLog = {
      id: `histogram-${index}`,
      sessionId: 'conformance',
      tabId: 'tab',
      timestampMs: 1_767_225_600_000 + index,
      level: 'info',
      message: step.message,
      fields: step.fields,
      bytes: 0,
    };
    const effects = engine.process(log);
    for (const effect of effects)
      if (effect.action.type === 'metric')
        expect(effect.action.tags).toEqual({ source: 'web' });
    expect(
      effects.map(({ action }) =>
        action.type === 'metric'
          ? `${action.kind}:${action.name}:${resolveMetricValue(action, log)}`
          : action.type,
      ),
    ).toEqual(step.actions);
  }
});

interface ConfigReplacementFixture {
  source: string;
  originalWorkflowBytesBase64: string;
  changedWorkflowBytesBase64: string;
  steps: Array<{
    operation: string;
    runs: Array<Array<{ state: string; counts: number[] }>>;
  }>;
}

const configReplacement = JSON.parse(
  readFileSync(
    join(nativeFixtureDir, 'native-generated-config-replacement.json'),
    'utf8',
  ),
) as ConfigReplacementFixture;

it(`WF-09 matches Rust configuration replacement (${configReplacement.source})`, () => {
  const original = compileWorkflows(
    decodeWorkflows(
      Buffer.from(configReplacement.originalWorkflowBytesBase64, 'base64'),
    ),
  );
  const changed = compileWorkflows(
    decodeWorkflows(
      Buffer.from(configReplacement.changedWorkflowBytesBase64, 'base64'),
    ),
  );
  const engine = new WorkflowEngine();
  let recovered = new WorkflowEngine();
  let current = original;
  engine.configure(current);
  recovered.configure(current);
  for (const [index, step] of configReplacement.steps.entries()) {
    if (step.operation.startsWith('config:')) {
      current =
        step.operation === 'config:original'
          ? original
          : step.operation === 'config:changed'
            ? changed
            : [];
      engine.configure(current);
      recovered.configure(current);
    } else {
      const message = step.operation.slice('log:'.length);
      const log: BrowserLog = {
        id: `replacement-${index}`,
        timestampMs: 1672531200000 + index,
        sessionId: 'conformance',
        tabId: 'tab',
        level: 'info',
        message,
        fields: {},
        bytes: 0,
      };
      expect(observed(recovered, log, 1672531200000 + index)).toEqual(
        observed(engine, log, 1672531200000 + index),
      );
    }
    const runs =
      engine.snapshot().runs.find(([id]) => id === 'replacement')?.[1] ?? [];
    const actual = runs.map((run) =>
      run.states.map((state, stateIndex) => ({
        state,
        counts: run.counts[stateIndex],
      })),
    );
    expect({ index, runs: actual }).toEqual({ index, runs: step.runs });
    recovered = new WorkflowEngine();
    recovered.configure(current);
    expect(recovered.restore(engine.snapshot(), 'conformance')).toBe(true);
    const restored =
      recovered.snapshot().runs.find(([id]) => id === 'replacement')?.[1] ?? [];
    expect(
      restored.map((run) =>
        run.states.map((state, stateIndex) => ({
          state,
          counts: run.counts[stateIndex],
        })),
      ),
    ).toEqual(step.runs);
  }
});

interface SiblingReplacementFixture {
  source: string;
  originalWorkflowBytesBase64: string;
  changedWorkflowBytesBase64: string;
  steps: Array<{
    operation: string;
    workflows: Array<{
      id: string;
      runs: Array<Array<{ state: string; counts: number[] }>>;
    }>;
  }>;
}

const siblingReplacement = JSON.parse(
  readFileSync(
    join(nativeFixtureDir, 'native-generated-sibling-replacement.json'),
    'utf8',
  ),
) as SiblingReplacementFixture;

it(`WF-09 preserves unchanged sibling runs against Rust (${siblingReplacement.source})`, () => {
  const original = compileWorkflows(
    decodeWorkflows(
      Buffer.from(siblingReplacement.originalWorkflowBytesBase64, 'base64'),
    ),
  );
  const changed = compileWorkflows(
    decodeWorkflows(
      Buffer.from(siblingReplacement.changedWorkflowBytesBase64, 'base64'),
    ),
  );
  const engine = new WorkflowEngine();
  let recovered = new WorkflowEngine();
  let current = original;
  engine.configure(current);
  recovered.configure(current);
  for (const [index, step] of siblingReplacement.steps.entries()) {
    if (step.operation === 'config:changed') {
      current = changed;
      engine.configure(current);
      recovered.configure(current);
    } else {
      const log: BrowserLog = {
        id: `sibling-replacement-${index}`,
        timestampMs: 1672531200000 + index,
        sessionId: 'conformance',
        tabId: 'tab',
        level: 'info',
        message: step.operation.slice('log:'.length),
        fields: {},
        bytes: 0,
      };
      expect(observed(recovered, log, log.timestampMs)).toEqual(
        observed(engine, log, log.timestampMs),
      );
    }
    for (const workflow of step.workflows) {
      const runs =
        engine.snapshot().runs.find(([id]) => id === workflow.id)?.[1] ?? [];
      expect({
        index,
        id: workflow.id,
        runs: runs.map((run) =>
          run.states.map((state, stateIndex) => ({
            state,
            counts: run.counts[stateIndex],
          })),
        ),
      }).toEqual({ index, id: workflow.id, runs: workflow.runs });
    }
    recovered = new WorkflowEngine();
    recovered.configure(current);
    expect(recovered.restore(engine.snapshot(), 'conformance')).toBe(true);
  }
});
