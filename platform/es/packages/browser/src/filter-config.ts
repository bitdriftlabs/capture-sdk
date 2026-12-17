// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Compiles ordered server log filters and applies their field transforms before
 * workflow evaluation and routing. Keeps matching-only fields separate from
 * uploaded fields and validates scrub patterns when configuration arrives.
 */

import { toBinary } from '@bufbuild/protobuf';
import { LogType } from './generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import {
  Filter_Transform_SetField_FieldType,
  FiltersConfigurationSchema,
  type FiltersConfiguration,
} from './generated/bitdrift_public/protobuf/filter/v1/filter_pb.js';
import { compileLogMatcher } from './workflow-proto.js';
import {
  compileRegexReplace,
  finishRegex,
  type RegexEvaluation,
} from './browser-regex.js';
import { evaluateMatcher, type Matcher } from './workflow.js';
import {
  LOG_LEVEL_VALUES,
  matchableField,
  type BrowserLog,
  type Fields,
  type FieldValue,
} from './types.js';

type Transform = (log: BrowserLog) => void | RegexEvaluation<void>;
type Filter = { matcher: Matcher; transforms: Transform[] };

function stringValue(log: BrowserLog, name: string): string | undefined {
  if (name === '_message') return log.message;
  if (name === 'log_level') return String(LOG_LEVEL_VALUES[log.level]);
  if (name === 'log_type') return String(log.logType ?? LogType.NORMAL);
  const value = matchableField(log, name);
  return typeof value === 'string' ? value : undefined;
}

function captured(log: BrowserLog): Fields {
  return log.fields;
}

function matchingOnly(log: BrowserLog): Fields {
  return (log.matchingFields ??= {});
}

function assignField(fields: Fields, name: string, value: FieldValue): void {
  Object.defineProperty(fields, name, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/** A bounded subset of native filters; unsupported transforms reject the whole update. */
export class FilterChain {
  private constructor(
    private readonly filters: Filter[],
    private readonly configurationBytes: Uint8Array,
  ) {}

  static compile(configuration: FiltersConfiguration): FilterChain {
    const filters = configuration.filters.map((filter) => {
      if (!filter.matcher || !filter.transforms.length)
        throw new Error('invalid browser filter configuration');
      const transforms: Transform[] = filter.transforms.map((transform) => {
        switch (transform.transformType.case) {
          case 'captureField': {
            const name = transform.transformType.value.name;
            if (!name) throw new Error('empty browser capture field name');
            return (log) => {
              const source = log.matchingFields;
              if (
                !source ||
                !Object.prototype.hasOwnProperty.call(source, name)
              )
                return;
              assignField(log.fields, name, source[name]);
              delete source[name];
            };
          }
          case 'setField': {
            const config = transform.transformType.value;
            if (
              !config.name ||
              (config.fieldType !==
                Filter_Transform_SetField_FieldType.CAPTURED &&
                config.fieldType !==
                  Filter_Transform_SetField_FieldType.MATCHING_ONLY) ||
              !config.value ||
              config.value.value.case === undefined ||
              (config.value.value.case === 'existingField' &&
                !config.value.value.value.name)
            )
              throw new Error('invalid browser set-field transform');
            const name = config.name;
            const source = config.value.value;
            return (log) => {
              if (
                !config.allowOverride &&
                matchableField(log, name) !== undefined
              )
                return;
              const value =
                source.case === 'stringValue'
                  ? source.value
                  : source.case === 'existingField'
                    ? stringValue(log, source.value.name)
                    : undefined;
              if (value === undefined) return;
              const target =
                config.fieldType ===
                Filter_Transform_SetField_FieldType.CAPTURED
                  ? captured(log)
                  : matchingOnly(log);
              assignField(target, name, value);
            };
          }
          case 'removeField': {
            const name = transform.transformType.value.name;
            if (!name) throw new Error('empty browser remove-field name');
            return (log) => {
              delete log.fields[name];
              if (log.matchingFields) delete log.matchingFields[name];
            };
          }
          case 'regexMatchAndSubstituteField': {
            const config = transform.transformType.value;
            const scrub = compileRegexReplace(
              config.pattern,
              config.substitution,
            );
            function* scrubField(
              fields: Fields | undefined,
              name: string,
            ): RegexEvaluation<void> {
              const value = fields?.[name];
              if (!fields || typeof value !== 'string') return;
              assignField(fields, name, yield* scrub.evaluate(value));
            }
            switch (config.scrubbingTarget.case) {
              case 'name': {
                const name = config.scrubbingTarget.value;
                if (!name) throw new Error('empty browser scrub field name');
                return function* (log) {
                  yield* scrubField(log.fields, name);
                  yield* scrubField(log.matchingFields, name);
                };
              }
              case 'messageBody': {
                if (!config.scrubbingTarget.value)
                  throw new Error('browser message scrub target must be true');
                return function* (log) {
                  log.message = yield* scrub.evaluate(log.message);
                };
              }
              case 'globalScrub': {
                const ignored = new Set(
                  config.scrubbingTarget.value.ignoredFields,
                );
                return function* (log) {
                  for (const name of Object.keys(log.fields))
                    if (!ignored.has(name)) yield* scrubField(log.fields, name);
                  for (const name of Object.keys(log.matchingFields ?? {}))
                    if (!ignored.has(name))
                      yield* scrubField(log.matchingFields, name);
                  log.message = yield* scrub.evaluate(log.message);
                };
              }
              default:
                throw new Error('missing browser regex scrub target');
            }
          }
          default:
            throw new Error('unknown browser filter transform');
        }
      });
      return { matcher: compileLogMatcher(filter.matcher), transforms };
    });
    return new FilterChain(
      filters,
      toBinary(FiltersConfigurationSchema, configuration),
    );
  }

  toBytes(): Uint8Array {
    return this.configurationBytes.slice();
  }

  apply(log: BrowserLog, state: ReadonlyMap<string, string>): void {
    finishRegex(this.evaluate(log, state));
  }

  *evaluate(
    log: BrowserLog,
    state: ReadonlyMap<string, string>,
  ): RegexEvaluation<void> {
    for (const filter of this.filters) {
      if (!(yield* evaluateMatcher(log, filter.matcher, undefined, state)))
        continue;
      for (const transform of filter.transforms) {
        const evaluation = transform(log);
        if (evaluation) yield* evaluation;
      }
    }
  }
}
