// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';

import {
  IndexedDbLogStore,
  MemoryLogStore,
  WorkflowEngine,
} from '../src/index.js';
import { LogType } from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import { TabSession } from '../src/session.js';
import type {
  BrowserLog,
  GeneratedLogOutput,
  MetricOutput,
  PendingWorkflowCommand,
} from '../src/types.js';
import type { WorkflowSnapshot } from '../src/workflow.js';

const log = (sessionId: string, id: string, message = id): BrowserLog => ({
  id,
  sessionId,
  message,
  tabId: id,
  timestampMs: 100,
  level: 'info',
  fields: { source: id },
  bytes: 100,
});

const metric = (id: string): MetricOutput => ({
  id,
  sourceLogId: id,
  workflowId: 'workflow-a',
  sessionId: 'session-b',
  timestampMs: 100,
  name: 'matched',
  value: 1,
  status: 'pending',
});

const generated = (id: string): GeneratedLogOutput => ({
  id,
  sourceLogId: 'parent',
  tabId: 'tab-b',
  sessionId: 'session-b',
  timestampMs: 100,
  level: 'info',
  message: 'generated',
  fields: {},
  depth: 1,
});

describe('BUF-06 shared historical capture', () => {
  it('keeps document event order when committed logs share a wall-clock millisecond', async () => {
    const store = await IndexedDbLogStore.open(
      `order-${crypto.randomUUID()}`,
      10_000,
      1000,
    );
    await store.append({ ...log('session-a', 'z'), order: 100_001 });
    await store.append({ ...log('session-a', 'a'), order: 100_002 });
    const explicit = await store.capture('session-a', 101);
    expect((await store.readBatch(explicit)).map((row) => row.id)).toEqual([
      'z',
      'a',
    ]);
    await store.acknowledge(explicit.id);
    await store.commitWorkflowEvent(
      { ...log('session-a', 'm'), order: 100_003 },
      'tab-a',
      { version: 1, configurationSignature: '[]', runs: [] },
      1,
    );
    const triggered = await store.claim('owner', 101, 30);
    expect((await store.readBatch(triggered!)).map((row) => row.id)).toEqual([
      'z',
      'a',
      'm',
    ]);
    store.close();
  });

  it('preserves original sessions from different tabs in one capture', async () => {
    const store = new MemoryLogStore(10, 1000);
    await store.append(log('session-a', 'tab-a'));
    await store.append(log('session-b', 'tab-b'));
    const batch = await store.capture('session-a', 101);
    expect(
      (await store.readBatch(batch)).map((item) => item.sessionId),
    ).toEqual(['session-a', 'session-b']);
  });

  it('leases a pending capture to only one uploader until the lease expires', async () => {
    const store = new MemoryLogStore(10, 1000);
    const batch = await store.capture('session-a', 100);
    expect((await store.claim('a', 101, 30))?.id).toBe(batch.id);
    expect(await store.claim('b', 120, 30)).toBeUndefined();
    expect((await store.claim('b', 131, 30))?.claimedBy).toBe('b');
    await store.acknowledge(batch.id);
    expect(await store.claim('a', 200, 30)).toBeUndefined();
  });
});

describe('ID-03 tab-scoped state persistence', () => {
  it('recovers a bounded snapshot only for its tab across database reopen', async () => {
    const namespace = `tab-state-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 1000, 1000);
    await first.saveTabState('tab-a', [
      ['1:checkout', 'enabled'],
      ['1:layout', 'compact'],
    ]);
    await expect(
      first.saveTabState('tab-a', [['1:checkout', 'x'.repeat(65_536)]]),
    ).rejects.toThrow('invalid or oversized browser tab state');
    await expect(
      first.saveTabState('tab-a', [['2:removed', 'value']]),
    ).rejects.toThrow('invalid or oversized browser tab state');
    first.close();

    const recovered = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect(await recovered.loadTabState('tab-a')).toEqual([
      ['1:checkout', 'enabled'],
      ['1:layout', 'compact'],
    ]);
    expect(await recovered.loadTabState('tab-b')).toBeUndefined();
    recovered.close();
  });

  it('bounds abandoned tab snapshots without discarding a recent tab or workflow checkpoint', async () => {
    const namespace = `tab-state-retention-${crypto.randomUUID()}`;
    let now = 10_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const first = await IndexedDbLogStore.open(namespace, 1000, 1000);
      const savedCheckpoint: WorkflowSnapshot = {
        version: 1,
        configurationSignature: '[]',
        runs: [],
      };
      for (let index = 0; index < 130; index += 1) {
        now += 1;
        await first.saveTabState(`tab-${index}`, [['1:flag', String(index)]]);
      }
      for (let index = 0; index < 130; index += 1) {
        now += 1;
        await first.saveWorkflowCheckpoint(
          `checkpoint-${index}`,
          savedCheckpoint,
        );
      }
      now += 1;
      await first.saveWorkflowCheckpoint('current-tab', savedCheckpoint);
      first.close();

      const bounded = await IndexedDbLogStore.open(namespace, 1000, 1000);
      expect(await bounded.loadTabState('tab-0')).toBeUndefined();
      expect(await bounded.loadTabState('tab-1')).toBeUndefined();
      expect(await bounded.loadTabState('tab-2')).toEqual([['1:flag', '2']]);
      expect(await bounded.loadTabState('tab-129')).toEqual([
        ['1:flag', '129'],
      ]);
      expect(
        await bounded.loadWorkflowCheckpoint('checkpoint-0'),
      ).toBeUndefined();
      expect(
        await bounded.loadWorkflowCheckpoint('checkpoint-2'),
      ).toBeUndefined();
      expect(await bounded.loadWorkflowCheckpoint('checkpoint-3')).toEqual(
        savedCheckpoint,
      );
      expect(await bounded.loadWorkflowCheckpoint('current-tab')).toEqual(
        savedCheckpoint,
      );
      bounded.close();

      now += 1001;
      const expired = await IndexedDbLogStore.open(namespace, 1000, 1000);
      expect(await expired.loadTabState('tab-129')).toBeUndefined();
      expect(
        await expired.loadWorkflowCheckpoint('current-tab'),
      ).toBeUndefined();
      expired.close();
    } finally {
      clock.mockRestore();
    }
  });

  it('migrates untimestamped preview state before applying retention', async () => {
    const namespace = `legacy-state-${crypto.randomUUID()}`;
    let now = 1000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      (await IndexedDbLogStore.open(namespace, 1000, 1000)).close();
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(`bitdrift-browser-${namespace}`);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = database.transaction('workflowState', 'readwrite');
      const state = tx.objectStore('workflowState');
      state.put({
        key: 'tab-state:legacy',
        snapshot: { version: 1, state: [['1:flag', 'enabled']] },
      });
      state.put({
        key: 'legacy',
        snapshot: { version: 1, configurationSignature: '[]', runs: [] },
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      database.close();

      const migrated = await IndexedDbLogStore.open(namespace, 1000, 1000);
      expect(await migrated.loadTabState('legacy')).toEqual([
        ['1:flag', 'enabled'],
      ]);
      expect(await migrated.loadWorkflowCheckpoint('legacy')).toMatchObject({
        version: 1,
      });
      migrated.close();

      now += 1001;
      const expired = await IndexedDbLogStore.open(namespace, 1000, 1000);
      expect(await expired.loadTabState('legacy')).toBeUndefined();
      expect(await expired.loadWorkflowCheckpoint('legacy')).toBeUndefined();
      expired.close();
    } finally {
      clock.mockRestore();
    }
  });
});

describe('BUF-04 triggering-tab stream output', () => {
  it('snapshots shared history but enqueues only the triggering tab current log after the trigger', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 1000, 1000);
    const second = await IndexedDbLogStore.open(namespace, 1000, 1000);
    const checkpoint: WorkflowSnapshot = {
      version: 1,
      sessionId: 'session-a',
      configurationSignature: '[]',
      runs: [],
    };
    await second.append({ ...log('session-b', 'b-before'), tabId: 'tab-b' });
    await first.commitWorkflowEvent(
      { ...log('session-a', 'trigger'), tabId: 'tab-a' },
      'tab-a',
      checkpoint,
      1,
    );
    const history = await first.claim('tab-a', 101, 30);
    expect(history).toBeDefined();
    expect((await first.readBatch(history!)).map((row) => row.id)).toEqual([
      'b-before',
      'trigger',
    ]);
    await second.append({ ...log('session-b', 'b-after'), tabId: 'tab-b' });
    await first.commitWorkflowEvent(
      { ...log('session-a', 'a-after'), tabId: 'tab-a' },
      'tab-a',
      checkpoint,
      0,
      [],
      [],
      undefined,
      true,
    );
    const streamed = await second.claim('tab-b', 102, 30);
    expect((await second.readBatch(streamed!)).map((row) => row.id)).toEqual([
      'a-after',
    ]);
    first.close();
    second.close();
  });
});

describe('BUF-01 and BUF-06 IndexedDB persistence', () => {
  it.each(['memory', 'indexeddb'])(
    'keeps a multipart baseline with its deltas in workflow captures under %s storage pressure',
    async (kind) => {
      const limit = 1200;
      const store =
        kind === 'memory'
          ? new MemoryLogStore(100, 1000, 1000, 1000, 10, limit)
          : await IndexedDbLogStore.open(crypto.randomUUID(), limit, 1000);
      try {
        const addReplay = (
          id: string,
          sequence: number,
          part: number,
          parts: number,
        ) =>
          store.append({
            ...log('session-a', id),
            timestampMs: 100 + sequence * 2 + part,
            bytes: 80,
            logType: LogType.REPLAY,
            fields: {
              rrweb: 'W10=',
              rrweb_recording_id: 'multipart',
              rrweb_baseline: '0',
              rrweb_sequence: String(sequence),
              rrweb_part: String(part),
              rrweb_parts: String(parts),
            },
          });
        await addReplay('baseline-0', 0, 0, 2);
        await addReplay('baseline-1', 0, 1, 2);
        await addReplay('delta', 1, 0, 1);
        await addReplay('delta-after-gap', 3, 0, 1);
        for (let i = 0; i < 5; i++)
          await store.append({
            ...log('session-a', 'pressure-' + i),
            timestampMs: 110 + i,
            bytes: 275,
          });

        await store.commitWorkflowEvent(
          { ...log('session-a', 'trigger'), timestampMs: 120 },
          'tab-a',
          { version: 1, configurationSignature: '[]', runs: [] },
          1,
        );
        const batch = await store.claim('owner', 121, 30);
        const rows = await store.readBatch(batch!);
        expect(
          rows
            .filter((row) => row.logType === LogType.REPLAY)
            .map((row) => row.id),
        ).toEqual(['baseline-0', 'baseline-1', 'delta']);
      } finally {
        if (store instanceof IndexedDbLogStore) store.close();
      }
    },
  );

  it.each(['memory', 'indexeddb'])(
    'keeps a complete recent web snapshot under ordinary log pressure in %s',
    async (kind) => {
      const limit = 1024 * 1024;
      const store =
        kind === 'memory'
          ? new MemoryLogStore(100, 1000, 1000, 1000, 10, limit)
          : await IndexedDbLogStore.open(crypto.randomUUID(), limit, 1000);
      try {
        const payload = 'a'.repeat(132 * 1024);
        const snapshot = {
          ...log('session-a', 'snapshot', 'Screen captured'),
          logType: LogType.REPLAY,
          fields: {
            rrweb: payload,
            rrweb_recording_id: 'web-replay',
            rrweb_sequence: '0',
            rrweb_parts: '1',
            rrweb_part: '0',
          },
          bytes: payload.length + 200,
        };
        // Two snapshots exceed the preference budget. Only the newer one
        // should outlive the following ordinary events under pressure.
        await store.append({ ...snapshot, id: 'older', timestampMs: 99 });
        await store.append(snapshot);
        for (let i = 0; i < 24; i++) {
          await store.append({
            ...log('session-a', 'event-' + i),
            timestampMs: 101 + i,
            bytes: 48 * 1024,
          });
        }

        const batch = await store.capture('session-a', 150);
        const retained = await store.readBatch(batch);
        expect(
          retained.find((row) => row.id === 'snapshot')?.fields.rrweb,
        ).toBe(payload);
        expect(batch.eventIds).not.toContain('older');
        expect(batch.eventIds).not.toContain('event-0');
        expect(
          retained.reduce((sum, row) => sum + row.bytes, 0),
        ).toBeLessThanOrEqual(limit);
        await store.acknowledge(batch.id);
        const expired = await store.capture('session-a', 1101);
        expect(expired.eventIds).not.toContain('snapshot');
      } finally {
        if (store instanceof IndexedDbLogStore) store.close();
      }
    },
  );

  it.each(['memory', 'indexeddb'])(
    'prunes unclaimed expired history on capture in %s',
    async (kind) => {
      const store =
        kind === 'memory'
          ? new MemoryLogStore(10, 1000)
          : await IndexedDbLogStore.open(
              `capture-age-cleanup-${crypto.randomUUID()}`,
              10_000,
              1000,
            );
      try {
        await store.append(log('session-a', 'old'));
        const batch = await store.capture('session-b', 1101);
        expect(batch.eventIds).toEqual([]);
        expect(await store.loadUnprocessedLogs('old')).toEqual([]);
      } finally {
        if (store instanceof IndexedDbLogStore) store.close();
      }
    },
  );

  it.each(['memory', 'indexeddb'])(
    'excludes expired history from a later capture without a new append in %s',
    async (kind) => {
      const store =
        kind === 'memory'
          ? new MemoryLogStore(10, 1000)
          : await IndexedDbLogStore.open(
              `capture-retention-${crypto.randomUUID()}`,
              10_000,
              1000,
            );
      try {
        await store.append(log('session-a', 'old'));
        const pending = await store.capture('session-a', 101);
        expect((await store.readBatch(pending)).map((row) => row.id)).toEqual([
          'old',
        ]);

        const later = await store.capture('session-b', 1101);
        expect(later.eventIds).toEqual([]);
        expect(await store.readBatch(later)).toEqual([]);
        await store.append({ ...log('session-b', 'fresh'), timestampMs: 1100 });
        expect((await store.readBatch(pending)).map((row) => row.id)).toEqual([
          'old',
        ]);
      } finally {
        if (store instanceof IndexedDbLogStore) store.close();
      }
    },
  );

  it('shares committed logs and capture leases across tabs, then recovers after reopen', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 1000, 1000);
    const second = await IndexedDbLogStore.open(namespace, 1000, 1000);
    await first.append(log('session-a', 'a'));
    await second.append(log('session-b', 'b'));
    const batch = await first.capture('session-a', 101);
    expect(
      (await second.readBatch(batch)).map((item) => item.sessionId),
    ).toEqual(['session-a', 'session-b']);
    expect((await first.claim('tab-a', 102, 30))?.id).toBe(batch.id);
    expect(await second.claim('tab-b', 120, 30)).toBeUndefined();
    first.close();
    second.close();
    const reopened = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect((await reopened.claim('tab-b', 133, 30))?.id).toBe(batch.id);
    await reopened.acknowledge(batch.id);
    expect(await reopened.claim('tab-a', 200, 30)).toBeUndefined();
    reopened.close();
  });

  it('keeps pending captured records after retention expires, while excluding them from new captures', async () => {
    const store = await IndexedDbLogStore.open(
      `test-${crypto.randomUUID()}`,
      150,
      1000,
    );
    await store.append(log('a', 'a'));
    await store.append(log('b', 'b'));
    const batch = await store.capture('b', 101);
    expect((await store.readBatch(batch)).map((item) => item.id)).toEqual([
      'b',
    ]);
    await store.append(log('c', 'c'));
    expect((await store.readBatch(batch)).map((item) => item.id)).toEqual([
      'b',
    ]);
    await store.append({ ...log('d', 'd'), timestampMs: 2000 });
    expect((await store.claim('other', 2000, 30))?.id).toBe(batch.id);
    expect((await store.readBatch(batch)).map((item) => item.id)).toEqual([
      'b',
    ]);
    expect((await store.capture('d', 2001)).eventIds).not.toContain('b');
    store.close();
  });

  it('evicts the oldest pending capture when protected logs exceed the byte limit', async () => {
    const store = await IndexedDbLogStore.open(
      `capture-resource-limit-${crypto.randomUUID()}`,
      150,
      1000,
    );
    const checkpoint: WorkflowSnapshot = {
      version: 1,
      configurationSignature: '[]',
      runs: [],
    };
    await store.commitWorkflowEvent(
      { ...log('a', 'a'), bufferIds: ['a'] },
      'tab-a',
      checkpoint,
      1,
      [],
      [],
      undefined,
      false,
      [['a']],
    );
    const first = await store.claim('owner', 100, 1);
    expect(first).toBeDefined();
    await store.commitWorkflowEvent(
      { ...log('b', 'b'), timestampMs: 101, bufferIds: ['b'] },
      'tab-b',
      checkpoint,
      1,
      [],
      [],
      undefined,
      false,
      [['b']],
    );
    const next = await store.claim('owner', 102, 1);
    expect(next).toBeDefined();
    expect(next?.id).not.toBe(first?.id);
    expect((await store.readBatch(next!)).map((row) => row.id)).toEqual(['b']);
    store.close();
  });

  it('keeps the byte bound accurate across tabs and immutable-ID rewrites', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 250, 1000);
    const second = await IndexedDbLogStore.open(namespace, 250, 1000);
    await first.append(log('a', 'a'));
    await second.append(log('b', 'b'));
    await first.append(log('c', 'c'));
    await second.append({ ...log('b', 'b'), bytes: 50 });
    await first.append(log('d', 'd'));
    const batch = await second.capture('d', 101);
    expect((await first.readBatch(batch)).map((item) => item.id)).toEqual([
      'b',
      'c',
      'd',
    ]);
    first.close();
    second.close();
  });

  it('avoids scanning retained logs and pending outputs on every workflow event', async () => {
    const store = await IndexedDbLogStore.open(
      `test-${crypto.randomUUID()}`,
      100_000,
      1000,
      200,
    );
    const getAll = IDBObjectStore.prototype.getAll;
    const scans = new Map<string, number>();
    IDBObjectStore.prototype.getAll = function (...args) {
      scans.set(this.name, (scans.get(this.name) ?? 0) + 1);
      return getAll.apply(this, args);
    };
    try {
      for (let index = 0; index < 100; index += 1)
        await store.commitWorkflowEvent(
          { ...log('session-b', `event-${index}`), timestampMs: index + 100 },
          'tab-b',
          { version: 1, configurationSignature: '[]', runs: [] },
          0,
          [metric(`metric-${index}`)],
        );
      expect(scans.get('logs') ?? 0).toBeLessThanOrEqual(1);
      expect(scans.get('metricOutputs') ?? 0).toBe(0);
      expect(scans.get('generatedLogs') ?? 0).toBe(0);
      expect(scans.get('sankeyOutputs') ?? 0).toBe(0);
    } finally {
      IDBObjectStore.prototype.getAll = getAll;
      store.close();
    }
  });
});

describe('WF-01 durable configuration version', () => {
  it.each(['memory', 'indexeddb'])(
    'clears the applied nonce when replacing cached configuration in %s',
    async (kind) => {
      const namespace = `config-version-${crypto.randomUUID()}`;
      const store =
        kind === 'memory'
          ? new MemoryLogStore(100, 60_000)
          : await IndexedDbLogStore.open(namespace, 10_000, 60_000);
      await store.saveWorkflowConfiguration(new Uint8Array([1]));
      await store.saveWorkflowVersionNonce('version-one');
      expect(await store.loadWorkflowVersionNonce()).toBe('version-one');
      await store.saveWorkflowConfiguration(new Uint8Array([2]));
      expect(await store.loadWorkflowVersionNonce()).toBeUndefined();
      await store.saveWorkflowVersionNonce('version-two');
      store.close();
      if (kind === 'indexeddb') {
        const reopened = await IndexedDbLogStore.open(
          namespace,
          10_000,
          60_000,
        );
        expect(await reopened.loadWorkflowConfiguration()).toEqual(
          new Uint8Array([2]),
        );
        expect(await reopened.loadWorkflowVersionNonce()).toBe('version-two');
        reopened.close();
      }
    },
  );
});

describe('WF-10 atomic workflow commits', () => {
  const checkpoint: WorkflowSnapshot = {
    version: 1,
    sessionId: 'session-b',
    configurationSignature: '[]',
    runs: [],
  };

  it('commits a triggering log, shared capture, and checkpoint together across tabs', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 1000, 1000);
    const second = await IndexedDbLogStore.open(namespace, 1000, 1000);
    await first.append(log('session-a', 'a'));
    await second.saveWorkflowConfiguration(new Uint8Array([1, 2, 3]));
    await second.commitWorkflowEvent(
      log('session-b', 'b'),
      'tab-b',
      checkpoint,
      1,
      [metric('b:metric:0')],
    );
    first.close();
    second.close();

    const reopened = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect(await reopened.loadWorkflowConfiguration()).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(await reopened.loadWorkflowCheckpoint('tab-b')).toEqual(checkpoint);
    const capture = await reopened.claim('recovered-tab', 102, 30);
    expect(capture?.triggerSessionId).toBe('session-b');
    expect(
      (await reopened.readBatch(capture!)).map((item) => item.sessionId),
    ).toEqual(['session-a', 'session-b']);
    expect((await reopened.claimMetric('recovered-tab', 102, 30))?.id).toBe(
      'b:metric:0',
    );
    reopened.close();
  });

  it('rolls back the log and capture if checkpoint serialization fails', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const store = await IndexedDbLogStore.open(namespace, 1000, 1000);
    const invalid = {
      ...checkpoint,
      cannotClone: () => undefined,
    } as WorkflowSnapshot;
    await expect(
      store.commitWorkflowEvent(
        log('session-b', 'failed'),
        'tab-b',
        invalid,
        1,
        [metric('failed:metric:0')],
        [generated('failed:generated:0')],
      ),
    ).rejects.toThrow();
    store.close();

    const reopened = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect(await reopened.loadWorkflowCheckpoint('tab-b')).toBeUndefined();
    expect(await reopened.claim('owner', 102, 30)).toBeUndefined();
    expect(await reopened.claimMetric('owner', 102, 30)).toBeUndefined();
    expect(await reopened.loadGeneratedLogs('tab-b')).toEqual([]);
    const empty = await reopened.capture('session-b', 103);
    expect(await reopened.readBatch(empty)).toEqual([]);
    reopened.close();
  });

  it('leases metric output across tabs and recovers the same ID after interruption', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 1000, 1000);
    const second = await IndexedDbLogStore.open(namespace, 1000, 1000);
    await first.commitWorkflowEvent(
      log('session-b', 'b'),
      'tab-b',
      checkpoint,
      0,
      [metric('b:metric:0')],
    );
    expect(await first.claimMetric('tab-a', 101, 30)).toMatchObject({
      id: 'b:metric:0',
      claimedBy: 'tab-a',
      sourceLogId: 'b:metric:0',
    });
    expect(await second.claimMetric('tab-b', 120, 30)).toBeUndefined();
    first.close();
    second.close();
    const reopened = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect((await reopened.claimMetric('tab-b', 131, 30))?.id).toBe(
      'b:metric:0',
    );
    await reopened.acknowledgeMetric('b:metric:0');
    expect(await reopened.claimMetric('tab-a', 200, 30)).toBeUndefined();
    reopened.close();
  });

  it('bounds pending metric outputs and reports evictions', async () => {
    const store = await IndexedDbLogStore.open(
      `test-${crypto.randomUUID()}`,
      1000,
      1000,
      1,
    );
    expect(
      await store.commitWorkflowEvent(
        log('session-b', 'a'),
        'tab-b',
        checkpoint,
        0,
        [metric('a:metric:0')],
      ),
    ).toEqual({
      evictedMetrics: 0,
      evictedSankeys: 0,
      evictedGeneratedLogs: 0,
      evictedCommands: 0,
    });
    expect(
      await store.commitWorkflowEvent(
        log('session-b', 'b'),
        'tab-b',
        checkpoint,
        0,
        [metric('b:metric:0')],
      ),
    ).toEqual({
      evictedMetrics: 1,
      evictedSankeys: 0,
      evictedGeneratedLogs: 0,
      evictedCommands: 0,
    });
    expect((await store.claimMetric('owner', 101, 30))?.id).toBe('b:metric:0');
    expect(await store.claimMetric('owner', 101, 30)).toBeUndefined();
    store.close();
  });

  it('recovers a generated log action and atomically consumes it with the resulting log', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 1000, 1000);
    await first.commitWorkflowEvent(
      log('session-b', 'parent'),
      'tab-b',
      checkpoint,
      0,
      [],
      [generated('parent:generated:0')],
    );
    first.close();
    const resumed = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect(
      (await resumed.loadGeneratedLogs('tab-b')).map((output) => output.id),
    ).toEqual(['parent:generated:0']);
    await resumed.commitWorkflowEvent(
      log('session-b', 'parent:generated:0', 'generated'),
      'tab-b',
      checkpoint,
      0,
      [],
      [],
      'parent:generated:0',
    );
    resumed.close();
    const again = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect(await again.loadGeneratedLogs('tab-b')).toEqual([]);
    const batch = await again.capture('session-b', 101);
    expect((await again.readBatch(batch)).map((row) => row.message)).toEqual([
      'parent',
      'generated',
    ]);
    again.close();
  });

  it.each(['memory', 'indexeddb'])(
    'CMD-02/WF-10 atomically retires a pending command with its outcome in %s',
    async (kind) => {
      const namespace = `command-${crypto.randomUUID()}`;
      const open = () =>
        kind === 'memory'
          ? new MemoryLogStore(100, 60_000)
          : IndexedDbLogStore.open(namespace, 10_000, 60_000);
      const first = await open();
      const pending: PendingWorkflowCommand = {
        token: 'parent:command:0',
        sourceLogId: 'parent',
        tabId: 'tab-b',
        sessionId: 'session-b',
        startedAtMs: 100,
        details: '{"key":"echo","args":[]}',
      };
      await first.commitWorkflowEvent(
        log('session-b', 'parent'),
        'tab-b',
        checkpoint,
        0,
        [],
        [],
        undefined,
        false,
        undefined,
        undefined,
        true,
        [],
        [pending],
      );
      const resumed = kind === 'memory' ? first : await open();
      expect(await resumed.loadPendingWorkflowCommands('tab-b')).toEqual([
        pending,
      ]);
      expect(await resumed.loadPendingWorkflowCommands('other-tab')).toEqual(
        [],
      );
      await resumed.commitWorkflowEvent(
        {
          ...log('session-b', 'outcome', 'Command completed'),
          timestampMs: 101,
        },
        'tab-b',
        checkpoint,
        0,
        [],
        [],
        undefined,
        false,
        undefined,
        undefined,
        true,
        [],
        [],
        pending.token,
      );
      expect(await resumed.loadPendingWorkflowCommands('tab-b')).toEqual([]);
      if (kind === 'indexeddb') {
        first.close();
        resumed.close();
        const again = await open();
        expect(await again.loadPendingWorkflowCommands('tab-b')).toEqual([]);
        expect(
          (await again.readBatch(await again.capture('session-b', 101))).map(
            (row) => row.id,
          ),
        ).toEqual(['parent', 'outcome']);
        again.close();
      }
    },
  );

  it('bounds pending generated actions with explicit loss accounting', async () => {
    const store = new MemoryLogStore(10, 1000, 1000, 1);
    expect(
      await store.commitWorkflowEvent(
        log('session-b', 'parent'),
        'tab-b',
        checkpoint,
        0,
        [],
        [generated('one'), generated('two')],
      ),
    ).toEqual({
      evictedMetrics: 0,
      evictedSankeys: 0,
      evictedGeneratedLogs: 1,
      evictedCommands: 0,
    });
    expect(
      (await store.loadGeneratedLogs('tab-b')).map((output) => output.id),
    ).toEqual(['two']);
  });
});

describe('BUF-01 IndexedDB schema upgrades', () => {
  it('rejects a blocked upgrade and closes a late successful connection', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const oldDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`bitdrift-browser-${namespace}`, 5);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await expect(IndexedDbLogStore.open(namespace, 1000, 1000)).rejects.toThrow(
      'browser IndexedDB upgrade blocked',
    );
    oldDb.close();
    const reopened = await IndexedDbLogStore.open(namespace, 1000, 1000);
    await reopened.append(log('session', 'after-block'));
    reopened.close();
  });

  it('preserves v1 logs as an unprocessed backlog while adding newer stores', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const dbName = `bitdrift-browser-${namespace}`;
    const oldDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        const logs = request.result.createObjectStore('logs', {
          keyPath: 'id',
        });
        logs.createIndex('time', 'timestampMs');
        request.result.createObjectStore('captures', { keyPath: 'id' });
        request.result.createObjectStore('configuration', { keyPath: 'key' });
        request.result.createObjectStore('workflowState', { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = oldDb.transaction('logs', 'readwrite');
      tx.objectStore('logs').put(log('old-session', 'old-log'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    oldDb.close();

    const upgraded = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect(
      (await upgraded.loadUnprocessedLogs('old-log')).map((row) => row.id),
    ).toEqual(['old-log']);
    const batch = await upgraded.capture('new-session', 101);
    expect((await upgraded.readBatch(batch)).map((row) => row.id)).toEqual([
      'old-log',
    ]);
    await upgraded.commitWorkflowEvent(
      log('new-session', 'new-log'),
      'tab',
      {
        version: 1,
        sessionId: 'new-session',
        configurationSignature: '[]',
        runs: [],
      },
      0,
      [metric('new-log:metric:0')],
    );
    expect((await upgraded.claimMetric('owner', 101, 30))?.id).toBe(
      'new-log:metric:0',
    );
    upgraded.close();
  });

  it('retains v4 metric outputs while adding the v5 Sankey queue', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const oldDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`bitdrift-browser-${namespace}`, 4);
      request.onupgradeneeded = () => {
        const logs = request.result.createObjectStore('logs', {
          keyPath: 'id',
        });
        logs.createIndex('time', 'timestampMs');
        for (const name of [
          'captures',
          'configuration',
          'workflowState',
          'metricOutputs',
          'generatedLogs',
          'workflowProcessed',
        ])
          request.result.createObjectStore(name, {
            keyPath:
              name === 'configuration' || name === 'workflowState'
                ? 'key'
                : 'id',
          });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = oldDb.transaction('metricOutputs', 'readwrite');
      tx.objectStore('metricOutputs').put(metric('old:metric:0'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    oldDb.close();
    const upgraded = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect((await upgraded.claimMetric('owner', 101, 30))?.id).toBe(
      'old:metric:0',
    );
    await upgraded.commitWorkflowEvent(
      log('session', 'new'),
      'tab',
      { version: 1, configurationSignature: '[]', runs: [] },
      0,
      [],
      [],
      undefined,
      false,
      undefined,
      undefined,
      true,
      [
        {
          id: 'new:sankey:0',
          sourceLogId: 'new',
          sessionId: 'session',
          timestampMs: 100,
          diagramId: 'journey',
          pathId: 'hash',
          nodes: ['first'],
          isTrimmed: false,
          status: 'pending',
        },
      ],
    );
    expect((await upgraded.claimSankey('owner', 101, 30))?.id).toBe(
      'new:sankey:0',
    );
    upgraded.close();
  });

  it('counts retained v5 logs when initializing v6 byte accounting', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const oldDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`bitdrift-browser-${namespace}`, 5);
      request.onupgradeneeded = () => {
        const logs = request.result.createObjectStore('logs', {
          keyPath: 'id',
        });
        logs.createIndex('time', 'timestampMs');
        request.result.createObjectStore('captures', { keyPath: 'id' });
        request.result.createObjectStore('configuration', { keyPath: 'key' });
        request.result.createObjectStore('workflowProcessed', {
          keyPath: 'id',
        });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = oldDb.transaction('logs', 'readwrite');
      tx.objectStore('logs').put({
        ...log('old-session', 'old-log'),
        timestampMs: 90,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    oldDb.close();
    const upgraded = await IndexedDbLogStore.open(namespace, 150, 1000);
    await upgraded.append(log('new-session', 'new-log'));
    const batch = await upgraded.capture('new-session', 101);
    expect((await upgraded.readBatch(batch)).map((row) => row.id)).toEqual([
      'new-log',
    ]);
    upgraded.close();
  });

  it('preserves v6 logs and workflow state while adding the v7 command outbox', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const checkpoint: WorkflowSnapshot = {
      version: 1,
      sessionId: 'old-session',
      configurationSignature: '[]',
      runs: [],
    };
    const oldDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`bitdrift-browser-${namespace}`, 6);
      request.onupgradeneeded = () => {
        const db = request.result;
        const logs = db.createObjectStore('logs', { keyPath: 'id' });
        logs.createIndex('time', 'timestampMs');
        for (const name of [
          'captures',
          'configuration',
          'workflowState',
          'metricOutputs',
          'sankeyOutputs',
          'generatedLogs',
          'workflowProcessed',
        ])
          db.createObjectStore(name, {
            keyPath:
              name === 'configuration' || name === 'workflowState'
                ? 'key'
                : 'id',
          });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = oldDb.transaction(['logs', 'workflowState'], 'readwrite');
      tx.objectStore('logs').put(log('old-session', 'old-log'));
      tx.objectStore('workflowState').put({
        key: 'old-tab',
        savedAtMs: Date.now(),
        snapshot: checkpoint,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    oldDb.close();

    const upgraded = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect(await upgraded.loadWorkflowCheckpoint('old-tab')).toEqual(
      checkpoint,
    );
    expect(
      (await upgraded.loadUnprocessedLogs('old-log')).map((row) => row.id),
    ).toEqual(['old-log']);
    expect(await upgraded.loadPendingWorkflowCommands('old-tab')).toEqual([]);
    const pending: PendingWorkflowCommand = {
      token: 'new-log:command:0',
      sourceLogId: 'new-log',
      tabId: 'old-tab',
      sessionId: 'old-session',
      startedAtMs: 101,
      details: '{"key":"lookup","args":{}}',
    };
    await upgraded.commitWorkflowEvent(
      log('old-session', 'new-log'),
      'old-tab',
      checkpoint,
      0,
      [],
      [],
      undefined,
      false,
      undefined,
      undefined,
      true,
      [],
      [pending],
    );
    expect(await upgraded.loadPendingWorkflowCommands('old-tab')).toEqual([
      pending,
    ]);
    upgraded.close();
  });
});

describe('WF-01 initial configuration backlog', () => {
  it('uses monotonic event order when multiple logs share one millisecond', async () => {
    const store = await IndexedDbLogStore.open(
      `test-${crypto.randomUUID()}`,
      1000,
      1000,
    );
    await store.append({
      ...log('session-a', 'z'),
      tabId: 'tab',
      order: 100001,
    });
    await store.append({
      ...log('session-a', 'a'),
      tabId: 'tab',
      order: 100002,
    });
    expect(
      (await store.loadUnprocessedLogs('tab')).map((row) => row.id),
    ).toEqual(['z', 'a']);
    store.close();
  });

  it('isolates unprocessed logs by tab and checkpoints each processed event', async () => {
    const namespace = `test-${crypto.randomUUID()}`;
    const first = await IndexedDbLogStore.open(namespace, 1000, 1000);
    const second = await IndexedDbLogStore.open(namespace, 1000, 1000);
    await first.append(log('session-a', 'tab-a'));
    await second.append(log('session-b', 'tab-b'));
    expect(
      (await first.loadUnprocessedLogs('tab-a')).map((row) => row.id),
    ).toEqual(['tab-a']);
    expect(
      (await first.loadUnprocessedLogs('tab-b')).map((row) => row.id),
    ).toEqual(['tab-b']);
    await first.commitWorkflowEvent(
      log('session-a', 'tab-a'),
      'tab-a',
      {
        version: 1,
        sessionId: 'session-a',
        configurationSignature: '[]',
        runs: [],
      },
      0,
    );
    first.close();
    second.close();
    const reopened = await IndexedDbLogStore.open(namespace, 1000, 1000);
    expect(await reopened.loadUnprocessedLogs('tab-a')).toEqual([]);
    expect(
      (await reopened.loadUnprocessedLogs('tab-b')).map((row) => row.id),
    ).toEqual(['tab-b']);
    reopened.close();
  });
});

describe('WF-05 workflow run isolation', () => {
  it('does not carry a partial run into a new session', () => {
    const engine = new WorkflowEngine();
    engine.configure([
      {
        id: 'two-step',
        execution: 'exclusive',
        states: [
          {
            id: 'start',
            transitions: [
              {
                to: 'waiting',
                matcher: {
                  type: 'message',
                  predicate: { op: 'equals', value: 'start' },
                },
              },
            ],
          },
          {
            id: 'waiting',
            transitions: [
              {
                to: 'end',
                matcher: {
                  type: 'message',
                  predicate: { op: 'equals', value: 'finish' },
                },
                actions: [{ type: 'capture' }],
              },
            ],
          },
          { id: 'end', transitions: [] },
        ],
      },
    ]);
    expect(engine.process(log('a', '1', 'start'))).toHaveLength(0);
    expect(engine.process(log('b', '2', 'finish'))).toHaveLength(0);
    expect(engine.process(log('b', '3', 'start'))).toHaveLength(0);
    expect(engine.process(log('b', '4', 'finish'))).toHaveLength(1);
  });
});

describe('SESS-06/SESS-07 tab continuity and relationships', () => {
  it('records a confirmed opener parent separately from a later same-tab successor', async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const listeners = new Map<string, Set<(event: MessageEvent) => void>>();
    const opener = {
      postMessage: (message: { type: string }, origin: string) => {
        expect(message.type).toBe('bitdrift-parent-request');
        expect(origin).toBe('https://example.test');
        for (const listener of listeners.get('message') ?? [])
          listener({
            source: opener,
            origin,
            data: {
              type: 'bitdrift-parent-response',
              sessionId: 'parent-session',
            },
          } as unknown as MessageEvent);
      },
    };
    Object.defineProperty(globalThis, 'window', {
      value: {
        opener,
        location: { origin: 'https://example.test' },
        setTimeout,
        clearTimeout,
        addEventListener: (
          name: string,
          listener: (event: MessageEvent) => void,
        ) => {
          const callbacks =
            listeners.get(name) ?? new Set<(event: MessageEvent) => void>();
          callbacks.add(listener);
          listeners.set(name, callbacks);
        },
        removeEventListener: (
          name: string,
          listener: (event: MessageEvent) => void,
        ) => {
          listeners.get(name)?.delete(listener);
        },
      },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: storage,
      configurable: true,
    });
    try {
      const child = await TabSession.create('parent-test', 30_000);
      expect(child.parentSessionId).toBe('parent-session');
      expect(child.previousSessionId).toBeUndefined();
      const firstSessionId = child.sessionId;
      const successor = child.newSession();
      expect(successor).not.toBe(firstSessionId);
      expect(child.previousSessionId).toBe(firstSessionId);
      expect(child.parentSessionId).toBeUndefined();
      child.close();
    } finally {
      delete (globalThis as { window?: unknown }).window;
      delete (globalThis as { localStorage?: unknown }).localStorage;
      delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  });

  it('retains a session with matching navigation history and splits copied storage in a new tab', async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const nav = {
      currentEntry: { key: 'entry-a' },
      entries: () => [{ key: nav.currentEntry.key }],
    };
    const listeners = new Map<string, Set<() => void>>();
    const fakeWindow = {
      navigation: nav,
      opener: null,
      addEventListener: (name: string, listener: () => void) => {
        const callbacks = listeners.get(name) ?? new Set<() => void>();
        callbacks.add(listener);
        listeners.set(name, callbacks);
      },
      removeEventListener: (name: string, listener: () => void) => {
        listeners.get(name)?.delete(listener);
      },
    };
    Object.defineProperty(globalThis, 'window', {
      value: fakeWindow,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: storage,
      configurable: true,
    });
    try {
      const first = await TabSession.create('test', 30_000);
      const firstId = first.sessionId;
      const firstOwner = first.commandOwnerId;
      const saved = values.get('bitdrift-session-test')!;
      const copied = await TabSession.create('test', 30_000);
      expect(copied.sessionId).not.toBe(firstId);
      expect(copied.commandOwnerId).not.toBe(firstOwner);
      copied.close();
      values.set('bitdrift-session-test', saved);
      for (const listener of listeners.get('pagehide') ?? []) listener();
      first.close();
      const reloaded = await TabSession.create('test', 30_000);
      expect(reloaded.sessionId).toBe(firstId);
      expect(reloaded.commandOwnerId).toBe(firstOwner);
      expect(reloaded.previousSessionId).toBeUndefined();
      const successor = reloaded.newSession();
      expect(successor).not.toBe(firstId);
      expect(reloaded.previousSessionId).toBe(firstId);
      expect(reloaded.parentSessionId).toBeUndefined();
      reloaded.close();
      nav.currentEntry.key = 'entry-b';
      const newTab = await TabSession.create('test', 30_000);
      expect(newTab.sessionId).not.toBe(successor);
      expect(newTab.commandOwnerId).not.toBe(firstOwner);
      newTab.close();
    } finally {
      delete (globalThis as { window?: unknown }).window;
      delete (globalThis as { localStorage?: unknown }).localStorage;
      delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  });
});
