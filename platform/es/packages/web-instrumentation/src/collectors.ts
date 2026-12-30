// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { sanitizeEventUrls } from './event-privacy.js';
import { safeCall } from './safe-call.js';
import type {
  InstrumentationEvent,
  InstrumentationEventSanitizer,
  QueryParameterCapture,
} from './types.js';

export type EventSink = (event: InstrumentationEvent) => void;

export type CollectorOptions = {
  getPageSpanId: () => string | null;
  ignoreConsole?: (value: unknown) => boolean;
  ignoreRequest?: (url: string) => boolean;
  captureQueryParameters?: QueryParameterCapture;
  sanitizeEvent?: InstrumentationEventSanitizer;
  originalConsole?: Pick<
    Console,
    'log' | 'warn' | 'error' | 'info' | 'debug' | 'trace'
  >;
};

let active:
  | { sink: EventSink; options: CollectorOptions; cleanup: (() => void)[] }
  | undefined;
let sending = false;

export function bindCollectors(
  sink: EventSink,
  options: CollectorOptions,
): () => void {
  if (active)
    throw new Error('bitdrift auto-instrumentation is already running');
  if (Array.isArray(options.captureQueryParameters)) {
    options = {
      ...options,
      captureQueryParameters: [...options.captureQueryParameters],
    };
  }
  const attachment = { sink, options, cleanup: [] as (() => void)[] };
  active = attachment;

  return () => {
    if (active !== attachment) return;
    active = undefined;
    for (const cleanup of attachment.cleanup.reverse()) safeCall(cleanup);
  };
}

export function collectorOptions(): CollectorOptions | undefined {
  return active?.options;
}

// The handle is captured when a wrapper or asynchronous observer is installed.
export function isAttachmentActive(): () => boolean {
  const attachment = active;
  return () => attachment !== undefined && active === attachment;
}

export function onStop(cleanup: () => void): void {
  active?.cleanup.push(cleanup);
}

export function listen<E extends Event>(
  target: EventTarget,
  type: string,
  handler: (event: E) => void,
  capture = false,
): void {
  const isActive = isAttachmentActive();
  const listener = (event: Event) => {
    if (isActive()) safeCall(() => handler(event as E));
  };
  target.addEventListener(type, listener, capture);
  onStop(() => target.removeEventListener(type, listener, capture));
}

export function patch<T extends object, K extends keyof T>(
  target: T,
  key: K,
  replacement: T[K],
): void {
  const original = target[key];
  target[key] = replacement;
  onStop(() => {
    if (target[key] === replacement) target[key] = original;
  });
}

type EventInput<T> = T extends InstrumentationEvent
  ? Omit<T, 'timestamp'> & { timestamp?: number }
  : never;

export function createEvent(
  event: EventInput<InstrumentationEvent>,
): InstrumentationEvent {
  const parentSpanId =
    event.type === 'pageView' ? undefined : active?.options.getPageSpanId();
  return {
    ...event,
    parentSpanId: event.parentSpanId ?? parentSpanId ?? undefined,
    timestamp: event.timestamp ?? Date.now(),
  };
}

export function withoutCollecting<T>(callback: () => T): T {
  const wasSending = sending;
  sending = true;
  try {
    return callback();
  } finally {
    sending = wasSending;
  }
}

export function emit(event: InstrumentationEvent): void {
  if (!active || sending) return;
  const { sink, options } = active;
  withoutCollecting(() =>
    safeCall(() => {
      if (
        (event.type === 'networkRequest' || event.type === 'resourceError') &&
        options.ignoreRequest?.(event.url)
      )
        return;

      const safeEvent = sanitizeEventUrls(
        event,
        options.captureQueryParameters,
      );
      const sanitized = options.sanitizeEvent
        ? options.sanitizeEvent(safeEvent)
        : safeEvent;
      if (sanitized) sink(sanitized);
    }),
  );
}
