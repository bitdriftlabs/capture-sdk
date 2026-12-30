// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { withoutCollecting } from './collectors.js';
import {
  allCollectors,
  startInstrumentation,
  type InstrumentationConfig,
  type InstrumentationEvent,
  type InstrumentationEventSanitizer,
  type QueryParameterCapture,
} from './index.js';

export type {
  InstrumentationConfig,
  InstrumentationEvent,
  InstrumentationEventSanitizer,
  QueryParameterCapture,
} from './index.js';

type Level = 'trace' | 'debug' | 'info' | 'warning' | 'error';
type Field =
  | string
  | number
  | boolean
  | null
  | Field[]
  | { [name: string]: Field };
type Fields = Record<string, Field>;

interface PageSpan {
  readonly id: string;
  end(result: 'success', fields: Fields, timestampMs: number): Promise<void>;
}

interface ReservedPageSpan extends PageSpan {
  start(): Promise<void>;
}

type PageSpanOptions = { startTimeMs: number; fields: Fields };

/** The part of BrowserCapture used by the standalone bundle. */
export interface InstrumentationTarget {
  withLogCapacity?<T>(submit: () => T): Promise<T>;
  log(
    level: Level,
    message: string,
    fields: Fields,
    options: { timestampMs: number },
  ): Promise<void>;
  startSpan(name: string, options: PageSpanOptions): PageSpan | undefined;
  reserveSpan?(
    name: string,
    options: PageSpanOptions,
  ): ReservedPageSpan | undefined;
}

export interface BrowserInstrumentationOptions {
  /** All WebView collector categories are enabled unless explicitly disabled. */
  collectors?: InstrumentationConfig;
  /** Return true to exclude an app's own telemetry endpoints from network capture. */
  ignoreRequest?: (url: string) => boolean;
  /** Capture all query parameters with true, or only the listed names. Defaults to false. */
  captureQueryParameters?: QueryParameterCapture;
  /** Further sanitize an event before it is queued. Return undefined to drop it. */
  sanitizeEvent?: InstrumentationEventSanitizer;
}

/** Keep counters and classifications while omitting free-form diagnostics. */
export function omitDiagnosticDetails(
  event: InstrumentationEvent,
): InstrumentationEvent {
  switch (event.type) {
    case 'error':
      return { ...event, message: undefined };
    case 'promiseRejection':
      return { ...event, reason: undefined };
    case 'networkRequest': {
      const timing = event.timing && { ...event.timing };
      if (timing) delete timing.serverTiming;
      return { ...event, error: undefined, timing };
    }
    case 'longTask':
      return { ...event, attribution: undefined };
    case 'webVital':
      return { ...event, metric: { ...event.metric, entries: [] } };
    default:
      return event;
  }
}

const MAX_STAGED_EVENTS = 256;
const MAX_STAGED_BYTES = 256 * 1024;
const MAX_PAGE_SPANS = 256;

interface StagedEvent {
  event: InstrumentationEvent;
  bytes: number;
}

/** Start capturing now. Attach the core SDK after initialization, then stop when finished. */
export function startBrowserInstrumentation(
  options: BrowserInstrumentationOptions = {},
) {
  const staging: StagedEvent[] = [];
  const encoder = new TextEncoder();
  const spans = new Map<
    string,
    PageSpan & Partial<Pick<ReservedPageSpan, 'start'>>
  >();
  let stagedBytes = 0;
  let stagedPage: StagedEvent | undefined;
  let target: InstrumentationTarget | undefined;
  let draining: Promise<void> | undefined;
  let attaching = false;
  let stopped = false;
  let stopping: Promise<void> | undefined;

  function spanOptions(
    event: Extract<InstrumentationEvent, { type: 'pageView' }>,
  ): PageSpanOptions {
    return {
      fields: { url: event.url, reason: event.reason },
      startTimeMs: event.timestamp,
    };
  }

  function rememberSpan(
    id: string,
    span: PageSpan & Partial<Pick<ReservedPageSpan, 'start'>>,
  ) {
    spans.set(id, span);
    if (spans.size > MAX_PAGE_SPANS) {
      const oldest = spans.keys().next().value;
      if (oldest !== undefined) spans.delete(oldest);
    }
  }

  function forward(event: InstrumentationEvent, sdk: InstrumentationTarget) {
    if (event.type === 'pageView') {
      if (event.action === 'start') {
        const reserved = spans.get(event.spanId);
        if (reserved) return reserved.start?.().catch(() => undefined);
        const span = sdk.startSpan('web_page_view', spanOptions(event));
        if (span) rememberSpan(event.spanId, span);
      } else {
        return spans
          .get(event.spanId)
          ?.end(
            'success',
            {
              url: event.url,
              end_reason: event.reason,
            },
            event.timestamp,
          )
          .catch(() => undefined);
      }
      return;
    }

    const { type, timestamp, parentSpanId, ...payload } = event;
    const parent = parentSpanId ? spans.get(parentSpanId) : undefined;
    // Match the bridge's JSON representation, including PerformanceEntry.toJSON().
    const fields: Fields = JSON.parse(JSON.stringify(payload));
    if (parent) fields._span_parent_id = parent.id;
    let level: Level = 'info';
    if (type === 'console') {
      level =
        event.level === 'warn'
          ? 'warning'
          : event.level === 'log'
            ? 'info'
            : event.level;
    } else if (
      type === 'error' ||
      type === 'promiseRejection' ||
      type === 'resourceError'
    ) {
      level = 'error';
    }
    return sdk
      .log(level, 'web_' + type, fields, { timestampMs: timestamp })
      .catch(() => undefined);
  }

  function drain(sdk: InstrumentationTarget): Promise<void> {
    draining ??= Promise.resolve()
      .then(async () => {
        let forwardedPage: StagedEvent | undefined;
        while (target === sdk && staging.length) {
          // If the bounded queue evicted the current page start, send it first
          // so subsequent events can still be linked to that page.
          const page = stagedPage;
          const pinned =
            page && page !== forwardedPage && !staging.includes(page);
          const entry = pinned ? page : staging.shift()!;
          if (!pinned) stagedBytes -= entry.bytes;
          if (entry === page) forwardedPage = entry;

          const submit = () =>
            withoutCollecting(() => {
              if (target === sdk) return forward(entry.event, sdk);
            });
          if (sdk.withLogCapacity) await sdk.withLogCapacity(submit);
          else await submit();
        }
        stagedPage = undefined;
      })
      .finally(() => {
        draining = undefined;
        if (!stopped && target === sdk && staging.length)
          void drain(sdk).catch(stop);
      });
    return draining;
  }

  const collectors = startInstrumentation(
    { ...allCollectors, ...options.collectors },
    (event) => {
      const json = JSON.stringify(event);
      const bytes = encoder.encode(json).byteLength;
      if (bytes > MAX_STAGED_BYTES) return;
      const entry: StagedEvent = { event: JSON.parse(json), bytes };
      if (event.type === 'pageView') {
        stagedPage = event.action === 'start' ? entry : undefined;
        if (event.action === 'start') {
          const span = target?.reserveSpan?.(
            'web_page_view',
            spanOptions(event),
          );
          if (span) rememberSpan(event.spanId, span);
        }
      }
      staging.push(entry);
      stagedBytes += bytes;
      while (
        staging.length > MAX_STAGED_EVENTS ||
        stagedBytes > MAX_STAGED_BYTES
      ) {
        stagedBytes -= staging.shift()!.bytes;
      }
      if (target && !draining) void drain(target).catch(stop);
    },
    {
      ignoreRequest: options.ignoreRequest,
      captureQueryParameters: options.captureQueryParameters,
      sanitizeEvent: options.sanitizeEvent,
    },
  );

  function clear() {
    staging.length = 0;
    stagedBytes = 0;
    stagedPage = undefined;
    spans.clear();
    target = undefined;
  }

  /** Detach collectors immediately and wait for accepted telemetry to drain. */
  function stop(): Promise<void> {
    if (stopping) return stopping;
    stopped = true;
    collectors.stop();
    const sdk = target;
    if (sdk) {
      const finish = async () => {
        // A drain that just finished may settle after stop queued the page end.
        do {
          await drain(sdk);
        } while (staging.length);
      };
      stopping = finish().then(clear, clear);
    } else {
      clear();
      stopping = Promise.resolve();
    }
    return stopping;
  }

  return {
    async attach(
      sdk: InstrumentationTarget | PromiseLike<InstrumentationTarget>,
    ): Promise<void> {
      if (stopped || attaching || target)
        throw new Error('bitdrift instrumentation cannot attach');
      attaching = true;
      try {
        const ready = await sdk;
        if (stopped) return;
        target = ready;
        await drain(ready);
      } catch (error) {
        void stop();
        throw error;
      } finally {
        attaching = false;
      }
    },
    getPageSpanId() {
      const id = collectors.getPageSpanId();
      return id ? spans.get(id)?.id : undefined;
    },
    stop,
  };
}
