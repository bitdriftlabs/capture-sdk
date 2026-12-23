// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create } from '@bufbuild/protobuf';
import {
  initialize,
  IndexedDbLogStore,
  MemoryLogStore,
  WorkflowProto,
} from '../src/index.js';
import { BufferRouter } from '../src/buffer-config.js';
import { RegexWorker, regexTest } from '../src/browser-regex.js';
import type { ApiRequest } from '../src/generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import { BufferConfigListSchema } from '../src/generated/bitdrift_public/protobuf/config/v1/config_pb.js';
import {
  captureReplayFrame,
  startWireframeReplay,
} from '../../../examples/browser/wireframe.js';
import { CaptureUploader } from '../src/upload.js';
import type { BrowserLog, Fields, LogStore } from '../src/types.js';
import type { TabSession } from '../src/session.js';
import type { WorkflowDefinition } from '../src/workflow.js';

function installPage() {
  const values = new Map<string, string>();
  const setItem = jest.fn((key: string, value: string) => {
    values.set(key, value);
  });
  const history = jest.fn(() => [{ key: 'entry' }]);
  const page = Object.assign(new EventTarget(), {
    opener: null,
    location: { origin: 'https://app.example' },
    navigation: Object.assign(new EventTarget(), {
      entries: history,
      currentEntry: { key: 'entry' },
    }),
  });
  const viewport = Object.assign(new EventTarget(), { hidden: false });
  const storage = {
    setItem,
    getItem: (key: string) => values.get(key) ?? null,
  };
  Object.assign(globalThis, {
    window: page,
    document: viewport,
    localStorage: storage,
    sessionStorage: storage,
  });
  return { page, viewport, history, setItem };
}

const options = () => ({
  appId: `host-impact-${crypto.randomUUID()}`,
  apiKey: 'test-key',
  endpoint: 'https://api.example',
  webSocketUrl: null,
});
const row = (id: string, bytes = 300, timestampMs = 10_000): BrowserLog => ({
  id,
  timestampMs,
  sessionId: 'session',
  tabId: 'tab',
  message: 'history',
  fields: {},
  level: 'info',
  bytes,
});

function twoStateWorkflow(
  predicate: { op: 'equals' | 'regex'; value: string },
  actions: NonNullable<
    WorkflowDefinition['states'][number]['transitions'][number]['actions']
  > = [],
): WorkflowDefinition {
  return {
    id: 'workflow',
    execution: 'exclusive',
    states: [
      {
        id: 'initial',
        transitions: [
          { to: 'finished', matcher: { type: 'message', predicate }, actions },
        ],
      },
      { id: 'finished', transitions: [] },
    ],
  };
}

test('finds eviction candidates without materializing retained logs under sustained byte pressure', async () => {
  const store = await IndexedDbLogStore.open(
    crypto.randomUUID(),
    10_000,
    60_000,
  );
  const scans = jest.spyOn(IDBIndex.prototype, 'getAll');
  const cursors = jest.spyOn(IDBIndex.prototype, 'openKeyCursor');
  try {
    for (let index = 0; index < 70; index++)
      await store.append(row(String(index), 300, 10_000 + index));
    expect(scans.mock.contexts.some((index) => index.name === 'time')).toBe(
      false,
    );
    const pruningPasses = cursors.mock.contexts.filter(
      (index) => index.name === 'time',
    );
    expect(pruningPasses.length).toBeGreaterThan(1);
    expect(pruningPasses.length).toBeLessThan(20);
    const retained = await store.loadUnprocessedLogs('tab');
    expect(retained.length * 300).toBeLessThanOrEqual(10_000);
    expect(retained.at(-1)?.id).toBe('69');
  } finally {
    scans.mockRestore();
    cursors.mockRestore();
    store.close();
  }
});

test.each(['IndexedDB', 'memory'])(
  'bounds queued manifests by count and age in %s',
  async (backend) => {
    const store =
      backend === 'IndexedDB'
        ? await IndexedDbLogStore.open(crypto.randomUUID(), 10_000, 60_000)
        : new MemoryLogStore(10, 60_000);
    try {
      await store.append(row('event'));
      const first = await store.capture('session', 10_000);
      for (let index = 1; index < 70; index++)
        await store.capture('session', 10_000 + index);
      const next = await store.claim('uploader', 10_100, 30);
      expect(next?.id).not.toBe(first.id);
      const claims = next ? [next] : [];
      if (next) await store.acknowledge(next.id);
      for (
        let batch = await store.claim('uploader', 10_100, 30);
        batch;
        batch = await store.claim('uploader', 10_100, 30)
      ) {
        claims.push(batch);
        await store.acknowledge(batch.id);
      }
      expect(claims).toHaveLength(64);
      await store.capture('session', 11_000);
      expect(
        await store.claim('uploader', 11_000 + 86_400_001, 30),
      ).toBeUndefined();
    } finally {
      store.close();
    }
  },
);

test('trims legacy unbounded capture manifests during IndexedDB upgrade', async () => {
  const namespace = crypto.randomUUID();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(`bitdrift-browser-${namespace}`, 8);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      const manifests = request.result.createObjectStore('captures', {
        keyPath: 'id',
      });
      for (let index = 0; index < 70; index++)
        manifests.put({
          id: String(index),
          triggerSessionId: 'session',
          createdAtMs: 10_000 + index,
          eventIds: [],
          status: 'pending',
        });
    };
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
  });
  const store = await IndexedDbLogStore.open(namespace, 10_000, 60_000);
  try {
    expect(await store.claim('owner', 10_100, 30)).toMatchObject({ id: '6' });
  } finally {
    store.close();
  }
});

test.each(['IndexedDB', 'memory'])(
  'bounds manifest bytes independently of log bytes in %s',
  async (backend) => {
    const store =
      backend === 'IndexedDB'
        ? await IndexedDbLogStore.open(crypto.randomUUID(), 200_000, 60_000)
        : new MemoryLogStore(200, 60_000);
    try {
      for (let index = 0; index < 100; index++)
        await store.append(row(`${index}-${'x'.repeat(700)}`, 800));
      for (let index = 0; index < 40; index++)
        await store.capture('session', 10_000 + index);
      let claimed = 0;
      for (
        let batch = await store.claim('uploader', 11_000, 30);
        batch;
        batch = await store.claim('uploader', 11_000, 30)
      ) {
        expect(batch.eventIds).toHaveLength(100);
        claimed++;
        await store.acknowledge(batch.id);
      }
      expect(claimed).toBeGreaterThan(0);
      expect(claimed).toBeLessThan(32);
    } finally {
      store.close();
    }
  },
);

test('terminates an unresponsive regex worker while the host can run tasks', async () => {
  installPage();
  const OriginalWorker = globalThis.Worker;
  const terminate = jest.fn();
  globalThis.Worker = class extends OriginalWorker {
    postMessage(data: { pattern: string }): void {
      if (data.pattern !== '^slow$') super.postMessage(data);
    }
    terminate(): void {
      terminate();
      super.terminate();
    }
  };
  const sdk = await initialize(options());
  try {
    sdk.configurePreviewWorkflows([
      twoStateWorkflow({ op: 'regex', value: '^slow$' }),
    ]);
    const logging = sdk.log('info', 'slow');
    const host = await Promise.race([
      logging.then(() => 'log completed'),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('host task ran'), 0),
      ),
    ]);
    expect(host).toBe('host task ran');
    await logging;
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(sdk.getStatus().diagnosticCounts.regex_workflow_skipped).toBe(1);
    sdk.configurePreviewWorkflows([
      twoStateWorkflow({ op: 'regex', value: '^fast$' }),
    ]);
    await sdk.log('info', 'fast');
    expect(
      (await sdk.readCapture(await sdk.capture())).map((log) => log.message),
    ).toEqual(['slow', 'fast']);
  } finally {
    await sdk.shutdown();
    globalThis.Worker = OriginalWorker;
  }
});

test('shares a generation budget across a branching workflow and keeps later logs flowing', async () => {
  installPage();
  const sdk = await initialize(options());
  const store = (sdk as unknown as { store: LogStore }).store;
  const writes = jest.spyOn(store, 'commitWorkflowEvent');
  try {
    sdk.configurePreviewWorkflows([
      twoStateWorkflow(
        { op: 'equals', value: 'loop' },
        Array.from({ length: 4 }, (_, index) => ({
          type: 'generatedLog',
          id: String(index),
          message: 'loop',
        })),
      ),
    ]);
    await sdk.log('info', 'loop');
    const firstCommit = writes.mock.calls[0];
    const firstGeneration = firstCommit[5] ?? [];
    expect(firstGeneration).toHaveLength(4);
    expect(
      firstGeneration.reduce(
        (count, output) => count + output.remainingEvents!,
        firstGeneration.length,
      ),
    ).toBe(64);
    expect(
      firstGeneration.reduce(
        (bytes, output) => bytes + output.remainingBytes!,
        0,
      ),
    ).toBeLessThan(512 * 1024);
    await sdk.log('info', 'later');
    const logs = await sdk.readCapture(await sdk.capture());
    expect(
      logs.filter((log) => log.generatedLogId !== undefined).length,
    ).toBeGreaterThan(4);
    expect(logs.length).toBeLessThanOrEqual(66);
    expect(logs.at(-1)?.message).toBe('later');
    expect(
      sdk.getStatus().diagnosticCounts.generated_log_limit,
    ).toBeGreaterThan(0);
  } finally {
    writes.mockRestore();
    await sdk.shutdown();
  }
});

test('rejects oversized inputs before serialization or provider calls', async () => {
  installPage();
  const sdk = await initialize(options());
  const provider = jest.fn(() => ({}));
  sdk.addFieldProvider(provider);
  const encode = jest.spyOn(TextEncoder.prototype, 'encode');
  try {
    const huge = 'x'.repeat(2_000_000);
    const hugeArray = new Array(2_000_000);
    const visit = jest.fn(() => 'nested');
    Object.defineProperty(hugeArray, 0, { get: visit });
    const messages = [
      sdk.log('info', huge),
      sdk.log('info', 'oversized string', { huge }),
      sdk.log('info', 'oversized array', { hugeArray } as Fields),
    ];
    expect(provider).toHaveBeenCalledTimes(2);
    expect(visit).not.toHaveBeenCalled();
    expect(encode).not.toHaveBeenCalled();
    await Promise.all(messages);
    await sdk.log('info', 'small');
    expect(
      (await sdk.readCapture(await sdk.capture())).map((log) => log.message),
    ).toEqual(['small']);
  } finally {
    encode.mockRestore();
    await sdk.shutdown();
  }
});

test('updates input activity in memory and writes the latest session on pagehide', async () => {
  const { page, history, setItem } = installPage();
  const setup = options();
  const sdk = await initialize(setup);
  const id = sdk.startNewSession('latest');
  try {
    history.mockClear();
    setItem.mockClear();
    for (let index = 0; index < 50; index++)
      page.dispatchEvent(new Event('keydown'));
    expect(history).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    page.dispatchEvent(new Event('pagehide'));
    expect(history).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledTimes(1);
  } finally {
    await sdk.shutdown();
  }
  const resumed = await initialize(setup);
  try {
    expect(resumed.sessionId).toBe(id);
  } finally {
    await resumed.shutdown();
  }
});

test('gates upload database work on the handshake and avoids frequent idle polls', async () => {
  jest.useFakeTimers();
  const store = new MemoryLogStore(10, 60_000);
  const claim = jest.spyOn(store, 'claim');
  let connected = false;
  const uploader = new CaptureUploader({
    store: () => store,
    connected: () => connected,
    owner: 'owner',
    bufferUuid: 'buffer',
    send: () => true,
  });
  try {
    uploader.start();
    await jest.advanceTimersByTimeAsync(20_000);
    expect(claim).not.toHaveBeenCalled();
    connected = true;
    uploader.wake();
    await jest.advanceTimersByTimeAsync(9_000);
    expect(claim).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(claim).toHaveBeenCalledTimes(2);
  } finally {
    uploader.stop();
    jest.useRealTimers();
  }
});

test('keeps memory fallback below an encoded byte budget after storage is denied', async () => {
  installPage();
  const deny = jest
    .spyOn(IDBFactory.prototype, 'open')
    .mockImplementation(() => {
      throw new DOMException('storage denied', 'SecurityError');
    });
  const sdk = await initialize(options());
  try {
    expect(sdk.getStatus().persistence).toBe('memory');
    for (let index = 0; index < 48; index++)
      await sdk.log('info', `${index}`, { payload: 'x'.repeat(56_000) });
    const logs = await sdk.readCapture(await sdk.capture());
    expect(
      logs.reduce((bytes, log) => bytes + log.bytes, 0),
    ).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(logs.length).toBeLessThan(48);
    expect(logs.at(-1)?.message).toBe('47');
  } finally {
    deny.mockRestore();
    await sdk.shutdown();
  }
});

test('defers the initial replay and stops requesting layout when the frame budget expires', async () => {
  const { page, viewport } = installPage();
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  const bounds = jest.fn(() => ({ left: 0, top: 0, right: 10, bottom: 10 }));
  const child = {
    tagName: 'DIV',
    children: [],
    getAttribute: () => null,
    hasAttribute: () => false,
    getBoundingClientRect: bounds,
  };
  Object.assign(viewport, {
    body: { ...child, children: Array(2_000).fill(child) },
  });
  let clock = 0;
  const timer = jest.spyOn(performance, 'now').mockImplementation(() => clock);
  const style = jest.fn(() => {
    clock += 3;
    return {
      display: 'block',
      opacity: '1',
      visibility: 'visible',
      zIndex: '0',
      backgroundColor: 'transparent',
    };
  });
  Object.assign(page, {
    document: viewport,
    innerWidth: 320,
    innerHeight: 180,
    getComputedStyle: style,
  });
  const sdk = await initialize({ ...options(), sessionReplay: true });
  try {
    sdk.registerReplayRecorder(startWireframeReplay);
    expect(style).not.toHaveBeenCalled();
    jest.advanceTimersByTime(0);
    expect(style).toHaveBeenCalledTimes(3);
    expect(bounds).toHaveBeenCalledTimes(2);
    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs[0]?.message).toBe('Screen captured');
  } finally {
    await sdk.shutdown();
    timer.mockRestore();
    jest.useRealTimers();
  }
});

test('walks each provider snapshot once regardless of how many other providers are installed', async () => {
  installPage();
  const sdk = await initialize(options());
  const payload = Array(256).fill(7);
  sdk.addFieldProvider(() => ({ payload }));
  for (let index = 1; index < 32; index++)
    sdk.addFieldProvider(() => {
      payload[0] = 99;
      return { payload: [0] };
    });
  const descriptor = Object.getOwnPropertyDescriptor;
  let arrayVisits = 0;
  const instrument = jest
    .spyOn(Object, 'getOwnPropertyDescriptor')
    .mockImplementation((object, key) => {
      if (Array.isArray(object)) arrayVisits++;
      return descriptor(object, key);
    });
  try {
    const recorded = sdk.log('info', 'provider fields');
    expect(arrayVisits).toBeLessThanOrEqual(payload.length * 2);
    await recorded;
    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs[0]?.fields.payload).toEqual(Array(256).fill(7));
  } finally {
    instrument.mockRestore();
    await sdk.shutdown();
  }
});

test('preserves a pending capture when eviction reaches the hard cap without reaching headroom', async () => {
  const store = await IndexedDbLogStore.open(crypto.randomUUID(), 1000, 60_000);
  try {
    for (let index = 0; index < 5; index++)
      await store.append(row(`old-${index}`, 190, 10_000 + index));
    const pending = await store.capture('session', 10_005);
    await store.append(row('new', 100, 10_006));
    expect(await store.claim('owner', 10_007, 30)).toMatchObject({
      id: pending.id,
    });
    expect((await store.readBatch(pending)).map(({ id }) => id)).toEqual(
      pending.eventIds,
    );
    expect(await store.loadUnprocessedLogs('tab')).toHaveLength(5);
  } finally {
    store.close();
  }
});

test('avoids rescanning protected history on rejected appends and sees another tab release it', async () => {
  const namespace = crypto.randomUUID();
  const store = await IndexedDbLogStore.open(namespace, 31_500, 60_000);
  const otherTab = await IndexedDbLogStore.open(namespace, 31_500, 60_000);
  const advance = jest.spyOn(IDBCursor.prototype, 'continue');
  const logAdvances = () =>
    advance.mock.contexts.filter(
      ({ source }: IDBCursor) =>
        'objectStore' in source && source.objectStore.name === 'logs',
    ).length;
  try {
    for (let index = 0; index < 100; index++)
      await store.append(row(`history-${index}`, 300, 10_000 + index));
    const pending = await store.capture('session', 10_100);
    // A tab that has only read pre-upgrade manifests also needs the fast path.
    const { database } = store as unknown as { database: IDBDatabase };
    const tx = database.transaction('configuration', 'readwrite');
    const metadata = tx.objectStore('configuration');
    const saved = metadata.get('captureManifestBytes');
    saved.onsuccess = () =>
      metadata.put({ key: 'captureManifestBytes', total: saved.result.total });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    advance.mockClear();
    await store.append(row('rejected-first', 1800, 10_101));
    expect(logAdvances()).toBeGreaterThanOrEqual(100);

    advance.mockClear();
    for (let index = 0; index < 5; index++)
      await store.append(row(`rejected-${index}`, 1800, 10_102 + index));
    expect(logAdvances()).toBeLessThan(10);
    expect((await store.readBatch(pending)).map(({ id }) => id)).toEqual(
      pending.eventIds,
    );
    expect(await store.loadUnprocessedLogs('tab')).toHaveLength(100);

    await otherTab.acknowledge(pending.id);
    await store.append(row('accepted', 1800, 10_107));
    const kept = await store.loadUnprocessedLogs('tab');
    expect(kept.at(-1)?.id).toBe('accepted');
    expect(kept.some(({ id }) => id === 'history-0')).toBe(false);
  } finally {
    advance.mockRestore();
    store.close();
    otherTab.close();
  }
});

test('bounds workflow manifest writes before storing a burst of capture actions', async () => {
  const store = await IndexedDbLogStore.open(
    crypto.randomUUID(),
    10_000_000,
    60_000,
  );
  const put = jest.spyOn(IDBObjectStore.prototype, 'put');
  try {
    for (let index = 0; index < 1_000; index++)
      await store.append(row(crypto.randomUUID()));
    const prior = await store.capture('session', 10_001);
    put.mockClear();
    await store.commitWorkflowEvent(
      row(crypto.randomUUID(), 300, 10_002),
      'tab',
      { version: 1, configurationSignature: '[]', runs: [] },
      64,
    );
    let batches = 0;
    let bytes = 0;
    for (const [index, [batch]] of put.mock.calls.entries()) {
      if (put.mock.contexts[index].name !== 'captures') continue;
      batches++;
      bytes +=
        512 +
        2 * (batch.id.length + batch.triggerSessionId.length) +
        (batch.eventIds as string[]).reduce(
          (sum, id) => sum + 16 + 2 * id.length,
          0,
        );
    }
    expect(bytes).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(batches).toBeGreaterThan(1);
    expect(batches).toBeLessThan(64);
    expect((await store.claim('owner', 10_003, 30))?.id).not.toBe(prior.id);
  } finally {
    put.mockRestore();
    store.close();
  }
});

test('isolates a blocked worker from other buffers, existing logs, and workflow decisions', async () => {
  installPage();
  const worker = jest.spyOn(globalThis, 'Worker').mockImplementation(() => {
    throw new DOMException('CSP blocked worker', 'SecurityError');
  });
  const onMetric = jest.fn();
  const sdk = await initialize({ ...options(), onMetric });
  try {
    await sdk.log('info', 'before config');
    const buffers = BufferRouter.compile(
      create(BufferConfigListSchema, {
        bufferConfig: [
          {
            id: 'regex',
            type: 0,
            filters: [
              {
                filter: {
                  matchType: {
                    case: 'notMatcher',
                    value: {
                      matchType: {
                        case: 'baseMatcher',
                        value: {
                          matchType: {
                            case: 'messageMatch',
                            value: { matchType: 2, matchValue: '^different$' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
          {
            id: 'ordinary',
            type: 0,
            filters: [
              {
                filter: {
                  matchType: {
                    case: 'baseMatcher',
                    value: {
                      matchType: { case: 'anyMatch', value: {} },
                    },
                  },
                },
              },
            ],
          },
        ],
      }),
    );
    await sdk.configureWorkflows(
      create(WorkflowProto.WorkflowsConfigurationSchema),
      buffers,
    );
    const failing: WorkflowDefinition = {
      id: 'failing',
      execution: 'exclusive',
      states: [
        {
          id: 'start',
          transitions: [
            {
              to: 'primed',
              matcher: {
                type: 'message',
                predicate: { op: 'equals', value: 'prime' },
              },
            },
          ],
        },
        {
          id: 'primed',
          transitions: [
            {
              to: 'end',
              matcher: {
                type: 'message',
                predicate: { op: 'equals', value: 'probe' },
              },
              actions: [{ type: 'metric', name: 'partial', value: 1 }],
            },
            {
              to: 'end',
              matcher: {
                type: 'not',
                child: {
                  type: 'message',
                  predicate: { op: 'regex', value: '^different$' },
                },
              },
              actions: [{ type: 'metric', name: 'negation', value: 1 }],
            },
          ],
        },
        { id: 'end', transitions: [] },
      ],
    };
    sdk.configurePreviewWorkflows([
      failing,
      twoStateWorkflow({ op: 'equals', value: 'probe' }, [
        { type: 'metric', name: 'ordinary', value: 1 },
      ]),
    ]);
    await sdk.log('info', 'prime');
    const before = sdk.workflows
      .snapshot()
      .runs.find(([id]) => id === 'failing');
    expect(before?.[1].some((run) => run.states.includes('primed'))).toBe(true);
    await sdk.log('info', 'probe');
    expect(
      sdk.workflows.snapshot().runs.find(([id]) => id === 'failing'),
    ).toEqual(before);
    expect(onMetric.mock.calls).toEqual([['ordinary', 1]]);
    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs.map(({ message, bufferIds }) => [message, bufferIds])).toEqual([
      ['before config', ['ordinary']],
      ['prime', ['ordinary']],
      ['probe', ['ordinary']],
    ]);
    expect(sdk.getStatus().diagnosticCounts).toMatchObject({
      regex_buffer_skipped: 3,
      regex_workflow_skipped: 1,
    });
  } finally {
    await sdk.shutdown();
    worker.mockRestore();
  }
});

test('preserves structured fields through exact buffer routing', async () => {
  installPage();
  const sdk = await initialize(options());
  try {
    const buffers = BufferRouter.compile(
      create(BufferConfigListSchema, {
        bufferConfig: [
          {
            id: 'structured',
            type: 0,
            filters: [
              {
                filter: {
                  matchType: {
                    case: 'baseMatcher',
                    value: {
                      matchType: {
                        case: 'tagMatch',
                        value: {
                          tagKey: 'context',
                          matchType: 0,
                          matchValue: '[object Object]',
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
        ],
      }),
    );
    await sdk.configureWorkflows(
      create(WorkflowProto.WorkflowsConfigurationSchema),
      buffers,
    );
    await sdk.log('info', 'structured', { context: { route: '/checkout' } });
    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs).toMatchObject([
      {
        fields: { context: { route: '/checkout' } },
        bufferIds: ['structured'],
      },
    ]);
    expect(
      sdk.getStatus().diagnosticCounts.regex_event_dropped,
    ).toBeUndefined();
  } finally {
    await sdk.shutdown();
  }
});

test('drains queued worker-backed logs and their effects before shutdown completes', async () => {
  installPage();
  const onMetric = jest.fn();
  const setup = { ...options(), onMetric };
  const sdk = await initialize(setup);
  sdk.configurePreviewWorkflows([
    twoStateWorkflow({ op: 'regex', value: '^queued$' }, [
      { type: 'metric', name: 'completed', value: 1 },
    ]),
  ]);
  const logged = sdk.log('info', 'queued');
  const shutdown = sdk.shutdown();
  expect(sdk.shutdown()).toBe(shutdown);
  await shutdown;
  await logged;
  expect(onMetric.mock.calls).toEqual([['completed', 1]]);
  const reopened = await initialize(setup);
  try {
    expect(
      (await reopened.readCapture(await reopened.capture())).map(
        ({ message }) => message,
      ),
    ).toEqual(['queued']);
  } finally {
    await reopened.shutdown();
  }
});

test('bounds shutdown around a stalled log and detaches host activity during the drain', async () => {
  const { page, viewport } = installPage();
  const onSessionChanged = jest.fn();
  const setup = { ...options(), inactivityTimeoutMs: 1, onSessionChanged };
  const sdk = await initialize(setup);
  const { store, session } = sdk as unknown as {
    store: LogStore;
    session: TabSession;
  };
  const active = jest.spyOn(session, 'activity');
  let unblock!: () => void;
  const blocked = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const append = jest
    .spyOn(store, 'append')
    .mockImplementationOnce(async () => {
      entered();
      await blocked;
    });
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  const first = sdk.log('info', 'stalled write');
  const second = sdk.log('info', 'queued behind write');
  try {
    await started;
    onSessionChanged.mockClear();
    active.mockClear();
    let completed = false;
    const shutdown = sdk.shutdown().then(() => {
      completed = true;
    });
    await jest.advanceTimersByTimeAsync(10);
    page.dispatchEvent(new Event('keydown'));
    page.navigation.dispatchEvent(new Event('navigate'));
    viewport.dispatchEvent(new Event('visibilitychange'));
    expect(active).not.toHaveBeenCalled();
    expect(onSessionChanged).not.toHaveBeenCalled();
    expect(completed).toBe(false);
    await jest.advanceTimersByTimeAsync(1990);
    expect(completed).toBe(true);
    await shutdown;
    expect(sdk.getStatus().diagnosticCounts.shutdown_drain_timeout).toBe(1);
    unblock();
    await Promise.all([first, second]);
    expect(append).toHaveBeenCalledTimes(1);
  } finally {
    unblock();
    await Promise.all([first, second]);
    await sdk.shutdown();
    append.mockRestore();
    active.mockRestore();
    jest.useRealTimers();
  }
  const reopened = await initialize(setup);
  try {
    expect(reopened).not.toBe(sdk);
  } finally {
    await reopened.shutdown();
  }
});

test('allows a cold hosted regex worker to become ready and retries startup without quarantining its first pattern', async () => {
  installPage();
  jest.useFakeTimers();
  const respond = jest.fn();
  const terminate = jest.fn();
  const constructed = jest
    .spyOn(globalThis, 'Worker')
    .mockImplementationOnce(
      () =>
        ({
          postMessage: respond,
          terminate,
        }) as unknown as Worker,
    )
    .mockImplementation(() => {
      const worker = {
        onmessage: null as Worker['onmessage'],
        postMessage: respond.mockImplementation(() => {
          setTimeout(
            () =>
              worker.onmessage?.call(
                worker as unknown as Worker,
                { data: { result: true } } as MessageEvent,
              ),
            1,
          );
        }),
        terminate,
      };
      setTimeout(
        () =>
          worker.onmessage?.call(
            worker as unknown as Worker,
            { data: { ready: true } } as MessageEvent,
          ),
        180,
      );
      return worker as unknown as Worker;
    });
  const worker = new RegexWorker('https://app.example/regex-worker.js');
  const evaluate = () =>
    worker.evaluation()(regexTest('^checkout$', 'checkout'));
  try {
    const first = expect(evaluate()).rejects.toThrow('startup timed out');
    await jest.advanceTimersByTimeAsync(2000);
    await first;
    expect(terminate).toHaveBeenCalledTimes(1);
    await expect(evaluate()).rejects.toThrow('cooling down');
    expect(constructed).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(5000);
    const second = expect(evaluate()).resolves.toBe(true);
    await jest.advanceTimersByTimeAsync(179);
    expect(respond).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2);
    await second;
    const warm = expect(evaluate()).resolves.toBe(true);
    await jest.advanceTimersByTimeAsync(1);
    await warm;
    expect(constructed).toHaveBeenCalledTimes(2);
  } finally {
    worker.close();
    constructed.mockRestore();
    jest.useRealTimers();
  }
});

test.each(['IndexedDB', 'memory'])(
  'reclaims an unsent capture immediately on reconnection in %s',
  async (backend) => {
    const store =
      backend === 'IndexedDB'
        ? await IndexedDbLogStore.open(crypto.randomUUID(), 10_000, 60_000)
        : new MemoryLogStore(10, 60_000);
    const now = Date.now();
    await store.append(row('event', 300, now));
    await store.capture('session', now);
    let connected = true;
    const original = store.readBatch.bind(store);
    jest.spyOn(store, 'readBatch').mockImplementationOnce(async (batch) => {
      connected = false;
      return original(batch);
    });
    const send = jest.fn(() => true);
    const uploader = new CaptureUploader({
      store: () => store,
      owner: 'owner',
      bufferUuid: 'buffer',
      connected: () => connected,
      send,
    });
    try {
      await uploader.flush();
      expect(send).not.toHaveBeenCalled();
      connected = true;
      await uploader.flush();
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      uploader.stop();
      store.close();
    }
  },
);

test.each(['IndexedDB', 'memory'])(
  'retires an unencodable capture and promptly sends the next capture in %s',
  async (backend) => {
    const store =
      backend === 'IndexedDB'
        ? await IndexedDbLogStore.open(
            crypto.randomUUID(),
            4 * 1024 * 1024,
            60_000,
          )
        : new MemoryLogStore(10, 60_000, 1000, 1000, 10, 4 * 1024 * 1024);
    const now = Date.now();
    await store.append({
      ...row('large', 1_100_500, now),
      message: 'a'.repeat(1_100_000),
      bufferIds: ['large'],
    });
    const large = await store.capture('session', now, undefined, ['large']);
    await store.append({ ...row('small', 300, now + 1), bufferIds: ['small'] });
    const small = await store.capture('session', now + 1, undefined, ['small']);
    const onDiagnostic = jest.fn();
    let resolveSend!: (request: ApiRequest) => void;
    const sent = new Promise<ApiRequest>((resolve) => {
      resolveSend = resolve;
    });
    const uploader = new CaptureUploader({
      store: () => store,
      owner: 'owner',
      bufferUuid: 'buffer',
      onDiagnostic,
      send: (request) => {
        resolveSend(request);
        return true;
      },
    });
    try {
      await uploader.flush();
      expect(onDiagnostic.mock.calls).toEqual([
        ['capture_unencodable_dropped', large.id],
      ]);
      expect((await sent).requestType).toMatchObject({
        case: 'logUpload',
        value: { uploadUuid: small.id },
      });
      expect((await store.readBatch(large)).map(({ id }) => id)).toEqual([
        'large',
      ]);
      expect(await store.claim('other-tab', now + 2, 30_000)).toBeUndefined();
    } finally {
      uploader.stop();
      store.close();
    }
  },
);

test('queues a historical span capture using the processing clock', async () => {
  installPage();
  const now = Date.now();
  const oldEventTime = now - 2 * 86_400_000;
  const sdk = await initialize({ ...options(), retentionMs: 7 * 86_400_000 });
  try {
    sdk.configurePreviewWorkflows([
      twoStateWorkflow({ op: 'equals', value: '' }, [{ type: 'capture' }]),
    ]);
    expect(
      sdk.startSpan('historical render', { startTimeMs: oldEventTime }),
    ).toBeDefined();
    await sdk.log('info', 'after span start');
    const workflowCapture = await sdk.claimCapture();
    expect(workflowCapture?.intent?.type).toBe('workflow');
    expect(workflowCapture?.createdAtMs).toBeGreaterThanOrEqual(now);
    expect(await sdk.readCapture(workflowCapture!)).toMatchObject([
      { timestampMs: oldEventTime },
    ]);
  } finally {
    await sdk.shutdown();
  }
});

test('measures visible children before spending the replay budget on a wide sibling list', () => {
  let clock = 0;
  const timer = jest.spyOn(performance, 'now').mockImplementation(() => clock);
  const children = Array.from({ length: 1000 }, (_, index) => ({
    tagName: 'BUTTON',
    children: [],
    getAttribute: () => null,
    hasAttribute: () => false,
    getBoundingClientRect: () => ({
      left: index + 1,
      top: 1,
      right: index + 10,
      bottom: 10,
    }),
  }));
  const body = {
    ...children[0],
    tagName: 'BODY',
    children,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 320, bottom: 180 }),
  };
  const style = jest.fn(() => {
    clock += 2;
    return {
      display: 'block',
      opacity: '1',
      visibility: 'visible',
      zIndex: '0',
      backgroundColor: 'transparent',
    };
  });
  try {
    const frame = captureReplayFrame(
      {
        document: { body },
        getComputedStyle: style,
        innerWidth: 320,
        innerHeight: 180,
      } as unknown as Window,
      8,
    );
    expect(style).toHaveBeenCalledTimes(4);
    expect(frame?.[18]).toBe(0xf1);
    expect(frame?.[27]).toBe(0xf1);
  } finally {
    timer.mockRestore();
  }
});

test('backs off periodic replay when a recorder overruns its budget', async () => {
  installPage();
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  let clock = 0;
  const timer = jest.spyOn(performance, 'now').mockImplementation(() => clock);
  const captureFrame = jest.fn(() => {
    clock += 20;
    return undefined;
  });
  const sdk = await initialize({
    ...options(),
    sessionReplay: { intervalMs: 1000 },
  });
  try {
    sdk.registerReplayRecorder(() => ({ captureFrame, stop: jest.fn() }));
    jest.advanceTimersByTime(0);
    expect(captureFrame).toHaveBeenCalledWith(8);
    clock += 1000;
    jest.advanceTimersByTime(1000);
    expect(captureFrame).toHaveBeenCalledTimes(1);
    clock += 9001;
    jest.advanceTimersByTime(1000);
    expect(captureFrame).toHaveBeenCalledTimes(2);
    expect(await sdk.readCapture(await sdk.capture())).toHaveLength(0);
  } finally {
    await sdk.shutdown();
    timer.mockRestore();
    jest.useRealTimers();
  }
});

test('only schedules idle work for a registered frame recorder and cancels it on detach', async () => {
  const { page } = installPage();
  const request = jest.fn((_callback: IdleRequestCallback) => 42);
  const cancel = jest.fn();
  Object.assign(page, {
    requestIdleCallback: request,
    cancelIdleCallback: cancel,
  });
  const sdk = await initialize({ ...options(), sessionReplay: true });
  try {
    expect(request).not.toHaveBeenCalled();
    const stopStream = sdk.registerReplayRecorder(() => ({ stop: jest.fn() }));
    expect(request).not.toHaveBeenCalled();
    stopStream();
    const captureFrame = jest.fn(() => undefined);
    const start = () => ({ captureFrame, stop: jest.fn() });
    const detach = sdk.registerReplayRecorder(start);
    expect(request).toHaveBeenCalledTimes(1);
    detach();
    expect(cancel).toHaveBeenCalledWith(42);
    const deadline = { didTimeout: false, timeRemaining: () => 3 };
    sdk.registerReplayRecorder(start);
    request.mock.calls[0][0](deadline);
    expect(captureFrame).not.toHaveBeenCalled();
    request.mock.calls[1][0](deadline);
    expect(captureFrame).toHaveBeenCalledWith(3);
  } finally {
    await sdk.shutdown();
  }
});

test.each(['IndexedDB', 'memory'])(
  'an unsent release cannot cancel a newer claim in %s',
  async (backend) => {
    const store =
      backend === 'IndexedDB'
        ? await IndexedDbLogStore.open(crypto.randomUUID(), 10_000, 60_000)
        : new MemoryLogStore(10, 60_000);
    try {
      await store.append(row('event'));
      const queued = await store.capture('session', 10_000);
      const first = await store.claim('first', 10_001, 30);
      const second = await store.claim('second', 10_032, 30);
      expect(first?.id).toBe(queued.id);
      expect(second?.claimedBy).toBe('second');
      await store.releaseUnsent('captures', [first!]);
      expect(await store.discardClaimedCapture(first!)).toBe(false);
      expect(await store.claim('third', 10_033, 30)).toBeUndefined();
      await store.releaseUnsent('captures', [second!]);
      expect((await store.claim('third', 10_033, 30))?.id).toBe(queued.id);
    } finally {
      store.close();
    }
  },
);

test('a future event timestamp does not expire an existing pending capture', async () => {
  installPage();
  const sdk = await initialize(options());
  try {
    await sdk.log('info', 'pending history');
    const pending = await sdk.capture();
    // Advance the event timestamp past manifest expiry and the maintenance cadence.
    expect(
      sdk.startSpan('future event', {
        startTimeMs: Date.now() + 2 * 86_400_000,
      }),
    ).toBeDefined();
    await sdk.log('info', 'after span start');
    expect((await sdk.claimCapture())?.id).toBe(pending.id);
    expect(await sdk.readCapture(pending)).toMatchObject([
      { message: 'pending history' },
    ]);
  } finally {
    await sdk.shutdown();
  }
});
