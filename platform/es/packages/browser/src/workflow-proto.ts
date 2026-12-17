// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Decodes canonical workflow protobufs and validates their browser capabilities.
 * Compiles configuration into the engine's matcher, transition, and action
 * definitions so unsupported constructs fail before a workflow is activated.
 */

import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { LogType } from './generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import type { LogMatcher } from './generated/bitdrift_public/protobuf/matcher/v1/log_matcher_pb.js';
import type { StateValueMatch } from './generated/bitdrift_public/protobuf/state/v1/matcher_pb.js';
import { StateScope } from './generated/bitdrift_public/protobuf/state/v1/scope_pb.js';
import {
  WorkflowsConfigurationSchema,
  type Workflow,
  type Workflow_Action,
  type Workflow_Action_Tag,
  type WorkflowsConfiguration,
} from './generated/bitdrift_public/protobuf/workflow/v1/workflow_pb.js';
import {
  Operator,
  type IntValueMatch,
  type DoubleValueMatch,
  type StringValueMatch,
} from './generated/bitdrift_public/protobuf/value_matcher/v1/value_matcher_pb.js';
import type {
  Matcher,
  GeneratedFieldExpression,
  GeneratedValueReference,
  ValueMatcher,
  WorkflowAction,
  WorkflowDefinition,
  TransitionExtraction,
  WorkflowDynamicTag,
} from './workflow.js';
import type {
  Workflow_Action_ActionGenerateLog_GeneratedField,
  Workflow_Action_ActionGenerateLog_ValueReference,
  Workflow_Action_ActionGenerateLog_ValueReferencePair,
} from './generated/bitdrift_public/protobuf/workflow/v1/workflow_pb.js';
import { compileRegexCapture, compileBrowserRegex } from './browser-regex.js';
import { compileCommandSelector } from './command.js';

export type { WorkflowsConfiguration };
export { WorkflowsConfigurationSchema };

/** Decode the same workflow configuration bytes sent to native SDKs. */
export function decodeWorkflows(bytes: Uint8Array): WorkflowsConfiguration {
  return fromBinary(WorkflowsConfigurationSchema, bytes);
}

export function encodeWorkflows(
  configuration: WorkflowsConfiguration,
): Uint8Array {
  return toBinary(WorkflowsConfigurationSchema, configuration);
}

function unsupported(feature: string): never {
  throw new Error(`unsupported browser workflow feature: ${feature}`);
}

type Comparison = Exclude<
  Extract<ValueMatcher, { value: unknown }>['op'],
  'regex'
>;

function comparison(operator: Operator): Comparison {
  const operators: Partial<Record<Operator, Comparison>> = {
    [Operator.EQUALS]: 'equals',
    [Operator.NOT_EQUALS]: 'notEquals',
    [Operator.LESS_THAN]: 'lessThan',
    [Operator.LESS_THAN_OR_EQUAL]: 'lessThanOrEqual',
    [Operator.GREATER_THAN]: 'greaterThan',
    [Operator.GREATER_THAN_OR_EQUAL]: 'greaterThanOrEqual',
  };
  const op = operators[operator];
  if (!op) return unsupported(`comparison operator ${operator}`);
  return op;
}

function stringPredicate(value: StringValueMatch | undefined): ValueMatcher {
  if (!value) return unsupported('absent string matcher');
  // Native treats an unset oneof as the legacy string field's empty default.
  const matchValue =
    value.stringValueMatchType.case === 'matchValue'
      ? value.stringValueMatchType.value
      : '';
  if (value.operator === Operator.REGEX) {
    if (value.stringValueMatchType.case === 'saveFieldId')
      return unsupported('regex operator requires a value');
    compileBrowserRegex(matchValue);
    return { op: 'regex', value: matchValue };
  }
  const op = comparison(value.operator);
  return value.stringValueMatchType.case === 'saveFieldId'
    ? { op, savedFieldId: value.stringValueMatchType.value }
    : { op, value: matchValue };
}

function numericPredicate(
  value: IntValueMatch | DoubleValueMatch,
  kind: 'int' | 'double',
): ValueMatcher {
  if (
    value.operator === Operator.REGEX ||
    value.operator === Operator.UNSPECIFIED
  )
    return unsupported(`numeric operator ${value.operator}`);
  const match =
    kind === 'int'
      ? (value as IntValueMatch).intValueMatchType
      : (value as DoubleValueMatch).doubleValueMatchType;
  if (match.case === 'saveFieldId')
    return { op: comparison(value.operator), savedFieldId: match.value, kind };
  return {
    op: comparison(value.operator),
    value: match.case === 'matchValue' ? match.value : 0,
    kind,
  };
}

function statePredicate(value: StateValueMatch | undefined): ValueMatcher {
  switch (value?.valueMatch.case) {
    case 'stringValueMatch':
      return stringPredicate(value.valueMatch.value);
    case 'intValueMatch':
      return numericPredicate(value.valueMatch.value, 'int');
    case 'doubleValueMatch':
      return numericPredicate(value.valueMatch.value, 'double');
    case 'isSetMatch':
      return { op: 'set' };
    default:
      return unsupported('state matcher without a value');
  }
}

export function compileLogMatcher(value: LogMatcher): Matcher {
  switch (value.matcher.case) {
    case 'andMatcher':
    case 'orMatcher':
      if (value.matcher.value.logMatchers.length < 2)
        return unsupported('matcher list with fewer than two children');
      return {
        type: value.matcher.case === 'andMatcher' ? 'and' : 'or',
        children: value.matcher.value.logMatchers.map(compileLogMatcher),
      };
    case 'notMatcher':
      return { type: 'not', child: compileLogMatcher(value.matcher.value) };
    case 'baseMatcher': {
      const base = value.matcher.value.matchType;
      if (base.case === 'messageMatch')
        return {
          type: 'message',
          predicate: stringPredicate(base.value.stringValueMatch),
        };
      if (base.case === 'sampledMatch')
        return { type: 'sampled', rate: base.value.sampleRate };
      if (base.case === 'stateMatch') {
        if (
          !base.value.stateKey ||
          (base.value.scope !== StateScope.FEATURE_FLAG &&
            base.value.scope !== StateScope.GLOBAL_STATE &&
            base.value.scope !== StateScope.SYSTEM)
        )
          return unsupported('invalid state scope or key');
        return {
          type: 'state',
          scope: base.value.scope,
          key: base.value.stateKey,
          predicate: statePredicate(base.value.stateValueMatch),
        };
      }
      if (base.case === 'tagMatch') {
        if (!base.value.tagKey) return unsupported('empty tag key');
        if (base.value.valueMatch.case === 'stringValueMatch')
          return {
            type: 'field',
            key: base.value.tagKey,
            predicate: stringPredicate(base.value.valueMatch.value),
          };
        if (base.value.valueMatch.case === 'semVerValueMatch') {
          const version = base.value.valueMatch.value;
          if (version.operator === Operator.REGEX) {
            compileBrowserRegex(version.matchValue);
            return {
              type: 'field',
              key: base.value.tagKey,
              predicate: { op: 'regex', value: version.matchValue },
            };
          }
          return {
            type: 'field',
            key: base.value.tagKey,
            predicate: {
              op: comparison(version.operator),
              value: version.matchValue,
              kind: 'version',
            },
          };
        }
        if (base.value.valueMatch.case === 'jsonValueMatch') {
          const json = base.value.valueMatch.value;
          if (json.operator === Operator.REGEX)
            compileBrowserRegex(json.matchValue);
          return {
            type: 'jsonPath',
            key: base.value.tagKey,
            path: json.keyOrIndex.map((token) => {
              if (
                token.keyOrIndex.case === 'key' ||
                token.keyOrIndex.case === 'index'
              )
                return token.keyOrIndex.value;
              return unsupported('JSON-path segment without key or index');
            }),
            predicate: {
              op:
                json.operator === Operator.REGEX
                  ? 'regex'
                  : comparison(json.operator),
              value: json.matchValue,
            },
          };
        }
        if (
          base.value.valueMatch.case === 'intValueMatch' ||
          base.value.valueMatch.case === 'doubleValueMatch'
        ) {
          const kind =
            base.value.valueMatch.case === 'intValueMatch' ? 'int' : 'double';
          if (kind === 'int' && base.value.tagKey === 'log_level')
            return {
              type: 'logLevel',
              predicate: numericPredicate(base.value.valueMatch.value, kind),
            };
          if (kind === 'int' && base.value.tagKey === 'log_type') {
            const match = (base.value.valueMatch.value as IntValueMatch)
              .intValueMatchType;
            // The native legacy int oneof defaults to zero when it is absent.
            const expected = match.case === 'matchValue' ? match.value : 0;
            if (
              match.case === 'saveFieldId' ||
              !Number.isInteger(expected) ||
              expected < 0
            )
              return unsupported('log_type must be a nonnegative value');
            // Native compares the log type directly and ignores the operator.
            return { type: 'logType', value: expected };
          }
          return {
            type: 'field',
            key: base.value.tagKey,
            predicate: numericPredicate(base.value.valueMatch.value, kind),
          };
        }
        if (base.value.valueMatch.case === 'isSetMatch')
          return {
            type: 'field',
            key: base.value.tagKey,
            predicate: { op: 'set' },
          };
        return unsupported('tag matcher without a value');
      }
      return unsupported(`base matcher ${base.case}`);
    }
    default:
      return unsupported('empty matcher');
  }
}

function generatedReference(
  value: Workflow_Action_ActionGenerateLog_ValueReference | undefined,
): GeneratedValueReference {
  switch (value?.valueReferenceType.case) {
    case 'fixed':
      return { type: 'fixed', value: value.valueReferenceType.value };
    case 'fieldFromCurrentLog':
      return { type: 'currentField', key: value.valueReferenceType.value };
    case 'uuid':
      if (!value.valueReferenceType.value)
        return unsupported('false UUID reference');
      return { type: 'uuid' };
    case 'savedFieldId':
      return { type: 'savedField', id: value.valueReferenceType.value };
    case 'savedTimestampId':
      return { type: 'savedTimestamp', id: value.valueReferenceType.value };
    default:
      return unsupported('missing generated-log reference');
  }
}

function generatedPair(
  type: 'subtract' | 'add' | 'multiply' | 'divide',
  value: Workflow_Action_ActionGenerateLog_ValueReferencePair,
): GeneratedFieldExpression {
  return {
    type,
    lhs: generatedReference(value.lhs),
    rhs: generatedReference(value.rhs),
  };
}

function generatedField(
  value: Workflow_Action_ActionGenerateLog_GeneratedField,
): { name: string; expression: GeneratedFieldExpression } {
  if (!value.name) return unsupported('empty generated-log field name');
  const field = value.generatedFieldValueType;
  switch (field.case) {
    case 'single':
      return {
        name: value.name,
        expression: { type: 'single', value: generatedReference(field.value) },
      };
    case 'subtract':
    case 'add':
    case 'multiply':
    case 'divide':
      return {
        name: value.name,
        expression: generatedPair(field.case, field.value),
      };
    default:
      return unsupported('missing generated-log field expression');
  }
}

function compileTags(tags: Workflow_Action_Tag[]): {
  tagPairs: Array<[string, string]>;
  dynamicTags: WorkflowDynamicTag[];
} {
  const tagPairs: Array<[string, string]> = [];
  const dynamicTags: WorkflowDynamicTag[] = [];
  const seenTagNames = new Set<string>();
  for (const tag of tags) {
    if (!tag.name || seenTagNames.has(tag.name))
      return unsupported('empty or duplicate metric tag name');
    seenTagNames.add(tag.name);
    if (tag.tagType.case === 'fixedValue')
      tagPairs.push([tag.name, tag.tagType.value]);
    else if (tag.tagType.case === 'logBodyExtracted')
      dynamicTags.push({ name: tag.name, source: 'message' });
    else if (tag.tagType.case === 'fieldExtracted') {
      const extracted = tag.tagType.value;
      if (!extracted.fieldName) return unsupported('empty metric tag field');
      if (extracted.extractionType.case === 'jsonPath') {
        const path = extracted.extractionType.value.keyOrIndex.map((token) => {
          if (
            token.keyOrIndex.case === 'key' ||
            token.keyOrIndex.case === 'index'
          )
            return token.keyOrIndex.value;
          return unsupported('metric tag JSON-path segment');
        });
        dynamicTags.push({
          name: tag.name,
          source: 'jsonPath',
          fieldName: extracted.fieldName,
          path,
        });
      } else
        dynamicTags.push({
          name: tag.name,
          source: 'field',
          fieldName: extracted.fieldName,
        });
    } else if (tag.tagType.case === 'stateExtracted') {
      const state = tag.tagType.value;
      if (
        !state.key ||
        (state.scope !== StateScope.FEATURE_FLAG &&
          state.scope !== StateScope.GLOBAL_STATE)
      )
        return unsupported('metric state tag scope or key');
      dynamicTags.push({
        name: tag.name,
        source: 'state',
        scope: state.scope,
        key: state.key,
      });
    } else return unsupported('metric tag extraction');
  }
  return { tagPairs, dynamicTags };
}

function action(value: Workflow_Action): WorkflowAction {
  if (value.actionType.case === 'actionStartTracing')
    return { type: 'startTracing' };
  if (value.actionType.case === 'actionRunCommand')
    return {
      type: 'runCommand',
      selector: compileCommandSelector(value.actionType.value.commandSelector),
    };
  if (value.actionType.case === 'actionFlushBuffers') {
    const flush = value.actionType.value;
    let streamMaxLogs: number | null | undefined;
    if (flush.streaming) {
      streamMaxLogs = null;
      for (const criterion of flush.streaming.terminationCriteria) {
        if (criterion.type.case !== 'logsCount')
          return unsupported('streaming termination criterion');
        const count = criterion.type.value.maxLogsCount;
        if (count === 0n || count > BigInt(Number.MAX_SAFE_INTEGER))
          return unsupported('invalid streaming log count');
        streamMaxLogs = Math.min(
          streamMaxLogs ?? Number.MAX_SAFE_INTEGER,
          Number(count),
        );
      }
    }
    return {
      type: 'capture',
      id: flush.id,
      streamMaxLogs,
      bufferIds: [...flush.bufferIds],
      streamDestinationIds: [
        ...(flush.streaming?.destinationStreamingBufferIds ?? []),
      ],
    };
  }
  if (value.actionType.case === 'actionEmitMetric') {
    const metric = value.actionType.value;
    if (
      metric.metricType.case !== 'counter' &&
      metric.metricType.case !== 'histogram'
    )
      return unsupported('metric type');
    const multiTag = metric.multiTag;
    if (multiTag) {
      if (
        (multiTag.scope !== StateScope.FEATURE_FLAG &&
          multiTag.scope !== StateScope.GLOBAL_STATE) ||
        !multiTag.keyTagName ||
        !multiTag.valueTagName
      )
        return unsupported('metric multi-tag scope or tag names');
      if (multiTag.keyRegex !== undefined)
        compileBrowserRegex(multiTag.keyRegex);
      if (multiTag.valueRegex !== undefined)
        compileBrowserRegex(multiTag.valueRegex);
    }
    if (
      metric.valueExtractorType.case !== 'fixed' &&
      metric.valueExtractorType.case !== 'fieldExtracted'
    )
      return unsupported('metric value extractor');
    if (
      metric.valueExtractorType.case === 'fieldExtracted' &&
      !metric.valueExtractorType.value.fieldName
    )
      return unsupported('empty metric field extraction');
    const valuePath =
      metric.valueExtractorType.case === 'fieldExtracted' &&
      metric.valueExtractorType.value.extractionType.case === 'jsonPath'
        ? metric.valueExtractorType.value.extractionType.value.keyOrIndex.map(
            (token) => {
              if (
                token.keyOrIndex.case === 'key' ||
                token.keyOrIndex.case === 'index'
              )
                return token.keyOrIndex.value;
              return unsupported('metric JSON-path segment');
            },
          )
        : undefined;
    const { tagPairs, dynamicTags } = compileTags(metric.tags);
    return {
      type: 'metric',
      name: metric.id,
      value:
        metric.valueExtractorType.case === 'fixed'
          ? metric.valueExtractorType.value
          : 0,
      valueField:
        metric.valueExtractorType.case === 'fieldExtracted'
          ? metric.valueExtractorType.value.fieldName
          : undefined,
      valuePath,
      kind: metric.metricType.case,
      tags: Object.fromEntries(tagPairs),
      dynamicTags,
      multiTag: multiTag
        ? {
            scope: multiTag.scope,
            keyTagName: multiTag.keyTagName,
            valueTagName: multiTag.valueTagName,
            keyRegex: multiTag.keyRegex,
            valueRegex: multiTag.valueRegex,
          }
        : undefined,
    };
  }
  if (value.actionType.case === 'actionEmitSankeyDiagram') {
    const sankey = value.actionType.value;
    if (!sankey.id) return unsupported('empty Sankey diagram ID');
    const { tagPairs, dynamicTags } = compileTags(sankey.tags);
    if (
      tagPairs.some(([name]) => name === '_path_id') ||
      dynamicTags.some((tag) => tag.name === '_path_id')
    )
      return unsupported('reserved Sankey path tag');
    return {
      type: 'sankey',
      id: sankey.id,
      tags: Object.fromEntries(tagPairs),
      dynamicTags,
    };
  }
  if (value.actionType.case === 'actionGenerateLog') {
    const generated = value.actionType.value;
    if (!generated.id) return unsupported('generated log missing ID');
    if (typeof LogType[generated.logType] !== 'string')
      return unsupported('generated log type');
    return {
      type: 'generatedLog',
      id: generated.id,
      message: generated.message,
      generatedFields: generated.fields.map(generatedField),
      logType: generated.logType,
    };
  }
  return unsupported(`action ${value.actionType.case}`);
}

function workflow(value: Workflow): WorkflowDefinition {
  const maxMatchedLogs = value.limitMatchedLogsCount?.count;
  if (maxMatchedLogs !== undefined && maxMatchedLogs <= 0)
    return unsupported('zero matched-log limit');
  const durationMs = value.limitDuration?.durationMs;
  if (
    durationMs !== undefined &&
    (durationMs <= 0n || durationMs > BigInt(Number.MAX_SAFE_INTEGER))
  )
    return unsupported('invalid duration limit');
  // Rust treats absent legacy execution messages and empty oneofs as exclusive.
  const execution = value.execution?.executionType;
  const sankeyLimits = new Map<string, number>();
  for (const state of value.states)
    for (const transition of state.transitions)
      for (const item of transition.actions)
        if (item.actionType.case === 'actionEmitSankeyDiagram')
          sankeyLimits.set(
            item.actionType.value.id,
            item.actionType.value.limit,
          );
  return {
    id: value.id,
    maxMatchedLogs,
    maxDurationMs: durationMs === undefined ? undefined : Number(durationMs),
    execution:
      execution?.case === 'executionParallel' ? 'parallel' : 'exclusive',
    maxActiveRuns:
      execution?.case === 'executionParallel'
        ? execution.value.maxActiveRuns || 10
        : undefined,
    states: value.states.map((state) => {
      const timeout = state.timeout;
      if (
        timeout &&
        (timeout.timeoutMs < 0n ||
          timeout.timeoutMs > BigInt(Number.MAX_SAFE_INTEGER))
      )
        return unsupported('invalid state timeout');
      return {
        id: state.id,
        timeout: timeout
          ? {
              to: timeout.targetStateId,
              durationMs: Number(timeout.timeoutMs),
              actions: timeout.actions.map(action),
            }
          : undefined,
        transitions: state.transitions.map((transition) => {
          let hasTimestampExtraction = false;
          const extractions: TransitionExtraction[] = transition.extensions.map(
            (extension) => {
              if (
                extension.extensionType.case === 'sankeyDiagramValueExtraction'
              ) {
                const extraction = extension.extensionType.value;
                const limit = sankeyLimits.get(extraction.sankeyDiagramId);
                if (limit === undefined || !extraction.sankeyDiagramId)
                  return unsupported(
                    'Sankey extraction without emitting action',
                  );
                const value = extraction.valueType;
                if (value.case === 'fixed')
                  return {
                    type: 'sankey',
                    id: extraction.sankeyDiagramId,
                    source: { type: 'fixed', value: value.value },
                    limit,
                    countsTowardLimit:
                      extraction.countsTowardSankeyExtractionLimit,
                  };
                if (value.case !== 'fieldExtracted' || !value.value.fieldName)
                  return unsupported('Sankey extraction value');
                const path =
                  value.value.extractionType.case === 'jsonPath'
                    ? value.value.extractionType.value.keyOrIndex.map(
                        (token) => {
                          if (
                            token.keyOrIndex.case === 'key' ||
                            token.keyOrIndex.case === 'index'
                          )
                            return token.keyOrIndex.value;
                          return unsupported('Sankey JSON-path segment');
                        },
                      )
                    : undefined;
                return {
                  type: 'sankey',
                  id: extraction.sankeyDiagramId,
                  source: { type: 'field', key: value.value.fieldName, path },
                  limit,
                  countsTowardLimit:
                    extraction.countsTowardSankeyExtractionLimit,
                };
              }
              if (extension.extensionType.case === 'saveTimestamp') {
                if (hasTimestampExtraction)
                  return unsupported('multiple timestamp extractions');
                hasTimestampExtraction = true;
                return {
                  type: 'timestamp',
                  id: extension.extensionType.value.id,
                };
              }
              if (extension.extensionType.case !== 'saveField')
                return unsupported(
                  `transition extension ${extension.extensionType.case}`,
                );
              const save = extension.extensionType.value;
              if (!save.id) return unsupported('saved-field ID');
              if (save.regexCapture !== undefined)
                compileRegexCapture(save.regexCapture);
              if (save.saveFieldType.case === 'fieldName')
                return {
                  type: 'field',
                  id: save.id,
                  key: save.saveFieldType.value,
                  regexCapture: save.regexCapture,
                };
              if (save.saveFieldType.case === 'message')
                return {
                  type: 'message',
                  id: save.id,
                  regexCapture: save.regexCapture,
                };
              return unsupported('missing saved-field source');
            },
          );
          if (transition.rule?.ruleType.case === 'onNewSession') {
            if (!transition.rule.ruleType.value)
              return unsupported('false on-new-session rule');
            return {
              to: transition.targetStateId,
              onNewSession: true,
              actions: transition.actions.map(action),
              extractions,
            };
          }
          if (transition.rule?.ruleType.case === 'ruleStateChangeMatch') {
            const rule = transition.rule.ruleType.value;
            if (
              !rule.key ||
              !rule.newValue ||
              (rule.scope !== StateScope.FEATURE_FLAG &&
                rule.scope !== StateScope.GLOBAL_STATE)
            )
              return unsupported('state-change scope, key, or new value');
            return {
              to: transition.targetStateId,
              stateChange: {
                scope: rule.scope,
                key: rule.key,
                previous: rule.previousValue
                  ? statePredicate(rule.previousValue)
                  : undefined,
                next: statePredicate(rule.newValue),
                extra: rule.logMatcher
                  ? compileLogMatcher(rule.logMatcher)
                  : undefined,
              },
              actions: transition.actions.map(action),
              extractions,
            };
          }
          if (transition.rule?.ruleType.case === 'matchRunCommand') {
            const rule = transition.rule.ruleType.value;
            const duration = rule.minimumExecutionInterval;
            const intervalMs = duration
              ? Number(duration.seconds) * 1000 + duration.nanos / 1_000_000
              : 0;
            if (
              !Number.isFinite(intervalMs) ||
              intervalMs <= 0 ||
              intervalMs > Number.MAX_SAFE_INTEGER
            )
              return unsupported('invalid command execution interval');
            return {
              to: transition.targetStateId,
              commandMatch: {
                selector: compileCommandSelector(rule.commandSelector),
                minimumExecutionIntervalMs: intervalMs,
                outcomeMatcher: rule.outcomeLogMatcher
                  ? compileLogMatcher(rule.outcomeLogMatcher)
                  : undefined,
              },
              actions: transition.actions.map(action),
              extractions,
            };
          }
          if (transition.rule?.ruleType.case !== 'ruleLogMatch')
            return unsupported(
              `transition rule ${transition.rule?.ruleType.case}`,
            );
          const logRule = transition.rule.ruleType.value;
          if (!logRule.logMatcher || logRule.count === 0)
            return unsupported('missing matcher or zero transition count');
          return {
            to: transition.targetStateId,
            matcher: compileLogMatcher(logRule.logMatcher),
            count: logRule.count,
            actions: transition.actions.map(action),
            extractions,
          };
        }),
      };
    }),
  };
}

/** Strictly compile the currently supported protocol subset; never reinterpret unknown features. */
export function compileWorkflows(
  configuration: WorkflowsConfiguration,
): WorkflowDefinition[] {
  return configuration.workflows.map(workflow);
}
