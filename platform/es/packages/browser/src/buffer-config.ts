// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Compiles server buffer definitions into predicates and assigns each event to
 * the matching logical buffers. Checks buffer parameters during configuration
 * and exposes membership for retained history and capture streaming.
 */

import { toBinary } from '@bufbuild/protobuf';
import {
  BufferConfigListSchema,
  BufferConfig_Type,
  LogMatcher_BaseLogMatcher_LogLevelMatch_ComparisonOperator as ComparisonOperator,
  LogMatcher_BaseLogMatcher_LogLevelMatch_LogLevel as BufferLogLevel,
  LogMatcher_BaseLogMatcher_StringMatchType,
  type BufferConfigList,
  type LogMatcher,
} from './generated/bitdrift_public/protobuf/config/v1/config_pb.js';
import { LogType } from './generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import { LOG_LEVEL_VALUES, matchableField, type BrowserLog } from './types.js';
import {
  compileBrowserRegex,
  finishRegex,
  RegexEvaluationError,
  regexTest,
  type RegexEvaluation,
} from './browser-regex.js';

/** A structured tag may shadow both JavaScript coercion hooks. */
class BufferTagValueError extends Error {}

type Predicate = (log: BrowserLog) => RegexEvaluation<boolean>;
type ConfiguredBuffer = {
  id: string;
  type: BufferConfig_Type;
  matches: Predicate;
};

function* stringMatch(
  value: string,
  expected: string,
  kind: LogMatcher_BaseLogMatcher_StringMatchType,
): RegexEvaluation<boolean> {
  switch (kind) {
    case LogMatcher_BaseLogMatcher_StringMatchType.EXACT:
      return value === expected;
    case LogMatcher_BaseLogMatcher_StringMatchType.PREFIX:
      return value.startsWith(expected);
    case LogMatcher_BaseLogMatcher_StringMatchType.REGEX:
      return yield* regexTest(expected, value);
    default:
      throw new Error(`unsupported browser buffer string match: ${kind}`);
  }
}

function compileMatcher(matcher: LogMatcher, depth = 0): Predicate {
  if (depth > 32) throw new Error('browser buffer matcher depth exceeded');
  switch (matcher.matchType.case) {
    case 'andMatcher': {
      const children = matcher.matchType.value.matcher.map((child) =>
        compileMatcher(child, depth + 1),
      );
      if (children.length < 2)
        throw new Error('invalid browser buffer AND matcher');
      return function* (log) {
        for (const child of children) if (!(yield* child(log))) return false;
        return true;
      };
    }
    case 'orMatcher': {
      const children = matcher.matchType.value.matcher.map((child) =>
        compileMatcher(child, depth + 1),
      );
      if (children.length < 2)
        throw new Error('invalid browser buffer OR matcher');
      return function* (log) {
        for (const child of children) if (yield* child(log)) return true;
        return false;
      };
    }
    case 'notMatcher': {
      const child = compileMatcher(matcher.matchType.value, depth + 1);
      return function* (log) {
        return !(yield* child(log));
      };
    }
    case 'baseMatcher': {
      const base = matcher.matchType.value.matchType;
      switch (base.case) {
        case 'anyMatch':
          return function* () {
            return true;
          };
        case 'logLevelMatch': {
          const { operator, logLevel } = base.value;
          if (
            typeof ComparisonOperator[operator] !== 'string' ||
            typeof BufferLogLevel[logLevel] !== 'string'
          )
            throw new Error('unsupported browser buffer level matcher');
          return function* (log) {
            const actual = LOG_LEVEL_VALUES[log.level];
            switch (operator) {
              case ComparisonOperator.LESS_THAN:
                return actual < logLevel;
              case ComparisonOperator.LESS_THAN_OR_EQUAL:
                return actual <= logLevel;
              case ComparisonOperator.EQUALS:
                return actual === logLevel;
              case ComparisonOperator.GREATER_THAN:
                return actual > logLevel;
              case ComparisonOperator.GREATER_THAN_OR_EQUAL:
                return actual >= logLevel;
            }
          };
        }
        case 'messageMatch': {
          const { matchType, matchValue } = base.value;
          if (matchType === LogMatcher_BaseLogMatcher_StringMatchType.REGEX)
            compileBrowserRegex(matchValue);
          return (log) => stringMatch(log.message, matchValue, matchType);
        }
        case 'tagMatch': {
          const { tagKey, matchType, matchValue } = base.value;
          if (!tagKey) throw new Error('empty browser buffer tag key');
          if (matchType === LogMatcher_BaseLogMatcher_StringMatchType.REGEX)
            compileBrowserRegex(matchValue);
          return function* (log) {
            const value = matchableField(log, tagKey);
            if (value === undefined || value === null) return false;
            let text: string;
            try {
              text = String(value);
            } catch {
              throw new BufferTagValueError(
                'buffer tag cannot be converted to a string',
              );
            }
            return yield* stringMatch(text, matchValue, matchType);
          };
        }
        case 'typeMatch': {
          const { type } = base.value;
          return function* (log) {
            return (log.logType ?? LogType.NORMAL) === type;
          };
        }
        default:
          throw new Error('empty browser buffer matcher');
      }
    }
    default:
      throw new Error('empty browser buffer matcher');
  }
}

export class BufferRouter {
  readonly logRoutingBytes: number;

  private constructor(
    private readonly buffers: ConfiguredBuffer[],
    private readonly configurationBytes: Uint8Array,
  ) {
    // A retained log can be routed to any subset of these buffer IDs.
    this.logRoutingBytes = new TextEncoder().encode(
      JSON.stringify({ bufferIds: buffers.map(({ id }) => id) }),
    ).byteLength;
  }

  static compile(configuration: BufferConfigList): BufferRouter {
    const ids = new Set<string>();
    const buffers = configuration.bufferConfig.map((buffer) => {
      if (
        !buffer.id ||
        ids.has(buffer.id) ||
        buffer.contextMatcher ||
        (buffer.bufferSizes !== undefined &&
          (buffer.bufferSizes.volatileBufferSizeBytes <= 0 ||
            buffer.bufferSizes.nonVolatileBufferSizeBytes <=
              buffer.bufferSizes.volatileBufferSizeBytes)) ||
        (buffer.type !== BufferConfig_Type.TRIGGER &&
          buffer.type !== BufferConfig_Type.CONTINUOUS)
      )
        throw new Error(
          `unsupported browser buffer configuration: ${buffer.id}`,
        );
      ids.add(buffer.id);
      const filters = buffer.filters.map((filter) => {
        if (!filter.filter)
          throw new Error(`missing browser buffer filter: ${buffer.id}`);
        return compileMatcher(filter.filter);
      });
      return {
        id: buffer.id,
        type: buffer.type,
        *matches(log: BrowserLog): RegexEvaluation<boolean> {
          for (const filter of filters) if (yield* filter(log)) return true;
          return false;
        },
      };
    });
    return new BufferRouter(
      buffers,
      toBinary(BufferConfigListSchema, configuration),
    );
  }

  toBytes(): Uint8Array {
    return this.configurationBytes.slice();
  }

  ids(log: BrowserLog): string[] {
    return finishRegex(this.evaluate(log));
  }

  *evaluate(
    log: BrowserLog,
    onFailure?: (
      error: RegexEvaluationError | BufferTagValueError,
      bufferId: string,
    ) => void,
  ): RegexEvaluation<string[]> {
    const ids = [];
    for (const buffer of this.buffers) {
      try {
        if (yield* buffer.matches(log)) ids.push(buffer.id);
      } catch (error) {
        if (
          !(
            error instanceof RegexEvaluationError ||
            error instanceof BufferTagValueError
          )
        )
          throw error;
        onFailure?.(error, buffer.id);
      }
    }
    return ids;
  }

  triggerIds(requested: readonly string[]): string[] {
    const eligible = this.buffers
      .filter((buffer) => buffer.type === BufferConfig_Type.TRIGGER)
      .map((buffer) => buffer.id);
    return requested.length
      ? eligible.filter((id) => requested.includes(id))
      : eligible;
  }

  validateStreamingIds(requested: readonly string[]): void {
    const continuous = new Set(
      this.buffers
        .filter((buffer) => buffer.type === BufferConfig_Type.CONTINUOUS)
        .map((buffer) => buffer.id),
    );
    if (requested.some((id) => !continuous.has(id)))
      throw new Error('unknown browser streaming buffer');
  }
}
