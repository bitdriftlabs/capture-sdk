// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  ClientApiProto as Api,
  IndexedDbLogStore,
  MemoryLogStore,
} from '../src/index.js';
import { LogSchema } from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import type { BrowserLog } from '../src/types.js';
import { CaptureUploader } from '../src/upload.js';

const log = (id: string, sessionId: string): BrowserLog => ({
  id,
  sessionId,
  tabId: `tab-${id}`,
  timestampMs: 100,
  level: 'info',
  message: id,
  fields: {},
  bytes: 100,
});

function ack(uploadUuid: string): Api.ApiResponse {
  return create(Api.ApiResponseSchema, {
    responseType: {
      case: 'logUpload',
      value: create(Api.LogUploadResponseSchema, { uploadUuid }),
    },
  });
}

function intentDecision(
  intentUuid: string,
  decision: 'drop' | 'uploadImmediately',
): Api.ApiResponse {
  return create(Api.ApiResponseSchema, {
    responseType: {
      case: 'logUploadIntent',
      value: create(Api.LogUploadIntentResponseSchema, {
        intentUuid,
        decision: {
          case: decision,
          value: create(
            decision === 'drop'
              ? Api.LogUploadIntentResponse_DropSchema
              : Api.LogUploadIntentResponse_UploadImmediatelySchema,
          ),
        },
      }),
    },
  });
}

describe('BUF-05/NET-02 recoverable capture delivery', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(100));
  afterEach(() => jest.useRealTimers());

  it('negotiates workflow capture intent, honors drop, and retains a stable retry ID', async () => {
    const store = new MemoryLogStore(10, 1000);
    await store.append(log('a', 'session-a'));
    const firstBatch = await store.capture('session-a', 100, {
      type: 'workflow',
      actionIds: ['flush-a'],
      bufferId: 'buffer-a',
    });
    const sent: Api.ApiRequest[] = [];
    const diagnostics: string[] = [];
    const uploader = new CaptureUploader({
      store: () => store,
      owner: 'tab-a',
      bufferUuid: 'buffer',
      send: (request) => {
        sent.push(request);
        return true;
      },
      leaseMs: 30,
      onDiagnostic: (code) => diagnostics.push(code),
    });
    await uploader.flush();
    expect(sent.map((request) => request.requestType.case)).toEqual([
      'logUploadIntent',
    ]);
    if (sent[0].requestType.case !== 'logUploadIntent')
      throw new Error('intent');
    expect(sent[0].requestType.value).toMatchObject({
      intentUuid: firstBatch.id,
      sessionId: 'session-a',
      logCount: 1,
      byteCount: 100,
      bufferId: 'buffer-a',
      intentType: {
        case: 'workflowActionUpload',
        value: { workflowActionIds: ['flush-a'] },
      },
    });
    await uploader.onResponse(intentDecision(firstBatch.id, 'drop'));
    expect(diagnostics).toContain('capture_intent_dropped');
    expect(await store.claim('other', 101, 30)).toBeUndefined();
    const secondBatch = await store.capture('session-a', 101, {
      type: 'explicit',
      id: 'manual',
      bufferId: 'buffer-a',
    });
    await uploader.flush();
    expect(sent[1].requestType.case).toBe('logUploadIntent');
    if (sent[1].requestType.case !== 'logUploadIntent')
      throw new Error('intent');
    expect(sent[1].requestType.value.intentType).toMatchObject({
      case: 'explicitSessionCapture',
      value: { id: 'manual' },
    });
    await uploader.onResponse(
      intentDecision(secondBatch.id, 'uploadImmediately'),
    );
    expect(sent[2].requestType.case).toBe('logUpload');
    if (sent[2].requestType.case !== 'logUpload') throw new Error('upload');
    expect(sent[2].requestType.value.uploadUuid).toBe(secondBatch.id);
    jest.setSystemTime(132);
    await uploader.flush();
    expect(sent[3].requestType.case).toBe('logUploadIntent');
    if (sent[3].requestType.case !== 'logUploadIntent')
      throw new Error('retry intent');
    expect(sent[3].requestType.value.intentUuid).toBe(secondBatch.id);
    await uploader.onResponse(
      intentDecision(secondBatch.id, 'uploadImmediately'),
    );
    expect(sent[4].requestType.case).toBe('logUpload');
    if (sent[4].requestType.case !== 'logUpload')
      throw new Error('retry upload');
    expect(sent[4].requestType.value.uploadUuid).toBe(secondBatch.id);
    await uploader.onResponse(ack(secondBatch.id));
    expect(await store.claim('other', 133, 30)).toBeUndefined();
    uploader.stop();
  });

  it('reports server-side log drops in an acknowledged capture', async () => {
    const store = new MemoryLogStore(10, 1000);
    await store.append(log('log-a', 'session'));
    const batch = await store.capture('session', 100);
    const diagnostic = jest.fn();
    const uploader = new CaptureUploader({
      store: () => store,
      owner: 'tab',
      bufferUuid: 'buffer',
      send: () => true,
      onDiagnostic: diagnostic,
    });
    await uploader.flush();
    await uploader.onResponse(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'logUpload',
          value: create(Api.LogUploadResponseSchema, {
            uploadUuid: batch.id,
            logsDropped: 1,
          }),
        },
      }),
    );
    expect(diagnostic).toHaveBeenCalledWith(
      'capture_upload_logs_dropped',
      JSON.stringify({ uploadId: batch.id, count: 1 }),
    );
    expect(await store.claim('other', 100, 30)).toBeUndefined();
    uploader.stop();
  });

  it('retries one cross-tab capture with the same ID after a lost acknowledgement', async () => {
    const store = new MemoryLogStore(10, 1000);
    await store.append(log('a', 'session-a'));
    await store.append(log('b', 'session-b'));
    const batch = await store.capture('session-a', 100);
    const sentA: Api.ApiRequest[] = [];
    const sentB: Api.ApiRequest[] = [];
    const first = new CaptureUploader({
      store: () => store,
      owner: 'tab-a',
      bufferUuid: 'buffer',
      send: (request) => {
        sentA.push(request);
        return true;
      },
      leaseMs: 30,
    });
    const second = new CaptureUploader({
      store: () => store,
      owner: 'tab-b',
      bufferUuid: 'buffer',
      send: (request) => {
        sentB.push(request);
        return true;
      },
      leaseMs: 30,
    });
    await first.flush();
    await second.flush();
    expect(sentA).toHaveLength(1);
    expect(sentB).toHaveLength(0);
    expect(sentA[0].requestType.case).toBe('logUpload');
    if (sentA[0].requestType.case !== 'logUpload')
      throw new Error('unreachable');
    expect(sentA[0].requestType.value.uploadUuid).toBe(batch.id);
    expect(
      sentA[0].requestType.value.protoLogs.map(
        (bytes) => fromBinary(LogSchema, bytes).sessionId,
      ),
    ).toEqual(['session-a', 'session-b']);
    jest.setSystemTime(131);
    await second.flush();
    expect(sentB).toHaveLength(1);
    if (sentB[0].requestType.case !== 'logUpload')
      throw new Error('unreachable');
    expect(sentB[0].requestType.value.uploadUuid).toBe(batch.id);
    expect(sentB[0].requestType.value.protoLogs).toEqual(
      sentA[0].requestType.value.protoLogs,
    );
    await second.onResponse(ack(batch.id));
    await first.flush();
    expect(await store.claim('other', 200, 30)).toBeUndefined();
    first.stop();
    second.stop();
  });

  it('splits a large retained capture into bounded stable uploads and recovers after a lost ACK', async () => {
    const store = new MemoryLogStore(100, 1000);
    const expectedMessages: string[] = [];
    for (let index = 0; index < 40; index += 1) {
      const message = `${index}:${'x'.repeat(40_000)}`;
      expectedMessages.push(message);
      await store.append({
        ...log(`event-${index}`, `session-${index % 2}`),
        order: index,
        message,
        bytes: 40_000,
      });
    }
    const batch = await store.capture('session-0', 100);
    const sentA: Api.ApiRequest[] = [];
    const first = new CaptureUploader({
      store: () => store,
      owner: 'tab-a',
      bufferUuid: 'buffer',
      send: (request) => (sentA.push(request), true),
      leaseMs: 30,
    });
    await first.flush();
    expect(sentA).toHaveLength(1);
    expect(sentA[0].requestType.case).toBe('logUpload');

    // The next tab resumes from the same manifest after the first owner loses
    // its ACK. The first chunk's ID and encoded bytes must remain identical.
    first.stop();
    jest.setSystemTime(131);
    const sentB: Api.ApiRequest[] = [];
    const second = new CaptureUploader({
      store: () => store,
      owner: 'tab-b',
      bufferUuid: 'buffer',
      send: (request) => (sentB.push(request), true),
      leaseMs: 30,
    });
    await second.flush();
    expect(sentB[0]).toEqual(sentA[0]);

    const uploadedMessages: string[] = [];
    const uploadIds = new Set<string>();
    for (let index = 0; index < sentB.length; index += 1) {
      const request = sentB[index];
      expect(
        toBinary(Api.ApiRequestSchema, request).byteLength,
      ).toBeLessThanOrEqual(1024 * 1024);
      if (request.requestType.case !== 'logUpload') throw new Error('upload');
      const upload = request.requestType.value;
      expect(uploadIds.has(upload.uploadUuid)).toBe(false);
      uploadIds.add(upload.uploadUuid);
      uploadedMessages.push(
        ...upload.protoLogs.map((bytes) => {
          const message = fromBinary(LogSchema, bytes).message;
          if (message?.dataType.case !== 'stringData')
            throw new Error('string log message');
          return message.dataType.value;
        }),
      );
      await second.onResponse(ack(upload.uploadUuid));
    }
    expect(uploadIds.size).toBeGreaterThan(1);
    expect(uploadedMessages).toEqual(expectedMessages);
    expect(await store.claim('other', 200, 30)).toBeUndefined();
    second.stop();
  });

  it('negotiates each large-capture chunk with its own stable intent ID', async () => {
    const store = new MemoryLogStore(20, 1000);
    for (let index = 0; index < 16; index += 1)
      await store.append({
        ...log(`event-${index}`, 'session-a'),
        message: 'x'.repeat(40_000),
        bytes: 40_000,
      });
    const batch = await store.capture('session-a', 100, {
      type: 'workflow',
      actionIds: ['flush-a'],
      bufferId: 'buffer-a',
    });
    const sent: Api.ApiRequest[] = [];
    const uploader = new CaptureUploader({
      store: () => store,
      owner: 'tab-a',
      bufferUuid: 'buffer',
      send: (request) => (sent.push(request), true),
      leaseMs: 30,
    });
    await uploader.flush();
    let totalLogs = 0;
    let chunkCount = 0;
    for (let index = 0; index < sent.length; index += 2) {
      const intent = sent[index];
      if (intent.requestType.case !== 'logUploadIntent')
        throw new Error('intent');
      const id = intent.requestType.value.intentUuid;
      expect(id).toBe(
        chunkCount === 0 ? batch.id : `${batch.id}:${chunkCount}`,
      );
      await uploader.onResponse(intentDecision(id, 'uploadImmediately'));
      const upload = sent[index + 1];
      if (upload.requestType.case !== 'logUpload') throw new Error('upload');
      expect(upload.requestType.value.uploadUuid).toBe(id);
      expect(intent.requestType.value.logCount).toBe(
        upload.requestType.value.protoLogs.length,
      );
      totalLogs += upload.requestType.value.protoLogs.length;
      chunkCount += 1;
      if (chunkCount === 1) jest.setSystemTime(129);
      await uploader.onResponse(ack(id));
      if (chunkCount === 1) {
        jest.setSystemTime(131);
        await uploader.flush();
        expect(sent).toHaveLength(3);
      }
    }
    expect(chunkCount).toBeGreaterThan(1);
    expect(totalLogs).toBe(16);
    expect(await store.claim('other', 200, 30)).toBeUndefined();
    uploader.stop();
  });

  it('reconstructs the same bounded chunks from a durable manifest after document recovery', async () => {
    // fake-indexeddb schedules transaction callbacks on timers.
    jest.useRealTimers();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(100);
    const namespace = `chunk-recovery-${crypto.randomUUID()}`;
    const firstStore = await IndexedDbLogStore.open(
      namespace,
      10 * 1024 * 1024,
      1000,
    );
    for (let index = 0; index < 40; index += 1)
      await firstStore.append({
        ...log(`event-${index}`, `session-${index % 2}`),
        order: index,
        message: `${index}:${'x'.repeat(40_000)}`,
        bytes: 40_000,
      });
    const batch = await firstStore.capture('session-0', 100);
    const firstSent: Api.ApiRequest[] = [];
    const first = new CaptureUploader({
      store: () => firstStore,
      owner: 'document-a',
      bufferUuid: 'buffer',
      send: (request) => (firstSent.push(request), true),
      leaseMs: 30,
    });
    await first.flush();
    first.stop();
    firstStore.close();

    clock.mockReturnValue(131);
    const recovered = await IndexedDbLogStore.open(
      namespace,
      10 * 1024 * 1024,
      1000,
    );
    const recoveredSent: Api.ApiRequest[] = [];
    const second = new CaptureUploader({
      store: () => recovered,
      owner: 'document-b',
      bufferUuid: 'buffer',
      send: (request) => (recoveredSent.push(request), true),
      leaseMs: 30,
    });
    await second.flush();
    expect(recoveredSent[0]).toEqual(firstSent[0]);
    if (recoveredSent[0].requestType.case !== 'logUpload')
      throw new Error('upload');
    expect(recoveredSent[0].requestType.value.uploadUuid).toBe(batch.id);
    let logCount = 0;
    for (let index = 0; index < recoveredSent.length; index += 1) {
      const request = recoveredSent[index];
      expect(
        toBinary(Api.ApiRequestSchema, request).byteLength,
      ).toBeLessThanOrEqual(1024 * 1024);
      if (request.requestType.case !== 'logUpload') throw new Error('upload');
      logCount += request.requestType.value.protoLogs.length;
      await second.onResponse(ack(request.requestType.value.uploadUuid));
    }
    expect(recoveredSent.length).toBeGreaterThan(1);
    expect(logCount).toBe(40);
    expect(await recovered.claim('other', 200, 30)).toBeUndefined();
    second.stop();
    recovered.close();
    clock.mockRestore();
  }, 30_000);

  it('releases unsent claims promptly and retains server-rejected captures for retry', async () => {
    const store = new MemoryLogStore(10, 1000);
    await store.append(log('a', 'session-a'));
    const batch = await store.capture('session-a', 100);
    const diagnostics: string[] = [];
    let accepted = false;
    const uploader = new CaptureUploader({
      store: () => store,
      owner: 'tab-a',
      bufferUuid: 'buffer',
      send: () => accepted,
      leaseMs: 30,
      onDiagnostic: (code) => diagnostics.push(code),
    });
    await uploader.flush();
    expect(diagnostics).toContain('capture_transport_backpressure');
    accepted = true;
    await uploader.flush();
    await uploader.onResponse(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'logUpload',
          value: create(Api.LogUploadResponseSchema, {
            uploadUuid: batch.id,
            error: 'retry',
          }),
        },
      }),
    );
    expect(diagnostics).toContain('capture_upload_rejected');
    expect(await store.claim('tab-b', 100, 30)).toBeUndefined();
    jest.setSystemTime(131);
    expect((await store.claim('tab-b', 131, 30))?.id).toBe(batch.id);
    uploader.stop();
  });
});

describe('OUT-01/NET-02 durable workflow counter delivery', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(100));
  afterEach(() => jest.useRealTimers());

  it('encodes a histogram sample as a native inline histogram with a stable upload ID', async () => {
    const store = new MemoryLogStore(10, 1000);
    const metric = {
      id: 'event:histogram:0',
      sourceLogId: 'event',
      workflowId: 'workflow',
      sessionId: 'session',
      timestampMs: 100,
      name: 'latency',
      value: -42,
      kind: 'histogram' as const,
      tags: { page: 'checkout' },
      status: 'pending' as const,
    };
    await store.commitWorkflowEvent(
      log('event', 'session'),
      'tab',
      { version: 1, configurationSignature: 'test', runs: [] },
      0,
      [metric],
    );
    const sent: Api.ApiRequest[] = [];
    const uploader = new CaptureUploader({
      store: () => store,
      owner: 'tab-a',
      bufferUuid: 'buffer',
      send: (request) => {
        sent.push(request);
        return true;
      },
    });
    await uploader.flushMetric();
    expect(sent).toHaveLength(1);
    if (sent[0].requestType.case !== 'statsUpload')
      throw new Error('missing histogram stats upload');
    expect(sent[0].requestType.value.uploadUuid).toBe(metric.id);
    expect(sent[0].requestType.value.snapshot).toHaveLength(1);
    expect(sent[0].requestType.value.snapshot[0].snapshotType).toMatchObject({
      case: 'metrics',
      value: {
        metric: [
          {
            metricNameType: { case: 'metricId', value: 'latency' },
            tags: { page: 'checkout' },
            data: { case: 'inlineHistogramValues', value: { values: [-42] } },
          },
        ],
      },
    });
  });

  it.each(['memory', 'indexeddb'])(
    'retires an invalid stored metric and uploads its valid batch mate (%s)',
    async (storage) => {
      jest
        .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
        .setSystemTime(100);
      const store =
        storage === 'memory'
          ? new MemoryLogStore(10, 1000)
          : await IndexedDbLogStore.open(crypto.randomUUID(), 1000, 1000);
      const metric = {
        sourceLogId: 'event',
        workflowId: 'workflow',
        sessionId: 'session',
        timestampMs: 100,
        name: 'counter',
        status: 'pending' as const,
      };
      await store.commitWorkflowEvent(
        log('event', 'session'),
        'tab',
        { version: 1, configurationSignature: 'test', runs: [] },
        0,
        [
          { ...metric, id: 'invalid', value: -1 },
          { ...metric, id: 'valid', value: 2 },
        ],
      );
      const sent: Api.ApiRequest[] = [];
      const diagnostics = jest.fn();
      const uploader = new CaptureUploader({
        store: () => store,
        owner: 'tab',
        bufferUuid: 'buffer',
        send: (request) => {
          sent.push(request);
          return true;
        },
        onDiagnostic: diagnostics,
      });
      await uploader.flushMetric(1, 32);
      expect(sent).toHaveLength(1);
      const request = sent[0].requestType;
      if (request.case !== 'statsUpload') throw new Error('missing upload');
      expect(request.value.snapshot).toHaveLength(1);
      expect(diagnostics).toHaveBeenCalledWith(
        'metric_unencodable_dropped',
        'invalid',
      );
      await uploader.onResponse(
        create(Api.ApiResponseSchema, {
          responseType: {
            case: 'statsUpload',
            value: create(Api.StatsUploadResponseSchema, {
              uploadUuid: request.value.uploadUuid,
              metricsDropped: 1,
              error: 'invalid metric',
            }),
          },
        }),
      );
      expect(await store.hasPendingMetrics()).toBe(false);
      store.close();
    },
  );

  it('encodes the native stats envelope and retries one metric with a stable upload ID', async () => {
    const store = new MemoryLogStore(10, 1000);
    const metric = {
      id: 'event:metric:0',
      sourceLogId: 'event',
      workflowId: 'workflow',
      sessionId: 'session',
      timestampMs: 100,
      name: 'counter_action',
      value: 3,
      status: 'pending' as const,
    };
    await store.commitWorkflowEvent(
      log('event', 'session'),
      'tab',
      {
        version: 1,
        configurationSignature: 'test',
        runs: [],
      },
      0,
      [metric],
    );
    const firstSent: Api.ApiRequest[] = [];
    const secondSent: Api.ApiRequest[] = [];
    const first = new CaptureUploader({
      store: () => store,
      owner: 'tab-a',
      bufferUuid: 'buffer',
      send: (request) => {
        firstSent.push(request);
        return true;
      },
      leaseMs: 30,
    });
    const second = new CaptureUploader({
      store: () => store,
      owner: 'tab-b',
      bufferUuid: 'buffer',
      send: (request) => {
        secondSent.push(request);
        return true;
      },
      leaseMs: 30,
    });
    await first.flushMetric();
    await second.flushMetric();
    expect(firstSent).toHaveLength(1);
    expect(secondSent).toHaveLength(0);
    const upload = firstSent[0];
    if (upload.requestType.case !== 'statsUpload')
      throw new Error('missing stats upload');
    expect(upload.requestType.value.uploadUuid).toBe(metric.id);
    expect(upload.requestType.value.snapshot).toHaveLength(1);
    expect(upload.requestType.value.snapshot[0].snapshotType).toMatchObject({
      case: 'metrics',
      value: {
        metric: [
          {
            metricNameType: { case: 'metricId', value: 'counter_action' },
            data: { case: 'counter', value: { value: 3n } },
          },
        ],
      },
    });
    jest.setSystemTime(131);
    await second.flushMetric();
    expect(secondSent).toHaveLength(1);
    if (secondSent[0].requestType.case !== 'statsUpload')
      throw new Error('missing retry');
    expect(secondSent[0].requestType.value.uploadUuid).toBe(metric.id);
    await second.onResponse(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'statsUpload',
          value: create(Api.StatsUploadResponseSchema, {
            uploadUuid: metric.id,
          }),
        },
      }),
    );
    expect(await store.claimMetric('other', 200, 30)).toBeUndefined();
    first.stop();
    second.stop();
  });

  it('keeps a drained metric batch together when another uploader retries it', async () => {
    const store = new MemoryLogStore(10, 1000);
    await store.commitWorkflowEvent(
      log('event', 'session'),
      'tab',
      { version: 1, configurationSignature: 'test', runs: [] },
      0,
      ['first', 'second', 'third'].map((name) => ({
        id: name,
        sourceLogId: 'event',
        workflowId: 'workflow',
        sessionId: 'session',
        timestampMs: 100,
        name,
        value: 1,
        status: 'pending',
      })),
    );
    const sent: Api.ApiRequest[] = [];
    const uploader = (owner: string) =>
      new CaptureUploader({
        store: () => store,
        owner,
        bufferUuid: 'buffer',
        send: (request) => {
          sent.push(request);
          return true;
        },
        leaseMs: 30,
      });
    const first = uploader('first');
    await first.flushMetric(4, 32);
    const original = sent[0].requestType;
    if (original.case !== 'statsUpload')
      throw new Error('missing stats upload');
    expect(original.value.snapshot).toHaveLength(3);
    await first.onResponse(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'statsUpload',
          value: create(Api.StatsUploadResponseSchema, {
            uploadUuid: original.value.uploadUuid,
            error: 'Web stats upload is already in progress',
          }),
        },
      }),
    );
    expect(await store.hasPendingMetrics()).toBe(true);
    const retrying = uploader('second');
    await retrying.flushMetric();
    expect(sent).toHaveLength(1);
    jest.setSystemTime(131);
    await retrying.flushMetric();
    expect(sent[1].requestType.value).toMatchObject({
      uploadUuid: original.value.uploadUuid,
      snapshot: original.value.snapshot,
    });
    await retrying.onResponse(
      create(Api.ApiResponseSchema, {
        responseType: {
          case: 'statsUpload',
          value: create(Api.StatsUploadResponseSchema, {
            uploadUuid: original.value.uploadUuid,
          }),
        },
      }),
    );
    expect(await store.hasPendingMetrics()).toBe(false);
  });
});
