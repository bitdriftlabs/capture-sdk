// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Implements the public manual span handle. Emits start and end events with
 * shared span identifiers, parent links, duration, and result, and ensures an
 * explicit end only records one terminal event.
 */

import type { Fields } from './types.js';

export type SpanResult = 'success' | 'failure' | 'canceled' | 'unknown';

export interface SpanOptions {
  level?: 'trace' | 'debug' | 'info' | 'warning' | 'error' | 'critical';
  fields?: Fields;
  startTimeMs?: number;
  parentSpanId?: string;
}

type Emit = (fields: Fields, timestampMs?: number) => Promise<void>;

function monotonicNow(): number {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** A manually recorded operation represented by native-compatible start/end logs. */
export class BrowserSpan {
  readonly id = crypto.randomUUID();
  readonly name: string;
  readonly parentSpanId?: string;
  private readonly startedAt = monotonicNow();
  private ended = false;
  private started = false;
  private startWrite?: Promise<void>;
  private readonly startFields: Fields;

  constructor(
    name: string,
    private readonly emit: Emit,
    options: SpanOptions = {},
    private readonly deferStart = false,
  ) {
    this.name = name;
    this.parentSpanId = options.parentSpanId;
    this.startFields = {
      ...options.fields,
      _span_id: this.id,
      _span_name: name,
      _span_type: 'start',
      ...(options.parentSpanId
        ? { _span_parent_id: options.parentSpanId }
        : {}),
    };
    this.customStartTimeMs = options.startTimeMs;
    if (!deferStart) void this.start().catch(() => undefined);
  }

  private readonly customStartTimeMs?: number;

  start(): Promise<void> {
    if (this.started) return this.startWrite ?? Promise.resolve();
    this.started = true;
    this.startWrite = this.emit(this.startFields, this.customStartTimeMs);
    return this.startWrite;
  }

  end(
    result: SpanResult,
    fields: Fields = {},
    endTimeMs?: number,
  ): Promise<void> {
    if (this.ended) return Promise.resolve();
    this.ended = true;
    const normalizedEndTimeMs =
      endTimeMs !== undefined && Number.isFinite(endTimeMs)
        ? endTimeMs
        : this.customStartTimeMs !== undefined || this.deferStart
          ? Date.now()
          : undefined;
    const normalizedResult: SpanResult = [
      'success',
      'failure',
      'canceled',
      'unknown',
    ].includes(result)
      ? result
      : 'unknown';
    const durationMs =
      this.customStartTimeMs !== undefined && normalizedEndTimeMs !== undefined
        ? normalizedEndTimeMs - this.customStartTimeMs
        : monotonicNow() - this.startedAt;
    const endFields = {
      ...this.startFields,
      ...fields,
      _span_id: this.id,
      _span_name: this.name,
      _span_type: 'end',
      _duration_ms: String(durationMs),
      _result: normalizedResult,
    };
    const emitEnd = () => this.emit(endFields, normalizedEndTimeMs);
    return this.deferStart
      ? this.start()
          .catch(() => undefined)
          .then(emitEnd)
      : emitEnd();
  }
}
