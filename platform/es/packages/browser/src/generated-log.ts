// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Resolves fields for workflow-generated events from fixed, current, and saved
 * values. Evaluates configured expressions before the SDK persists and feeds
 * each generated event into the normal log processing path.
 */

import { matchableField, type BrowserLog, type Fields } from './types.js';
import type {
  GeneratedFieldExpression,
  GeneratedValueReference,
} from './workflow.js';

function reference(
  log: BrowserLog,
  value: GeneratedValueReference,
  savedFields: Readonly<Record<string, string>>,
  savedTimestamps: Readonly<Record<string, number>>,
): string | undefined {
  switch (value.type) {
    case 'fixed':
      return value.value;
    case 'currentField': {
      const field = matchableField(log, value.key);
      return typeof field === 'string' || typeof field === 'number'
        ? String(field)
        : undefined;
    }
    case 'savedField':
      return savedFields[value.id];
    case 'savedTimestamp':
      return savedTimestamps[value.id]?.toString();
    case 'uuid':
      return crypto.randomUUID();
  }
}

function float(value: string | undefined): number {
  if (value === undefined) return NaN;
  if (/^[+-]?nan$/i.test(value)) return NaN;
  if (/^[+-]?(?:inf|infinity)$/i.test(value))
    return value.startsWith('-') ? -Infinity : Infinity;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value))
    return NaN;
  return Number(value);
}

function floatString(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return 'inf';
  if (value === -Infinity) return '-inf';
  return String(value);
}

function expression(
  log: BrowserLog,
  value: GeneratedFieldExpression,
  savedFields: Readonly<Record<string, string>>,
  savedTimestamps: Readonly<Record<string, number>>,
): string | undefined {
  if (value.type === 'single')
    return reference(log, value.value, savedFields, savedTimestamps);
  const lhs = float(reference(log, value.lhs, savedFields, savedTimestamps));
  const rhs = float(reference(log, value.rhs, savedFields, savedTimestamps));
  switch (value.type) {
    case 'subtract':
      return floatString(lhs - rhs);
    case 'add':
      return floatString(lhs + rhs);
    case 'multiply':
      return floatString(lhs * rhs);
    case 'divide':
      return floatString(lhs / rhs);
  }
}

/** Native generated fields are strings; missing single references are omitted. */
export function resolveGeneratedFields(
  log: BrowserLog,
  fields: Array<{ name: string; expression: GeneratedFieldExpression }>,
  savedFields: Readonly<Record<string, string>> = {},
  savedTimestamps: Readonly<Record<string, number>> = {},
): Fields {
  const result: Fields = {};
  for (const field of fields) {
    const value = expression(
      log,
      field.expression,
      savedFields,
      savedTimestamps,
    );
    if (value !== undefined) result[field.name] = value;
  }
  return result;
}
