// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { record } from '@rrweb/record';
import { EventType, type eventWithTime } from '@rrweb/types';
import { deflateSync } from 'fflate';
import { generateId } from './id.js';
import {
  createReplaySanitizer,
  mask,
  REPLAY_BLOCK_SELECTOR,
} from './replay-privacy.js';
import { safeCall } from './safe-call.js';

/** Forward as a REPLAY log. A batch can span several logs. */
export interface ReplayLog {
  type: 'sessionReplay';
  level: 'info';
  message: 'Screen captured';
  timestamp: number;
  parentSpanId?: string;
  fields: {
    rrweb: string;
    rrweb_recording_id: string;
    rrweb_sequence: string;
    rrweb_baseline?: string;
    rrweb_part: string;
    rrweb_parts: string;
  };
}

// Keep encoded parts and framing below the core SDK's default replay log limit.
const PART_BYTES = 378 * 1024;
const BASE64_CHUNK_BYTES = 18 * 1024;
const MAX_BATCH_BYTES = 16 * 1024 * 1024;
const LOG_OVERHEAD_BYTES = 512;
let recording = false;

function encodeBase64(bytes: Uint8Array): string {
  let encoded = '';
  // Keep each call below the browser's argument limit. All but the last
  // slice are a multiple of three, so concatenating base64 is lossless.
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const slice = bytes.subarray(offset, offset + BASE64_CHUNK_BYTES);
    encoded += btoa(String.fromCharCode(...slice));
  }
  return encoded;
}

interface ReplayLogSink {
  (log: ReplayLog): void;
  batch?(
    logs: Iterable<ReplayLog>,
    bytes: number,
    resize?: (fieldBytes: number) => Iterable<ReplayLog>,
  ): void;
  maxLogBytes?: number;
}

/** Start after the host enables replay. Import this entry separately from the other collectors. */
export function startReplay(
  emit: ReplayLogSink,
  getPageSpanId?: () => string | undefined,
  {
    captureStyles = true,
    maxPartBytes = PART_BYTES,
  }: {
    captureStyles?: boolean;
    /** A multiple of three that fits the host transport's per-log budget. */
    maxPartBytes?: number;
  } = {},
) {
  if (
    !Number.isSafeInteger(maxPartBytes) ||
    maxPartBytes <= 0 ||
    maxPartBytes % 3
  )
    throw new Error(
      'bitdrift replay part size must be a positive multiple of three',
    );
  function partBytesFor(
    maxLogBytes?: number,
    overhead = LOG_OVERHEAD_BYTES,
  ): number {
    const partBytes =
      maxLogBytes === undefined
        ? maxPartBytes
        : Math.min(maxPartBytes, Math.floor((maxLogBytes - overhead) / 4) * 3);
    if (partBytes <= 0)
      throw new Error('bitdrift replay log budget is too small');
    return partBytes;
  }
  const defaultPartBytes = partBytesFor(emit.maxLogBytes);
  if (recording) throw new Error('bitdrift replay is already running');
  const recordingId = generateId();
  const encoder = new TextEncoder();
  const sanitizer = createReplaySanitizer(captureStyles, enqueue);
  let sequence = 0;
  let baseline: string | undefined;
  let events: string[] = [];
  let length = 0;
  let timestamp = 0;
  let parentSpanId: string | undefined;
  let timer: number | undefined;
  let stopped = false;

  function flush() {
    window.clearTimeout(timer);
    timer = undefined;
    if (!events.length) return;
    const bytes = encoder.encode('[' + events.join(',') + ']');
    events = [];
    length = 0;
    const batch = String(sequence++);
    if (bytes.length > MAX_BATCH_BYTES) return;
    const batchTimestamp = timestamp;
    const batchParentSpanId = parentSpanId;
    const batchBaseline = baseline;
    // Large styled snapshots can exceed the SDK staging budget before the
    // recorder finishes emitting their parts. Compress the batch first so it
    // enters the queue in fewer, smaller logs.
    const compressed =
      bytes.length >= BASE64_CHUNK_BYTES ? deflateSync(bytes) : bytes;
    const header = 'deflate:' + bytes.length + ':';
    const useCompression = compressed.length + header.length < bytes.length;
    const payload = useCompression ? compressed : bytes;
    function partFields(
      rrweb: string,
      part: number,
      count: number,
    ): ReplayLog['fields'] {
      return {
        rrweb,
        rrweb_recording_id: recordingId,
        rrweb_sequence: batch,
        ...(batchBaseline === undefined
          ? {}
          : { rrweb_baseline: batchBaseline }),
        rrweb_part: String(part),
        rrweb_parts: String(count),
      };
    }
    function* parts(partBytes: number): IterableIterator<ReplayLog> {
      const count = Math.ceil(payload.length / partBytes);
      for (let part = 0; part < count; part++) {
        const encoded = encodeBase64(
          payload.subarray(part * partBytes, (part + 1) * partBytes),
        );
        yield {
          type: 'sessionReplay',
          level: 'info',
          message: 'Screen captured',
          timestamp: batchTimestamp,
          parentSpanId: batchParentSpanId,
          fields: partFields(
            useCompression && part === 0 ? header + encoded : encoded,
            part,
            count,
          ),
        };
      }
    }
    if (emit.batch) {
      emit.batch(parts(defaultPartBytes), payload.length, (fieldBytes) => {
        // Budget for the widest part index and the compression header on part zero.
        const metadata = partFields(
          useCompression ? header : '',
          payload.length,
          payload.length,
        );
        const fields = withPageSpan(metadata, batchParentSpanId);
        // The core includes the field object's braces. Reserve a comma after its common fields.
        const overhead = encoder.encode(JSON.stringify(fields)).byteLength - 1;
        return parts(partBytesFor(fieldBytes, overhead));
      });
    } else for (const log of parts(defaultPartBytes)) safeCall(() => emit(log));
  }

  function enqueue(raw: eventWithTime) {
    if (stopped) return;
    const event = sanitizer.sanitize(raw);
    if (!event) return;
    const page = getPageSpanId?.();
    if (event.type === EventType.Meta || page !== parentSpanId) flush();
    if (!events.length) {
      timestamp = event.timestamp;
      parentSpanId = page;
      timer = window.setTimeout(flush, 1000);
    }
    const json = JSON.stringify(event);
    length += json.length;
    events.push(json);
    if (event.type === EventType.FullSnapshot) baseline = String(sequence);
    if (
      event.type === EventType.FullSnapshot ||
      length >= BASE64_CHUNK_BYTES ||
      events.length >= 100
    )
      flush();
  }

  recording = true;
  const stopRecorder = safeCall(() =>
    record({
      emit: (event) => safeCall(() => enqueue(event)),
      recordAfter: 'DOMContentLoaded',
      checkoutEveryNms: 60000,
      maskAllInputs: true,
      maskTextSelector: '*',
      blockSelector: REPLAY_BLOCK_SELECTOR,
      slimDOMOptions: true,
      inlineStylesheet: captureStyles,
      // rrweb also applies maskTextSelector to edits of a style's text node.
      maskTextFn: (text, parent) =>
        captureStyles && parent?.localName === 'style' ? text : mask(text),
      inlineImages: false,
      recordCanvas: false,
      collectFonts: false,
      recordCrossOriginIframes: false,
    }),
  );
  if (!stopRecorder) {
    sanitizer.disconnect();
    recording = false;
    window.clearTimeout(timer);
    throw new Error('bitdrift could not start replay');
  }
  function flushRecording() {
    sanitizer.flushCanvasRefresh();
    flush();
  }
  function visibility() {
    if (document.hidden) flushRecording();
  }
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', flushRecording);
  return {
    flush: flushRecording,
    takeSnapshot() {
      if (!stopped) record.takeFullSnapshot(true);
    },
    stop() {
      if (stopped) return;
      sanitizer.flushCanvasRefresh();
      stopped = true;
      sanitizer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', flushRecording);
      safeCall(stopRecorder);
      try {
        flush();
      } finally {
        recording = false;
      }
    },
  };
}

type RecorderOptions = NonNullable<Parameters<typeof startReplay>[2]>;

interface ReplayEvent {
  timestamp: number;
  fields: Record<string, string>;
}

interface ReplayEventSink {
  (log: ReplayEvent): void;
  batch?(
    logs: Iterable<ReplayEvent>,
    bytes: number,
    resize?: (fieldBytes: number) => Iterable<ReplayEvent>,
  ): void;
  maxLogBytes?: number;
}

interface ReplayTarget {
  registerReplayRecorder(
    start: (emit: ReplayEventSink) => ReturnType<typeof startReplay>,
  ): () => void;
}

function withPageSpan(
  fields: ReplayLog['fields'],
  parentSpanId?: string,
): ReplayEvent['fields'] {
  return parentSpanId ? { ...fields, _span_parent_id: parentSpanId } : fields;
}

function toReplayEvent({
  timestamp,
  fields,
  parentSpanId,
}: ReplayLog): ReplayEvent {
  return {
    timestamp,
    fields: withPageSpan(fields, parentSpanId),
  };
}

/** Attach the rrweb recorder to the core SDK's opt-in session replay lifecycle. */
export function registerReplay(
  sdk: ReplayTarget,
  options: RecorderOptions & { getPageSpanId?: () => string | undefined } = {},
): () => void {
  return sdk.registerReplayRecorder((emit) => {
    const sink: ReplayLogSink = (log) => emit(toReplayEvent(log));
    sink.maxLogBytes = emit.maxLogBytes;
    if (emit.batch) {
      sink.batch = (logs, bytes, resize) => {
        function* events(
          logs: Iterable<ReplayLog>,
        ): IterableIterator<ReplayEvent> {
          for (const log of logs) yield toReplayEvent(log);
        }
        emit.batch?.(
          events(logs),
          bytes,
          resize && ((fieldBytes) => events(resize(fieldBytes))),
        );
      };
    }
    return startReplay(sink, options.getPageSpanId, options);
  });
}
