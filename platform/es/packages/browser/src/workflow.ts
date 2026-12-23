// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Evaluates configured matchers and advances runs in response to logs, state
 * updates, and session changes. Owns run state, saved values, tracing and
 * streaming progress, and checkpoints, and returns effects for the SDK to
 * persist and execute.
 */

import { isStateKey, isSupportedStateScope } from './server-state.js';
import { LogType } from './generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import {
  LOG_LEVEL_VALUES,
  matchableField,
  type BrowserLog,
  type FieldValue,
} from './types.js';
import { resolveStructuredJsonPath, type JsonPathToken } from './json-path.js';
import { compareVersions } from './version.js';
import {
  finishRegex,
  RegexEvaluationError,
  regexCapture,
  regexTest,
  type RegexEvaluation,
} from './browser-regex.js';
import type { BrowserCommandSelector } from './command.js';

export type ValueMatcher =
  | { op: 'regex'; value: string }
  | {
      op:
        | 'equals'
        | 'notEquals'
        | 'lessThan'
        | 'lessThanOrEqual'
        | 'greaterThan'
        | 'greaterThanOrEqual';
      value: FieldValue;
      savedFieldId?: never;
      /** Canonical protobuf numeric matchers parse string fields before comparison. */
      kind?: 'int' | 'double' | 'version';
    }
  | {
      op:
        | 'equals'
        | 'notEquals'
        | 'lessThan'
        | 'lessThanOrEqual'
        | 'greaterThan'
        | 'greaterThanOrEqual';
      savedFieldId: string;
      value?: never;
      kind?: 'int' | 'double';
    }
  | { op: 'set' | 'notSet' };

export type Matcher =
  | { type: 'message'; predicate: ValueMatcher }
  | { type: 'field'; key: string; predicate: ValueMatcher }
  | { type: 'logLevel'; predicate: ValueMatcher }
  | { type: 'logType'; value: number }
  | {
      type: 'jsonPath';
      key: string;
      path: JsonPathToken[];
      predicate: ValueMatcher;
    }
  | { type: 'sampled'; rate: number }
  | { type: 'state'; scope: number; key: string; predicate: ValueMatcher }
  | { type: 'and' | 'or'; children: Matcher[] }
  | { type: 'not'; child: Matcher };

export type GeneratedValueReference =
  | { type: 'fixed'; value: string }
  | { type: 'currentField'; key: string }
  | { type: 'savedField'; id: string }
  | { type: 'savedTimestamp'; id: string }
  | { type: 'uuid' };

export interface WorkflowDynamicTag {
  name: string;
  source: 'field' | 'jsonPath' | 'message' | 'state';
  fieldName?: string;
  path?: JsonPathToken[];
  scope?: number;
  key?: string;
}

export type TransitionExtraction =
  | { type: 'field'; id: string; key: string; regexCapture?: string }
  | { type: 'message'; id: string; regexCapture?: string }
  | { type: 'timestamp'; id: string }
  | {
      type: 'sankey';
      id: string;
      source:
        | { type: 'fixed'; value: string }
        | { type: 'field'; key: string; path?: JsonPathToken[] };
      limit: number;
      countsTowardLimit: boolean;
    };
export type GeneratedFieldExpression =
  | { type: 'single'; value: GeneratedValueReference }
  | {
      type: 'subtract' | 'add' | 'multiply' | 'divide';
      lhs: GeneratedValueReference;
      rhs: GeneratedValueReference;
    };

export type WorkflowAction =
  | { type: 'startTracing' }
  | { type: 'runCommand'; selector: BrowserCommandSelector; token?: string }
  | {
      type: 'capture';
      id?: string;
      streamMaxLogs?: number | null;
      bufferIds?: string[];
      streamDestinationIds?: string[];
    }
  | {
      type: 'stream';
      sourceBufferIds?: string[];
      destinationBufferIds?: string[];
    }
  | {
      type: 'metric';
      name: string;
      value: number;
      kind?: 'counter' | 'histogram';
      tags?: Record<string, string>;
      dynamicTags?: WorkflowDynamicTag[];
      multiTag?: {
        scope: number;
        keyTagName: string;
        valueTagName: string;
        keyRegex?: string;
        valueRegex?: string;
      };
      valueField?: string;
      valuePath?: JsonPathToken[];
    }
  | {
      type: 'sankey';
      id: string;
      tags?: Record<string, string>;
      dynamicTags?: WorkflowDynamicTag[];
    }
  | {
      type: 'generatedLog';
      id?: string;
      message: string;
      fields?: Record<string, FieldValue>;
      generatedFields?: Array<{
        name: string;
        expression: GeneratedFieldExpression;
      }>;
      logType?: number;
    };

export interface WorkflowTransition {
  to: string;
  matcher?: Matcher;
  onNewSession?: boolean;
  stateChange?: {
    scope: number;
    key: string;
    previous?: ValueMatcher;
    next: ValueMatcher;
    extra?: Matcher;
  };
  commandMatch?: {
    selector: BrowserCommandSelector;
    minimumExecutionIntervalMs: number;
    outcomeMatcher?: Matcher;
  };
  count?: number;
  actions?: WorkflowAction[];
  extractions?: TransitionExtraction[];
}

export interface WorkflowState {
  id: string;
  transitions: WorkflowTransition[];
  timeout?: { to: string; durationMs: number; actions?: WorkflowAction[] };
}
export interface WorkflowDefinition {
  id: string;
  states: WorkflowState[];
  execution: 'exclusive' | 'parallel';
  maxActiveRuns?: number;
  maxMatchedLogs?: number;
  maxDurationMs?: number;
}

interface Run {
  tracingActive?: boolean;
  states: string[];
  deadlines: Array<number | null>;
  counts: number[][];
  savedFields?: Record<string, string>[];
  savedTimestamps?: Record<string, number>[];
  sankeyStates?: Record<string, SankeyState>[];
  pendingCommands?: Array<{
    transitionIndex: number;
    token: string;
    startedAtMs: number;
    details: string;
  } | null>;
  startedAtMs: number;
  firstProgressAtMs?: number;
  matchedLogs: number;
}
interface SankeyState {
  nodes: Array<{ value: string; countsTowardLimit: boolean }>;
  isTrimmed: boolean;
}

function cloneSankeyStates(
  states: Record<string, SankeyState>,
): Record<string, SankeyState> {
  return Object.fromEntries(
    Object.entries(states).map(([id, state]) => [
      id,
      {
        nodes: state.nodes.map((node) => ({ ...node })),
        isTrimmed: state.isTrimmed,
      },
    ]),
  );
}
interface StreamingRun {
  workflowId: string;
  actionId: string;
  sessionId: string;
  remaining?: number;
  tracingLease?: boolean;
  sourceBufferIds?: string[];
  destinationBufferIds?: string[];
}
export interface WorkflowSnapshot {
  version: 1;
  sessionId?: string;
  pendingSessionStart?: boolean;
  state?: Array<[string, string]>;
  configurationSignature: string;
  runs: Array<[string, Run[]]>;
  streams?: StreamingRun[];
  commandCooldowns?: Array<[string, number]>;
}
export interface WorkflowEffect {
  workflowId: string;
  action: WorkflowAction;
  trigger: BrowserLog;
  savedFields?: Record<string, string>;
  savedTimestamps?: Record<string, number>;
  tracingLease?: boolean;
  sankeyPath?: { nodes: string[]; isTrimmed: boolean };
}

function* compare(
  candidate: FieldValue | undefined,
  predicate: ValueMatcher,
  savedFields: Readonly<Record<string, string>> = {},
): RegexEvaluation<boolean> {
  if (predicate.op === 'regex')
    return (
      typeof candidate === 'string' &&
      (yield* regexTest(predicate.value, candidate))
    );
  if (predicate.op === 'set')
    return candidate !== undefined && candidate !== null;
  if (predicate.op === 'notSet')
    return candidate === undefined || candidate === null;
  if (!('value' in predicate) && !('savedFieldId' in predicate)) return false;
  let expected: FieldValue | undefined =
    typeof predicate.savedFieldId === 'string'
      ? savedFields[predicate.savedFieldId]
      : predicate.value;
  if (
    typeof predicate.savedFieldId === 'string' &&
    (predicate.kind === 'int' || predicate.kind === 'double') &&
    expected !== undefined
  ) {
    const parsed = numericField(expected, predicate.kind);
    if (
      parsed === undefined ||
      (predicate.kind === 'int' &&
        (typeof expected !== 'string' ||
          !/^[+-]?\d+$/.test(expected) ||
          Number(expected) < -2147483648 ||
          Number(expected) > 2147483647))
    )
      return false;
    expected = parsed;
  }
  if (candidate === undefined || candidate === null || expected === null)
    return false;
  if (expected === undefined) return false;
  if (predicate.kind === 'version') {
    if (typeof expected !== 'string') return false;
    const order = compareVersions(String(candidate), expected);
    switch (predicate.op) {
      case 'equals':
        return order === 0;
      case 'notEquals':
        return order !== 0;
      case 'lessThan':
        return order < 0;
      case 'lessThanOrEqual':
        return order <= 0;
      case 'greaterThan':
        return order > 0;
      case 'greaterThanOrEqual':
        return order >= 0;
    }
  }
  if (predicate.kind) {
    if (typeof expected !== 'number') return false;
    const parsed = numericField(candidate, predicate.kind);
    if (parsed === undefined) return false;
    if (predicate.kind === 'double') {
      if (predicate.op === 'equals')
        return (
          (Number.isNaN(parsed) && Number.isNaN(expected)) ||
          Math.abs(parsed - expected) < Number.EPSILON
        );
      if (predicate.op === 'notEquals')
        return !(
          (Number.isNaN(parsed) && Number.isNaN(expected)) ||
          Math.abs(parsed - expected) < Number.EPSILON
        );
    }
    candidate = parsed;
  }
  if (typeof candidate !== typeof expected) return false;
  switch (predicate.op) {
    case 'equals':
      return candidate === expected;
    case 'notEquals':
      return candidate !== expected;
    case 'lessThan':
      return typeof candidate === 'number' && typeof expected === 'number'
        ? candidate < expected
        : String(candidate) < String(expected);
    case 'lessThanOrEqual':
      return typeof candidate === 'number' && typeof expected === 'number'
        ? candidate <= expected
        : String(candidate) <= String(expected);
    case 'greaterThan':
      return typeof candidate === 'number' && typeof expected === 'number'
        ? candidate > expected
        : String(candidate) > String(expected);
    case 'greaterThanOrEqual':
      return typeof candidate === 'number' && typeof expected === 'number'
        ? candidate >= expected
        : String(candidate) >= String(expected);
  }
}

function* compareStateValue(
  candidate: string | undefined,
  predicate: ValueMatcher,
  savedFields: Readonly<Record<string, string>>,
): RegexEvaluation<boolean> {
  if (
    'kind' in predicate &&
    predicate.kind === 'int' &&
    candidate !== undefined &&
    (!/^[+-]?\d+$/.test(candidate) ||
      Number(candidate) < -2147483648 ||
      Number(candidate) > 2147483647)
  )
    return false;
  return yield* compare(candidate, predicate, savedFields);
}

/** Rust parses string DataValues as f64 and casts them to i32 for int rules. */
function numericField(
  value: FieldValue,
  kind: 'int' | 'double',
): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  let parsed: number;
  if (typeof value === 'string') {
    // Number() accepts empty/whitespace and hex strings that Rust's f64 parser rejects.
    if (/^[+-]?nan$/i.test(value)) parsed = NaN;
    else if (/^[+-]?(?:inf|infinity)$/i.test(value))
      parsed = value.startsWith('-') ? -Infinity : Infinity;
    else if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value))
      parsed = Number(value);
    else return undefined;
  } else {
    parsed = value;
  }
  if (kind === 'double') return parsed;
  if (typeof value === 'number' && Number.isInteger(value)) {
    if (value < -2147483648 || value > 2147483647) return undefined;
    return value;
  }
  if (Number.isNaN(parsed)) return 0;
  return Math.max(-2147483648, Math.min(2147483647, Math.trunc(parsed)));
}

const SAMPLE_DENOMINATOR = 1_000_000;

function randomSampleRoll(): number {
  return Math.floor(Math.random() * SAMPLE_DENOMINATOR);
}

export function matches(
  log: BrowserLog,
  matcher: Matcher,
  sampledRoll = randomSampleRoll(),
  state: ReadonlyMap<string, string> = new Map(),
  savedFields: Readonly<Record<string, string>> = {},
): boolean {
  return finishRegex(
    evaluateMatcher(log, matcher, sampledRoll, state, savedFields),
  );
}

export function* evaluateMatcher(
  log: BrowserLog,
  matcher: Matcher,
  sampledRoll = randomSampleRoll(),
  state: ReadonlyMap<string, string> = new Map(),
  savedFields: Readonly<Record<string, string>> = {},
): RegexEvaluation<boolean> {
  switch (matcher.type) {
    case 'message':
      return yield* compare(log.message, matcher.predicate, savedFields);
    case 'field':
      return yield* compare(
        matchableField(log, matcher.key),
        matcher.predicate,
        savedFields,
      );
    case 'logLevel':
      return yield* compare(
        LOG_LEVEL_VALUES[log.level],
        matcher.predicate,
        savedFields,
      );
    case 'logType':
      return (log.logType ?? LogType.NORMAL) === matcher.value;
    case 'jsonPath': {
      const field = matchableField(log, matcher.key);
      return (
        field !== undefined &&
        (yield* compare(
          resolveStructuredJsonPath(field, matcher.path),
          matcher.predicate,
          savedFields,
        ))
      );
    }
    case 'sampled':
      return (
        matcher.rate >= SAMPLE_DENOMINATOR ||
        (matcher.rate > 0 && sampledRoll < matcher.rate)
      );
    case 'state': {
      const value = state.get(`${matcher.scope}:${matcher.key}`);
      return yield* compareStateValue(value, matcher.predicate, savedFields);
    }
    case 'and':
      for (const child of matcher.children)
        if (
          !(yield* evaluateMatcher(log, child, sampledRoll, state, savedFields))
        )
          return false;
      return true;
    case 'or':
      for (const child of matcher.children)
        if (yield* evaluateMatcher(log, child, sampledRoll, state, savedFields))
          return true;
      return false;
    case 'not':
      return !(yield* evaluateMatcher(
        log,
        matcher.child,
        sampledRoll,
        state,
        savedFields,
      ));
  }
}

type WorkflowEventKind =
  | 'sessionStart'
  | 'log'
  | 'stateChange'
  | 'commandStart'
  | 'commandCompletion'
  | 'commandCancelled';

type WorkflowStateChange = {
  scope: number;
  key: string;
  previous?: string;
  next?: string;
};

type TransitionObserver = (
  workflowId: string,
  stateId: string,
  transition: number | 'timeout',
  timestampMs: number,
) => void;

/** A deliberately strict development subset. Unsupported server workflows are rejected. */
export class WorkflowEngine {
  hasCaptureActions = false;
  private readonly definitions = new Map<string, WorkflowDefinition>();
  private readonly runs = new Map<string, Run[]>();
  private streams: StreamingRun[] = [];
  private sessionId?: string;
  private pendingSessionStart = false;
  private readonly state = new Map<string, string>();
  private readonly commandCooldowns = new Map<string, number>();

  constructor(
    private readonly sampleRoll: () => number = randomSampleRoll,
    private readonly onTransition?: TransitionObserver,
    private readonly onRegexFailure?: (
      error: RegexEvaluationError,
      workflowId: string,
    ) => void,
  ) {}

  setState(scope: number, key: string, value: string | undefined): void {
    if (!isSupportedStateScope(scope))
      throw new Error('unsupported state scope');
    const id = `${scope}:${key}`;
    if (value === undefined) this.state.delete(id);
    else this.state.set(id, value);
  }

  getState(scope: number, key: string): string | undefined {
    return this.state.get(`${scope}:${key}`);
  }

  stateSnapshot(): ReadonlyMap<string, string> {
    return new Map(this.state);
  }

  stateEntries(scope: number): Array<[string, string]> {
    const prefix = `${scope}:`;
    return [...this.state.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(
        ([key, value]) => [key.slice(prefix.length), value] as [string, string],
      )
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  }

  executionOf(workflowId: string): 'exclusive' | 'parallel' | undefined {
    return this.definitions.get(workflowId)?.execution;
  }

  private configurationSignature(): string {
    return JSON.stringify(
      [...this.definitions].sort(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0,
      ),
    );
  }

  snapshot(): WorkflowSnapshot {
    return {
      version: 1,
      sessionId: this.sessionId,
      pendingSessionStart: this.pendingSessionStart,
      state: [...this.state],
      commandCooldowns: [...this.commandCooldowns],
      configurationSignature: this.configurationSignature(),
      runs: [...this.runs].map(([id, runs]) => [
        id,
        runs.map((run) => ({
          ...run,
          states: [...run.states],
          deadlines: [...run.deadlines],
          counts: run.counts.map((counts) => [...counts]),
          savedFields: run.savedFields?.map((fields) => ({ ...fields })),
          savedTimestamps: run.savedTimestamps?.map((timestamps) => ({
            ...timestamps,
          })),
          sankeyStates: run.sankeyStates?.map(cloneSankeyStates),
          pendingCommands: run.pendingCommands?.map((pending) =>
            pending ? { ...pending } : null,
          ),
        })),
      ]),
      streams: this.streams.map((stream) => ({
        ...stream,
        sourceBufferIds: stream.sourceBufferIds?.slice(),
        destinationBufferIds: stream.destinationBufferIds?.slice(),
      })),
    };
  }

  /** Ignore stale or malformed checkpoints rather than applying them to a different graph. */
  restore(snapshot: WorkflowSnapshot, expectedSessionId?: string): boolean {
    if (
      snapshot.version !== 1 ||
      snapshot.configurationSignature !== this.configurationSignature() ||
      (expectedSessionId !== undefined &&
        snapshot.sessionId !== expectedSessionId) ||
      (snapshot.pendingSessionStart !== undefined &&
        typeof snapshot.pendingSessionStart !== 'boolean') ||
      (snapshot.state !== undefined &&
        (!Array.isArray(snapshot.state) ||
          snapshot.state.some(
            (entry) =>
              !Array.isArray(entry) ||
              entry.length !== 2 ||
              entry.some((value) => typeof value !== 'string') ||
              !isStateKey(entry[0]),
          ))) ||
      (snapshot.commandCooldowns !== undefined &&
        (!Array.isArray(snapshot.commandCooldowns) ||
          snapshot.commandCooldowns.some(
            (entry) =>
              !Array.isArray(entry) ||
              entry.length !== 2 ||
              typeof entry[0] !== 'string' ||
              !Number.isFinite(entry[1]),
          ))) ||
      !Array.isArray(snapshot.runs) ||
      (snapshot.streams !== undefined &&
        (!Array.isArray(snapshot.streams) ||
          snapshot.streams.some(
            (stream) =>
              typeof stream.workflowId !== 'string' ||
              typeof stream.actionId !== 'string' ||
              typeof stream.sessionId !== 'string' ||
              (stream.remaining !== undefined &&
                (!Number.isSafeInteger(stream.remaining) ||
                  stream.remaining < 0 ||
                  (stream.remaining === 0 && !stream.tracingLease))) ||
              (stream.tracingLease !== undefined &&
                typeof stream.tracingLease !== 'boolean') ||
              (stream.sourceBufferIds !== undefined &&
                (!Array.isArray(stream.sourceBufferIds) ||
                  stream.sourceBufferIds.some(
                    (id) => typeof id !== 'string',
                  ))) ||
              (stream.destinationBufferIds !== undefined &&
                (!Array.isArray(stream.destinationBufferIds) ||
                  stream.destinationBufferIds.some(
                    (id) => typeof id !== 'string',
                  ))),
          )))
    )
      return false;
    const next = new Map<string, Run[]>();
    for (const [id, runs] of snapshot.runs) {
      const definition = this.definitions.get(id);
      if (!definition || !Array.isArray(runs)) return false;
      const stateIds = new Set(definition.states.map((state) => state.id));
      if (
        runs.some(
          (run) =>
            !Array.isArray(run.states) ||
            !run.states.length ||
            !Array.isArray(run.deadlines) ||
            run.deadlines.length !== run.states.length ||
            !Array.isArray(run.counts) ||
            run.counts.length !== run.states.length ||
            (run.savedFields !== undefined &&
              (!Array.isArray(run.savedFields) ||
                run.savedFields.length !== run.states.length ||
                run.savedFields.some(
                  (fields) =>
                    !fields ||
                    typeof fields !== 'object' ||
                    Object.values(fields).some(
                      (value) => typeof value !== 'string',
                    ),
                ))) ||
            (run.savedTimestamps !== undefined &&
              (!Array.isArray(run.savedTimestamps) ||
                run.savedTimestamps.length !== run.states.length ||
                run.savedTimestamps.some(
                  (timestamps) =>
                    !timestamps ||
                    typeof timestamps !== 'object' ||
                    Object.values(timestamps).some(
                      (value) => !Number.isFinite(value),
                    ),
                ))) ||
            (run.sankeyStates !== undefined &&
              (!Array.isArray(run.sankeyStates) ||
                run.sankeyStates.length !== run.states.length ||
                run.sankeyStates.some((states) =>
                  Object.values(states).some(
                    (state) =>
                      !Array.isArray(state.nodes) ||
                      typeof state.isTrimmed !== 'boolean' ||
                      state.nodes.some(
                        (node) =>
                          typeof node.value !== 'string' ||
                          typeof node.countsTowardLimit !== 'boolean',
                      ),
                  ),
                ))) ||
            (run.pendingCommands !== undefined &&
              (!Array.isArray(run.pendingCommands) ||
                run.pendingCommands.length !== run.states.length ||
                run.pendingCommands.some(
                  (pending) =>
                    pending !== null &&
                    (typeof pending?.token !== 'string' ||
                      !Number.isInteger(pending.transitionIndex) ||
                      !Number.isFinite(pending.startedAtMs) ||
                      typeof pending.details !== 'string'),
                ))) ||
            run.counts.some((counts, index) => {
              const state = definition.states.find(
                (item) => item.id === run.states[index],
              );
              return (
                !state ||
                !Array.isArray(counts) ||
                counts.length !== state.transitions.length ||
                counts.some(
                  (count) => !Number.isSafeInteger(count) || count < 0,
                )
              );
            }) ||
            run.deadlines.some((deadline, index) =>
              deadline === null
                ? definition.states.find(
                    (state) => state.id === run.states[index],
                  )?.timeout !== undefined &&
                  !(
                    index === 0 && run.states[index] === definition.states[0].id
                  )
                : !Number.isFinite(deadline),
            ) ||
            run.states.some((state) => !stateIds.has(state)) ||
            !Number.isFinite(run.startedAtMs) ||
            (run.firstProgressAtMs !== undefined &&
              !Number.isFinite(run.firstProgressAtMs)) ||
            !Number.isSafeInteger(run.matchedLogs) ||
            (run.tracingActive !== undefined &&
              typeof run.tracingActive !== 'boolean'),
        )
      )
        return false;
      next.set(
        id,
        runs.map((run) => ({
          ...run,
          states: [...run.states],
          deadlines: [...run.deadlines],
          counts: run.counts.map((counts) => [...counts]),
          savedFields: run.savedFields?.map((fields) => ({ ...fields })),
          savedTimestamps: run.savedTimestamps?.map((timestamps) => ({
            ...timestamps,
          })),
          sankeyStates: run.sankeyStates?.map(cloneSankeyStates),
          pendingCommands: run.pendingCommands?.map((pending) =>
            pending ? { ...pending } : null,
          ),
        })),
      );
    }
    this.runs.clear();
    for (const [id, runs] of next) this.runs.set(id, runs);
    this.streams = (snapshot.streams ?? []).map((stream) => ({
      ...stream,
      sourceBufferIds: stream.sourceBufferIds?.slice(),
      destinationBufferIds: stream.destinationBufferIds?.slice(),
    }));
    this.sessionId = snapshot.sessionId;
    this.pendingSessionStart = snapshot.pendingSessionStart ?? false;
    this.state.clear();
    for (const [key, value] of snapshot.state ?? []) this.state.set(key, value);
    this.commandCooldowns.clear();
    for (const [key, value] of snapshot.commandCooldowns ?? [])
      this.commandCooldowns.set(key, value);
    return true;
  }

  configure(definitions: WorkflowDefinition[]): void {
    const next = new Map<string, WorkflowDefinition>();
    for (const definition of definitions) {
      if (
        !definition.id ||
        next.has(definition.id) ||
        !definition.states.length ||
        definition.states.some((state) => !state.id)
      )
        throw new Error('invalid workflow');
      const names = new Set(definition.states.map((state) => state.id));
      if (
        names.size !== definition.states.length ||
        definition.states.some(
          (state) =>
            state.transitions.some(
              (t) =>
                !names.has(t.to) ||
                Number(t.onNewSession === true) +
                  Number(t.matcher !== undefined) +
                  Number(t.stateChange !== undefined) +
                  Number(t.commandMatch !== undefined) !==
                  1 ||
                (t.onNewSession === true && t.count !== undefined) ||
                (t.stateChange !== undefined && t.count !== undefined) ||
                (t.commandMatch !== undefined && t.count !== undefined) ||
                (t.count !== undefined &&
                  (!Number.isSafeInteger(t.count) || t.count <= 0)),
            ) ||
            (state.timeout !== undefined &&
              (!names.has(state.timeout.to) ||
                !Number.isSafeInteger(state.timeout.durationMs) ||
                state.timeout.durationMs < 0)),
        )
      ) {
        throw new Error(`invalid workflow graph: ${definition.id}`);
      }
      next.set(definition.id, definition);
    }
    for (const [id, previous] of this.definitions)
      if (
        !next.has(id) ||
        JSON.stringify(previous) !== JSON.stringify(next.get(id))
      ) {
        this.runs.delete(id);
        for (const key of this.commandCooldowns.keys())
          if (key.startsWith(`${id.length}:${id}:`))
            this.commandCooldowns.delete(key);
      }
    this.definitions.clear();
    for (const [id, definition] of next) this.definitions.set(id, definition);
    this.hasCaptureActions = definitions.some(({ states }) =>
      states.some(
        ({ transitions, timeout }) =>
          timeout?.actions?.some((action) => action.type === 'capture') ||
          transitions.some(({ actions }) =>
            actions?.some((action) => action.type === 'capture'),
          ),
      ),
    );
  }

  /** True while a workflow run or its terminating streaming capture holds a trace lease. */
  isTracingActive(): boolean {
    return (
      [...this.runs.values()].some((runs) =>
        runs.some((run) => run.tracingActive),
      ) || this.streams.some((stream) => stream.tracingLease)
    );
  }

  hasActiveStreams(): boolean {
    return this.streams.length > 0;
  }

  pendingCommandTokens(): Array<{
    token: string;
    startedAtMs: number;
    details: string;
  }> {
    return [...this.runs.values()].flatMap((runs) =>
      runs.flatMap((run) =>
        (run.pendingCommands ?? []).flatMap((pending) =>
          pending
            ? [
                {
                  token: pending.token,
                  startedAtMs: pending.startedAtMs,
                  details: pending.details,
                },
              ]
            : [],
        ),
      ),
    );
  }

  cancelPendingCommand(token: string): boolean {
    for (const [id, runs] of this.runs) {
      for (const run of runs) {
        const index = run.pendingCommands?.findIndex(
          (pending) => pending?.token === token,
        );
        if (index === undefined || index < 0) continue;
        run.states.splice(index, 1);
        run.deadlines.splice(index, 1);
        run.counts.splice(index, 1);
        run.savedFields?.splice(index, 1);
        run.savedTimestamps?.splice(index, 1);
        run.sankeyStates?.splice(index, 1);
        run.pendingCommands?.splice(index, 1);
        this.runs.set(
          id,
          runs.filter((candidate) => candidate.states.length > 0),
        );
        return true;
      }
    }
    return false;
  }

  startRemoteStream(
    id: string,
    sessionId: string,
    sourceBufferIds: string[],
    destinationBufferIds: string[],
    remaining?: number,
  ): void {
    if (this.sessionId !== sessionId) {
      this.runs.clear();
      this.streams = [];
      this.sessionId = sessionId;
      this.pendingSessionStart = true;
    }
    this.streams.push({
      workflowId: '',
      actionId: id,
      sessionId,
      sourceBufferIds: [...sourceBufferIds],
      destinationBufferIds: [...destinationBufferIds],
      remaining,
    });
  }

  process(
    log: BrowserLog,
    processingNowMs = log.timestampMs,
  ): WorkflowEffect[] {
    return finishRegex(this.evaluateLog(log, processingNowMs));
  }

  *evaluateLog(
    log: BrowserLog,
    processingNowMs = log.timestampMs,
  ): RegexEvaluation<WorkflowEffect[]> {
    // Native rolls once per event, sharing the decision across workflows and branches.
    const sampledRoll = this.sampleRoll();
    const newSession = this.sessionId !== log.sessionId;
    if (newSession) {
      this.runs.clear();
      this.streams = [];
      this.sessionId = log.sessionId;
    }
    const sessionStart = newSession || this.pendingSessionStart;
    this.pendingSessionStart = false;
    return [
      ...(sessionStart
        ? yield* this.processEvent(
            log,
            sampledRoll,
            'sessionStart',
            processingNowMs,
          )
        : []),
      ...(yield* this.processEvent(log, sampledRoll, 'log', processingNowMs)),
    ];
  }

  processCommandTelemetry(
    log: BrowserLog,
    phase: 'start' | 'completion' | 'cancelled',
    token: string,
    processingNowMs = log.timestampMs,
  ): WorkflowEffect[] {
    return finishRegex(
      this.evaluateCommandTelemetry(log, phase, token, processingNowMs),
    );
  }

  *evaluateCommandTelemetry(
    log: BrowserLog,
    phase: 'start' | 'completion' | 'cancelled',
    token: string,
    processingNowMs = log.timestampMs,
  ): RegexEvaluation<WorkflowEffect[]> {
    if (this.sessionId !== log.sessionId) return [];
    if (phase === 'cancelled') this.cancelPendingCommand(token);
    return yield* this.processEvent(
      log,
      this.sampleRoll(),
      phase === 'start'
        ? 'commandStart'
        : phase === 'completion'
          ? 'commandCompletion'
          : 'commandCancelled',
      processingNowMs,
      undefined,
      token,
    );
  }

  processStateChange(
    scope: number,
    key: string,
    value: string | undefined,
    trigger: BrowserLog,
    processingNowMs = trigger.timestampMs,
  ): WorkflowEffect[] {
    return finishRegex(
      this.evaluateStateChange(scope, key, value, trigger, processingNowMs),
    );
  }

  *evaluateStateChange(
    scope: number,
    key: string,
    value: string | undefined,
    trigger: BrowserLog,
    processingNowMs = trigger.timestampMs,
  ): RegexEvaluation<WorkflowEffect[]> {
    const previous = this.getState(scope, key);
    if (previous === value) return [];
    this.setState(scope, key, value);
    if (this.sessionId !== trigger.sessionId) {
      this.runs.clear();
      this.streams = [];
      this.sessionId = trigger.sessionId;
      this.pendingSessionStart = true;
    }
    return yield* this.processEvent(
      trigger,
      this.sampleRoll(),
      'stateChange',
      processingNowMs,
      { scope, key, previous, next: value },
    );
  }

  private *processEvent(
    log: BrowserLog,
    sampledRoll: number,
    kind: WorkflowEventKind,
    processingNowMs: number,
    change?: WorkflowStateChange,
    commandToken?: string,
  ): RegexEvaluation<WorkflowEffect[]> {
    const effects: WorkflowEffect[] = [];
    const continuing: StreamingRun[] = [];
    for (const stream of kind === 'log' ||
    kind === 'commandStart' ||
    kind === 'commandCompletion' ||
    kind === 'commandCancelled'
      ? this.streams
      : []) {
      if (stream.sessionId !== log.sessionId) continue;
      if (stream.remaining === 0) continue;
      if (
        stream.sourceBufferIds?.length &&
        !log.bufferIds?.some((id) => stream.sourceBufferIds?.includes(id))
      ) {
        continuing.push(stream);
        continue;
      }
      effects.push({
        workflowId: stream.workflowId,
        action: {
          type: 'stream',
          sourceBufferIds: stream.sourceBufferIds,
          destinationBufferIds: stream.destinationBufferIds,
        },
        trigger: log,
      });
      if (
        stream.remaining === undefined ||
        stream.remaining > 1 ||
        stream.tracingLease
      )
        continuing.push({
          ...stream,
          remaining:
            stream.remaining === undefined ? undefined : stream.remaining - 1,
        });
    }
    if (
      kind === 'log' ||
      kind === 'commandStart' ||
      kind === 'commandCompletion' ||
      kind === 'commandCancelled'
    )
      this.streams = continuing;
    for (const definition of this.definitions.values()) {
      if (
        kind === 'sessionStart' &&
        !definition.states[0].transitions.some((item) => item.onNewSession)
      )
        continue;
      try {
        effects.push(
          ...(yield* this.evaluateDefinition(
            definition,
            log,
            sampledRoll,
            kind,
            processingNowMs,
            change,
            commandToken,
          )),
        );
      } catch (error) {
        if (!(error instanceof RegexEvaluationError)) throw error;
        this.onRegexFailure?.(error, definition.id);
      }
    }
    for (const effect of effects) {
      if (effect.action.type !== 'capture') continue;
      const max = effect.action.streamMaxLogs;
      if (max === undefined || (max !== null && max <= 0)) continue;
      const actionId = effect.action.id ?? '';
      if (
        this.streams.some(
          (stream) =>
            stream.workflowId === effect.workflowId &&
            stream.actionId === actionId &&
            stream.sessionId === log.sessionId,
        )
      )
        continue;
      this.streams.push({
        workflowId: effect.workflowId,
        actionId,
        sessionId: log.sessionId,
        remaining: max ?? undefined,
        tracingLease: effect.tracingLease,
        sourceBufferIds: effect.action.bufferIds?.slice(),
        destinationBufferIds: effect.action.streamDestinationIds?.slice(),
      });
    }
    return effects;
  }

  private *evaluateDefinition(
    definition: WorkflowDefinition,
    log: BrowserLog,
    sampledRoll: number,
    kind: WorkflowEventKind,
    processingNowMs: number,
    change?: WorkflowStateChange,
    commandToken?: string,
  ): RegexEvaluation<WorkflowEffect[]> {
    const effects: WorkflowEffect[] = [];
    const cooldowns = new Map<string, number>();
    const observations: Parameters<TransitionObserver>[] = [];
    let active = this.runs.get(definition.id) ?? [];
    const initial = definition.states[0];
    if (
      !active.some((run) =>
        run.states.some(
          (state, index) =>
            state === initial.id &&
            run.deadlines[index] === null &&
            run.counts[index].every((count) => count === 0),
        ),
      )
    ) {
      const armInitial =
        definition.execution === 'parallel' || active.length === 0;
      active = [
        {
          states: [initial.id],
          deadlines: [
            armInitial && initial.timeout
              ? processingNowMs + initial.timeout.durationMs
              : null,
          ],
          counts: [initial.transitions.map(() => 0)],
          savedFields: [{}],
          savedTimestamps: [{}],
          sankeyStates: [{}],
          pendingCommands: [null],
          startedAtMs: log.timestampMs,
          matchedLogs: 0,
        },
        ...active,
      ];
    }
    const nextRuns: Run[] = [];
    const orderedRuns =
      definition.execution === 'exclusive' ? [...active].reverse() : active;
    let activeProgressed = false;
    let replacementSignature: Record<string, string> | undefined;
    let replaced = false;
    for (const run of orderedRuns) {
      if (replacementSignature && !replaced) {
        const original = run.savedFields?.[0] ?? {};
        if (
          Object.entries(replacementSignature).every(
            ([id, value]) => original[id] === value,
          )
        ) {
          replaced = true;
          // Native replaces the matching run in place. Keep the progressed
          // initial run at that position rather than at the front.
          const replacement = nextRuns.shift();
          if (replacement) nextRuns.push(replacement);
          continue;
        }
      }
      // Rust's exclusive evaluator treats index zero as the dormant initial
      // run even when an older active run loops back to the initial state.
      // State equality alone would process the same log through both runs.
      const isInitial =
        definition.execution === 'exclusive'
          ? run === active[0]
          : run.states.some(
              (state, index) =>
                state === initial.id &&
                run.deadlines[index] === null &&
                run.counts[index].every((count) => count === 0),
            );
      if (
        definition.execution === 'exclusive' &&
        isInitial &&
        activeProgressed
      ) {
        nextRuns.push(run);
        continue;
      }
      if (
        definition.maxDurationMs !== undefined &&
        run.firstProgressAtMs !== undefined &&
        log.timestampMs - run.firstProgressAtMs > definition.maxDurationMs
      )
        continue;
      const states: string[] = [];
      const deadlines: Array<number | null> = [];
      const counts: number[][] = [];
      const savedFields: Record<string, string>[] = [];
      const savedTimestamps: Record<string, number>[] = [];
      const sankeyStates: Record<string, SankeyState>[] = [];
      const pendingCommands: NonNullable<Run['pendingCommands']> = [];
      const runEffects: WorkflowEffect[] = [];
      let matchedLogs = run.matchedLogs;
      let progressed = false;
      let transitioned = false;
      let commandStarted = false;
      let tracingActive = run.tracingActive ?? false;
      const initialCandidate =
        definition.execution === 'parallel' &&
        run.firstProgressAtMs === undefined &&
        run.states.length === 1 &&
        run.states[0] === initial.id;
      for (const [index, stateId] of run.states.entries()) {
        const state = definition.states.find((item) => item.id === stateId);
        if (!state) continue;
        const stateCounts = [...run.counts[index]];
        const fieldsAtState = run.savedFields?.[index] ?? {};
        const timestampsAtState = run.savedTimestamps?.[index] ?? {};
        const sankeyAtState = run.sankeyStates?.[index] ?? {};
        const pendingAtState = run.pendingCommands?.[index] ?? null;
        let nextPending = pendingAtState;
        let abandonState = false;
        const transitions: WorkflowTransition[] = [];
        for (const [transitionIndex, item] of state.transitions.entries()) {
          if (
            pendingAtState &&
            transitionIndex !== pendingAtState.transitionIndex
          )
            continue;
          let didMatch = false;
          if (kind === 'sessionStart') didMatch = item.onNewSession === true;
          else if (
            (kind === 'log' ||
              kind === 'commandStart' ||
              kind === 'commandCompletion' ||
              kind === 'commandCancelled') &&
            item.matcher &&
            !pendingAtState
          )
            didMatch = yield* evaluateMatcher(
              log,
              item.matcher,
              sampledRoll,
              this.state,
              fieldsAtState,
            );
          else if (item.commandMatch) {
            if (pendingAtState) {
              if (
                kind !== 'commandCompletion' ||
                commandToken !== pendingAtState.token
              )
                continue;
              if (
                item.commandMatch.outcomeMatcher &&
                !(yield* evaluateMatcher(
                  log,
                  item.commandMatch.outcomeMatcher,
                  sampledRoll,
                  this.state,
                  fieldsAtState,
                ))
              ) {
                abandonState = true;
                continue;
              }
              didMatch = true;
              nextPending = null;
            } else if (kind === 'log') {
              const cooldownKey = `${definition.id.length}:${definition.id}:${state.id.length}:${state.id}:${transitionIndex}`;
              const last =
                cooldowns.get(cooldownKey) ??
                this.commandCooldowns.get(cooldownKey);
              if (
                last === undefined ||
                processingNowMs - last >=
                  item.commandMatch.minimumExecutionIntervalMs
              ) {
                const token = crypto.randomUUID();
                cooldowns.set(cooldownKey, processingNowMs);
                nextPending = {
                  transitionIndex,
                  token,
                  startedAtMs: processingNowMs,
                  details: JSON.stringify({
                    key: item.commandMatch.selector.key,
                    args: item.commandMatch.selector.arguments,
                  }),
                };
                commandStarted = true;
                progressed = true;
                runEffects.push({
                  workflowId: definition.id,
                  action: {
                    type: 'runCommand',
                    selector: item.commandMatch.selector,
                    token,
                  },
                  trigger: log,
                });
              }
              continue;
            }
          } else if (kind === 'stateChange' && item.stateChange && change) {
            const rule = item.stateChange;
            didMatch =
              rule.scope === change.scope &&
              rule.key === change.key &&
              (rule.previous === undefined ||
                (yield* compareStateValue(
                  change.previous,
                  rule.previous,
                  fieldsAtState,
                ))) &&
              (yield* compareStateValue(
                change.next,
                rule.next,
                fieldsAtState,
              )) &&
              (!rule.extra ||
                (yield* evaluateMatcher(
                  { ...log, message: '', level: 'debug' },
                  rule.extra,
                  sampledRoll,
                  this.state,
                  fieldsAtState,
                )));
          }
          if (!didMatch) continue;
          matchedLogs += 1;
          progressed = true;
          stateCounts[transitionIndex] += 1;
          const complete = stateCounts[transitionIndex] === (item.count ?? 1);
          if (complete && this.onTransition)
            observations.push([
              definition.id,
              state.id,
              transitionIndex,
              log.timestampMs,
            ]);
          if (complete) transitions.push(item);
        }
        if (abandonState) continue;
        if (!transitions.length) {
          const timeout = state.timeout;
          const deadline = run.deadlines[index];
          if (timeout && deadline !== null && processingNowMs >= deadline) {
            if (this.onTransition)
              observations.push([
                definition.id,
                state.id,
                'timeout',
                log.timestampMs,
              ]);
            progressed = true;
            transitioned = true;
            const timeoutSankeys = cloneSankeyStates(sankeyAtState);
            for (const action of timeout.actions ?? []) {
              const path =
                action.type === 'sankey'
                  ? timeoutSankeys[action.id]
                  : undefined;
              if (action.type === 'sankey' && !path) continue;
              runEffects.push({
                workflowId: definition.id,
                action,
                trigger: log,
                savedFields: fieldsAtState,
                savedTimestamps: timestampsAtState,
                sankeyPath: path
                  ? {
                      nodes: path.nodes.map((node) => node.value),
                      isTrimmed: path.isTrimmed,
                    }
                  : undefined,
              });
              if (action.type === 'sankey') delete timeoutSankeys[action.id];
            }
            if (
              timeout.actions?.some((action) => action.type === 'startTracing')
            )
              tracingActive = true;
            const destination = definition.states.find(
              (item) => item.id === timeout.to,
            );
            if (
              destination &&
              (destination.transitions.length || destination.timeout)
            ) {
              states.push(destination.id);
              deadlines.push(
                destination.timeout
                  ? processingNowMs + destination.timeout.durationMs
                  : null,
              );
              counts.push(destination.transitions.map(() => 0));
              savedFields.push({ ...fieldsAtState });
              savedTimestamps.push({ ...timestampsAtState });
              sankeyStates.push(timeoutSankeys);
              pendingCommands.push(null);
            }
          } else {
            states.push(stateId);
            deadlines.push(deadline);
            counts.push(stateCounts);
            savedFields.push({ ...fieldsAtState });
            savedTimestamps.push({ ...timestampsAtState });
            sankeyStates.push(cloneSankeyStates(sankeyAtState));
            pendingCommands.push(nextPending);
          }
          continue;
        }
        transitioned = true;
        for (const transition of transitions) {
          const transitionFields = { ...fieldsAtState };
          const transitionTimestamps = { ...timestampsAtState };
          const transitionSankeys = cloneSankeyStates(sankeyAtState);
          for (const extraction of transition.extractions ?? []) {
            if (extraction.type === 'timestamp') {
              transitionTimestamps[extraction.id] = log.timestampMs;
              continue;
            }
            if (extraction.type === 'sankey') {
              const sourceValue =
                extraction.source.type === 'field'
                  ? matchableField(log, extraction.source.key)
                  : undefined;
              const candidate =
                extraction.source.type === 'fixed'
                  ? extraction.source.value
                  : extraction.source.path && sourceValue !== undefined
                    ? resolveStructuredJsonPath(
                        sourceValue,
                        extraction.source.path,
                      )
                    : sourceValue;
              if (
                typeof candidate !== 'string' &&
                typeof candidate !== 'number' &&
                typeof candidate !== 'boolean'
              )
                continue;
              const state = transitionSankeys[extraction.id] ?? {
                nodes: [],
                isTrimmed: false,
              };
              state.nodes.push({
                value: String(candidate),
                countsTowardLimit: extraction.countsTowardLimit,
              });
              if (extraction.limit > 0 && extraction.countsTowardLimit) {
                const counted = state.nodes.filter(
                  (node) => node.countsTowardLimit,
                );
                if (counted.length > extraction.limit) {
                  state.nodes.splice(
                    state.nodes.findIndex((node) => node.countsTowardLimit),
                    1,
                  );
                  state.isTrimmed = true;
                }
              }
              transitionSankeys[extraction.id] = state;
              continue;
            }
            const candidate =
              extraction.type === 'message'
                ? log.message
                : matchableField(log, extraction.key);
            if (
              typeof candidate === 'string' ||
              typeof candidate === 'number' ||
              typeof candidate === 'boolean'
            ) {
              const value = extraction.regexCapture
                ? yield* regexCapture(
                    extraction.regexCapture,
                    String(candidate),
                  )
                : String(candidate);
              if (value !== undefined) transitionFields[extraction.id] = value;
            }
          }
          for (const action of transition.actions ?? []) {
            const path =
              action.type === 'sankey'
                ? transitionSankeys[action.id]
                : undefined;
            if (action.type === 'sankey' && !path) continue;
            runEffects.push({
              workflowId: definition.id,
              action,
              trigger: log,
              savedFields: transitionFields,
              savedTimestamps: transitionTimestamps,
              sankeyPath: path
                ? {
                    nodes: path.nodes.map((node) => node.value),
                    isTrimmed: path.isTrimmed,
                  }
                : undefined,
            });
            if (action.type === 'sankey') delete transitionSankeys[action.id];
          }
          if (
            transition.actions?.some((action) => action.type === 'startTracing')
          )
            tracingActive = true;
          const destination = definition.states.find(
            (item) => item.id === transition.to,
          );
          if (
            destination &&
            (destination.transitions.length || destination.timeout)
          ) {
            states.push(transition.to);
            deadlines.push(
              destination.timeout
                ? processingNowMs + destination.timeout.durationMs
                : null,
            );
            counts.push(destination.transitions.map(() => 0));
            savedFields.push(transitionFields);
            savedTimestamps.push(transitionTimestamps);
            sankeyStates.push(transitionSankeys);
            pendingCommands.push(null);
          }
        }
      }
      if (
        definition.maxMatchedLogs !== undefined &&
        matchedLogs > definition.maxMatchedLogs
      )
        continue;
      if (tracingActive && !states.length)
        for (const effect of runEffects)
          if (
            effect.action.type === 'capture' &&
            effect.action.streamMaxLogs !== undefined
          )
            effect.tracingLease = true;
      effects.push(...runEffects);
      if (definition.execution === 'exclusive' && !isInitial && progressed)
        activeProgressed = true;
      if (definition.execution === 'exclusive' && isInitial && progressed)
        nextRuns.length = 0;
      if (initialCandidate && transitioned && savedFields.length) {
        const signature = savedFields[0];
        if (Object.keys(signature).length) replacementSignature = signature;
      }
      if (states.length)
        nextRuns.push({
          ...run,
          tracingActive,
          states,
          deadlines,
          counts,
          savedFields,
          savedTimestamps,
          sankeyStates,
          pendingCommands,
          matchedLogs,
          firstProgressAtMs:
            run.firstProgressAtMs ??
            (transitioned || commandStarted ? log.timestampMs : undefined),
        });
    }
    this.runs.set(
      definition.id,
      definition.execution === 'exclusive'
        ? nextRuns.reverse()
        : nextRuns.slice(0, definition.maxActiveRuns || 10),
    );
    const remaining = this.runs.get(definition.id);
    if (
      definition.execution === 'exclusive' &&
      remaining?.length === 1 &&
      initial.timeout
    ) {
      const run = remaining[0];
      if (
        run.states.length === 1 &&
        run.states[0] === initial.id &&
        run.deadlines[0] === null
      )
        run.deadlines[0] = processingNowMs + initial.timeout.durationMs;
    }
    for (const [key, timestamp] of cooldowns)
      this.commandCooldowns.set(key, timestamp);
    for (const observation of observations) this.onTransition?.(...observation);
    return effects;
  }
}
