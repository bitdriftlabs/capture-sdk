// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Resolves the values and tags for workflow counter and histogram actions.
 * Handles duplicate effects, numeric extraction, and group-by expansion from
 * logs and application state, including regex filters for multi-tag groups.
 */

import { matchableField, type BrowserLog } from './types.js';
import type { WorkflowAction, WorkflowEffect } from './workflow.js';
import { resolveExtractedJsonPath } from './json-path.js';
import {
  finishRegex,
  regexTest,
  type RegexEvaluation,
} from './browser-regex.js';

type MetricAction = Extract<WorkflowAction, { type: 'metric' }>;
type MetricEffect = WorkflowEffect & { action: MetricAction };

function isMetricEffect(effect: WorkflowEffect): effect is MetricEffect {
  return effect.action.type === 'metric';
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'undefined';
}

/** Rust counts parallel runs in the first matching workflow for each action. */
export function selectMetricEffects(
  effects: WorkflowEffect[],
  executionOf: (workflowId: string) => 'exclusive' | 'parallel' | undefined,
): MetricEffect[] {
  const selected: MetricEffect[] = [];
  const first = new Map<string, { workflowId: string; parallel: boolean }>();
  for (const effect of effects) {
    if (!isMetricEffect(effect)) continue;
    const key = canonical({
      ...effect.action,
      dynamicTags: effect.action.dynamicTags
        ?.slice()
        .sort((left, right) =>
          left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
        ),
    });
    const previous = first.get(key);
    if (!previous) {
      first.set(key, {
        workflowId: effect.workflowId,
        parallel: executionOf(effect.workflowId) === 'parallel',
      });
      selected.push(effect);
    } else if (previous.parallel && previous.workflowId === effect.workflowId) {
      selected.push(effect);
    }
  }
  return selected;
}

/** Match Rust's decimal f64 parsing, then apply its counter cast rules. */
export function resolveMetricValue(
  action: MetricAction,
  log: BrowserLog,
): number | undefined {
  let value = action.value;
  if (action.valueField) {
    const field =
      action.valueField === 'log_type'
        ? log.logType
        : matchableField(log, action.valueField);
    const extracted =
      action.valuePath && field !== undefined
        ? resolveExtractedJsonPath(field, action.valuePath)
        : field;
    if (typeof extracted !== 'number' && typeof extracted !== 'string')
      return undefined;
    if (typeof extracted === 'string') {
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(extracted))
        return undefined;
    }
    value = Number(extracted);
  }
  if (!Number.isFinite(value)) return undefined;
  if (action.kind === 'histogram') return value;
  // Rust's float-to-unsigned conversion saturates negative numbers at zero.
  const count = Math.max(0, Math.trunc(value));
  return Number.isSafeInteger(count) ? count : undefined;
}

/** Missing dynamic tag values are omitted, matching native metric behavior. */
export function resolveMetricTags(
  action: Pick<MetricAction, 'tags' | 'dynamicTags'>,
  log: BrowserLog,
  state: (scope: number, key: string) => string | undefined = () => undefined,
): Record<string, string> {
  const result = new Map(Object.entries(action.tags ?? {}));
  for (const tag of action.dynamicTags ?? []) {
    let value: string | undefined;
    if (tag.source === 'message') value = log.message;
    else if (tag.source === 'state' && tag.scope !== undefined && tag.key)
      value = state(tag.scope, tag.key);
    else if (tag.fieldName) {
      const field = matchableField(log, tag.fieldName);
      if (tag.source === 'jsonPath' && tag.path && field !== undefined)
        value = resolveExtractedJsonPath(field, tag.path);
      else if (
        tag.source === 'field' &&
        (typeof field === 'string' ||
          typeof field === 'number' ||
          typeof field === 'boolean')
      )
        value = String(field);
    }
    if (value !== undefined) result.set(tag.name, value);
  }
  return Object.fromEntries(result);
}

const MAX_MULTI_TAG_MATCHES = 128;

/** Expand one metric per matching state entry, preserving a bounded output count. */
export function resolveMetricTagSets(
  action: MetricAction,
  log: BrowserLog,
  state: (scope: number, key: string) => string | undefined,
  stateEntries: (scope: number) => Array<[string, string]>,
): { tags: Array<Record<string, string>>; truncated: boolean } {
  return finishRegex(evaluateMetricTagSets(action, log, state, stateEntries));
}

export function* evaluateMetricTagSets(
  action: MetricAction,
  log: BrowserLog,
  state: (scope: number, key: string) => string | undefined,
  stateEntries: (scope: number) => Array<[string, string]>,
): RegexEvaluation<{
  tags: Array<Record<string, string>>;
  truncated: boolean;
}> {
  const base = resolveMetricTags(action, log, state);
  if (!action.multiTag) return { tags: [base], truncated: false };
  const multi = action.multiTag;
  const { keyRegex, valueRegex } = multi;
  const tags: Array<Record<string, string>> = [];
  for (const [key, value] of stateEntries(multi.scope)) {
    if (keyRegex !== undefined && !(yield* regexTest(keyRegex, key))) continue;
    if (valueRegex !== undefined && !(yield* regexTest(valueRegex, value)))
      continue;
    if (tags.length >= MAX_MULTI_TAG_MATCHES) return { tags, truncated: true };
    tags.push(
      Object.fromEntries([
        ...Object.entries(base),
        [multi.keyTagName, key],
        [multi.valueTagName, value],
      ]),
    );
  }
  return { tags, truncated: false };
}
