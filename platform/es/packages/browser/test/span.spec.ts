// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { fromBinary } from '@bufbuild/protobuf';
import { encodeCaptureUpload, initialize } from '../src/index.js';
import {
  LogSchema,
  LogType,
} from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';

function browserGlobals(): void {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const storage = (values: Map<string, string>) => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage(local),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage(session),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      location: { origin: 'https://example.test' },
      opener: null,
      navigation: {
        currentEntry: { key: 'entry' },
        entries: () => [{ key: 'entry' }],
      },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
    configurable: true,
  });
}

describe('OUT-03 manual spans', () => {
  it('emits one native-compatible start/end pair with parent, result, and duration', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `span-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    const parentSpanId = crypto.randomUUID();
    const startTimeMs = Date.now() - 234;
    const span = sdk.startSpan('checkout', {
      level: 'debug',
      fields: { cart: 'one', _span_type: 'wrong' },
      parentSpanId,
      startTimeMs,
    });
    expect(span).toBeDefined();
    await span!.end('success', { cart: 'two' }, startTimeMs + 234);
    await span!.end('failure');
    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(logs).toHaveLength(2);
    expect(logs.map((log) => log.logType)).toEqual([
      LogType.SPAN,
      LogType.SPAN,
    ]);
    expect(logs.map((log) => log.timestampMs)).toEqual([
      startTimeMs,
      startTimeMs + 234,
    ]);
    expect(logs[0].fields).toMatchObject({
      _span_id: span!.id,
      _span_name: 'checkout',
      _span_type: 'start',
      _span_parent_id: parentSpanId,
      cart: 'one',
    });
    expect(logs[1].fields).toMatchObject({
      _span_id: span!.id,
      _span_name: 'checkout',
      _span_type: 'end',
      _duration_ms: '234',
      _result: 'success',
      cart: 'two',
    });
    const encoded = encodeCaptureUpload(batch, logs, sdk.installationId);
    if (encoded.requestType.case !== 'logUpload')
      throw new Error('missing log upload');
    expect(
      encoded.requestType.value.protoLogs.map(
        (bytes) => fromBinary(LogSchema, bytes).logType,
      ),
    ).toEqual([LogType.SPAN, LogType.SPAN]);
    await sdk.shutdown();
  });

  it('uses the end event time for a backdated span without an explicit end', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `span-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    const now = Date.now();
    const wallClock = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const span = sdk.startSpan('checkout', { startTimeMs: now - 5000 });
      await span!.end('success');
      const logs = await sdk.readCapture(await sdk.capture());
      expect(logs.map((log) => log.timestampMs)).toEqual([now - 5000, now]);
      expect(logs[1].fields._duration_ms).toBe('5000');
    } finally {
      wallClock.mockRestore();
      await sdk.shutdown();
    }
  });

  it.each(['implicit', 'explicit'] as const)(
    'records the end after a reserved span’s %s start with one staging slot',
    async (start) => {
      browserGlobals();
      const sdk = await initialize({
        appId: `span-${crypto.randomUUID()}`,
        endpoint: 'https://example.test',
        webSocketUrl: null,
        apiKey: 'test-key',
        maxStagedLogs: 1,
      });
      const endTime = Date.now();
      const wallClock = jest.spyOn(Date, 'now').mockReturnValue(endTime);
      try {
        const span = sdk.reserveSpan('checkout', {
          startTimeMs: endTime - 250,
        })!;
        if (start === 'explicit') void span.start();
        const ended = span.end('success');
        wallClock.mockReturnValue(endTime + 5000);
        await ended;

        const logs = await sdk.readCapture(await sdk.capture());
        expect(logs.map((log) => log.timestampMs)).toEqual([
          endTime - 250,
          endTime,
        ]);
        expect(logs.map((log) => log.fields)).toEqual([
          expect.objectContaining({ _span_id: span.id, _span_type: 'start' }),
          expect.objectContaining({
            _span_id: span.id,
            _span_type: 'end',
            _duration_ms: '250',
          }),
        ]);
        expect(sdk.getStatus().diagnosticCounts.log_staging_limit ?? 0).toBe(0);
      } finally {
        wallClock.mockRestore();
        await sdk.shutdown();
      }
    },
  );

  it('timestamps an implicit start at reservation even when neither record writes until later', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `span-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      maxStagedLogs: 1,
    });
    const reservedAt = Date.now();
    const wallClock = jest.spyOn(Date, 'now').mockReturnValue(reservedAt);
    const monotonicClock = jest.spyOn(performance, 'now').mockReturnValue(1000);
    try {
      const span = sdk.reserveSpan('checkout')!;
      wallClock.mockReturnValue(reservedAt + 200);
      monotonicClock.mockReturnValue(1200);
      const ending = span.end('success');
      wallClock.mockReturnValue(reservedAt + 300);
      monotonicClock.mockReturnValue(1300);
      await ending;

      const logs = await sdk.readCapture(await sdk.capture());
      expect(logs.map(({ timestampMs }) => timestampMs)).toEqual([
        reservedAt,
        reservedAt + 200,
      ]);
      expect(logs[1].fields._duration_ms).toBe('200');
    } finally {
      monotonicClock.mockRestore();
      wallClock.mockRestore();
      await sdk.shutdown();
    }
  });

  it.each([1, 2])(
    'queues a reserved span end before the next log with %i staging slots',
    async (maxStagedLogs) => {
      browserGlobals();
      const sdk = await initialize({
        appId: `span-${crypto.randomUUID()}`,
        endpoint: 'https://example.test',
        webSocketUrl: null,
        apiKey: 'test-key',
        maxStagedLogs,
      });
      try {
        const span = sdk.reserveSpan('checkout')!;
        await span.start();
        await Promise.all([span.end('success'), sdk.log('info', 'after span')]);

        const logs = await sdk.readCapture(await sdk.capture());
        expect(
          logs.map(({ fields, message }) => fields._span_type ?? message),
        ).toEqual(
          maxStagedLogs === 1
            ? ['start', 'end']
            : ['start', 'end', 'after span'],
        );
      } finally {
        await sdk.shutdown();
      }
    },
  );
});
