// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { initialize, IndexedDbLogStore, MemoryLogStore } from '../src/index.js';
import { CaptureUploader } from '../src/upload.js';
import type { BrowserLog, Fields, LogStore } from '../src/types.js';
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
    expect(scans.mock.instances.some((index) => index.name === 'time')).toBe(
      false,
    );
    const pruningPasses = cursors.mock.instances.filter(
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
    expect(sdk.getStatus().diagnosticCounts.regex_event_dropped).toBe(1);
    sdk.configurePreviewWorkflows([
      twoStateWorkflow({ op: 'regex', value: '^fast$' }),
    ]);
    await sdk.log('info', 'fast');
    expect(
      (await sdk.readCapture(await sdk.capture())).map((log) => log.message),
    ).toEqual(['fast']);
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
    expect(style).not.toHaveBeenCalled();
    jest.advanceTimersByTime(0);
    expect(style).toHaveBeenCalledTimes(3);
    expect(bounds).toHaveBeenCalledTimes(1);
    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs[0]?.message).toBe('Screen captured');
  } finally {
    await sdk.shutdown();
    timer.mockRestore();
    jest.useRealTimers();
  }
});
