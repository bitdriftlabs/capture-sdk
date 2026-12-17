// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { fromBinary } from '@bufbuild/protobuf';
import { initialize } from '../src/index.js';
import { LogSchema } from '../src/generated/bitdrift_public/protobuf/logging/v1/payload_pb.js';
import { encodeCaptureUpload } from '../src/wire.js';
import { StateScope } from '../src/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';

function browserGlobals(): {
  emitWindow: (name: string) => void;
  emitNavigation: () => void;
  windowListenerCount: (name: string) => number;
  setHistoryKey: (key: string) => void;
} {
  const values = new Map<string, string>();
  let historyKey = 'entry';
  const listeners = new Map<string, Set<() => void>>();
  const navigationListeners = new Set<() => void>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: (name: string, listener: () => void) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name)!.add(listener);
      },
      removeEventListener: (name: string, listener: () => void) => {
        listeners.get(name)?.delete(listener);
      },
      location: { origin: 'https://example.test' },
      opener: null,
      navigation: {
        currentEntry: { key: historyKey },
        entries: () => [{ key: historyKey }],
        addEventListener: (_name: string, listener: () => void) => {
          navigationListeners.add(listener);
        },
        removeEventListener: (_name: string, listener: () => void) => {
          navigationListeners.delete(listener);
        },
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
  return {
    emitWindow: (name) => {
      for (const listener of listeners.get(name) ?? []) listener();
    },
    emitNavigation: () => {
      for (const listener of navigationListeners) listener();
    },
    setHistoryKey: (key) => {
      historyKey = key;
    },
    windowListenerCount: (name) => listeners.get(name)?.size ?? 0,
  };
}

describe('SESS-01/SESS-02 session API', () => {
  it('uses caller IDs, reports every explicit reset, and derives native-style timeline URLs', async () => {
    browserGlobals();
    const changes: Array<[string, string | undefined]> = [];
    const sdk = await initialize({
      appId: `session-api-${crypto.randomUUID()}`,
      endpoint: 'https://api.example.test:8443',
      webSocketUrl: null,
      apiKey: 'test-key',
      onSessionChanged: (current, previous) =>
        changes.push([current, previous]),
    });
    const original = sdk.sessionId;
    expect(sdk.sessionUrl).toBe(
      `https://timeline.example.test/s/${original}?utm_source=sdk`,
    );
    expect(sdk.startNewSession('customer/session')).toBe('customer/session');
    expect(sdk.sessionUrl).toBe(
      'https://timeline.example.test/s/customer%2Fsession?utm_source=sdk',
    );
    expect(sdk.startNewSession('customer/session')).toBe('customer/session');
    expect(changes.slice(-2)).toEqual([
      ['customer/session', original],
      ['customer/session', 'customer/session'],
    ]);
    const generated = sdk.startNewSession('');
    expect(generated).not.toBe('');
    expect(generated).not.toBe('customer/session');
    await sdk.log('info', 'after-reset');
    const batch = await sdk.capture();
    expect((await sdk.readCapture(batch)).at(-1)?.sessionId).toBe(generated);
    await sdk.shutdown();
  });

  it('uses an explicit timeline base for custom API endpoints', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `session-api-${crypto.randomUUID()}`,
      endpoint: 'https://custom-api.example.test',
      webSocketUrl: null,
      timelineUrl: 'https://viewer.example.test/ignored/path',
      apiKey: 'test-key',
    });
    expect(sdk.sessionUrl).toBe(
      `https://viewer.example.test/s/${sdk.sessionId}?utm_source=sdk`,
    );
    await sdk.shutdown();
  });
});

describe('SESS-04 native-style session configuration', () => {
  it('seeds the first log, supports no timeout, and preserves a proven reload', async () => {
    const browser = browserGlobals();
    const onSessionChanged = jest.fn();
    const options = {
      appId: `session-config-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      inactivityTimeoutMs: 1,
      onSessionChanged: jest.fn(),
      sessionConfiguration: {
        initialSessionId: 'checkout-tab',
        inactivityTimeoutMs: null,
        onSessionChanged,
      },
    };
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const first = await initialize(options);
      await first.log('info', 'first log');
      now.mockReturnValue(2_000_000);
      expect(first.sessionId).toBe('checkout-tab');
      const batch = await first.capture();
      expect(await first.readCapture(batch)).toEqual([
        expect.objectContaining({
          message: 'first log',
          sessionId: 'checkout-tab',
        }),
      ]);
      browser.emitWindow('pagehide');
      await first.shutdown();

      const restored = await initialize({
        ...options,
        sessionConfiguration: {
          ...options.sessionConfiguration,
          initialSessionId: 'unused-reload-seed',
        },
      });
      expect(restored.tabId).toBe(first.tabId);
      expect(restored.sessionId).toBe('checkout-tab');
      expect(onSessionChanged.mock.calls).toEqual([
        ['checkout-tab', undefined],
      ]);
      expect(options.onSessionChanged).not.toHaveBeenCalled();
      expect(restored.startNewSession('next-checkout')).toBe('next-checkout');
      expect(onSessionChanged).toHaveBeenLastCalledWith(
        'next-checkout',
        'checkout-tab',
      );
      await restored.shutdown();
    } finally {
      now.mockRestore();
    }
  });

  it('uses its configured timeout and reports when saved history belongs to a different tab', async () => {
    const browser = browserGlobals();
    const options = {
      appId: `session-config-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      onDiagnostic: jest.fn(),
      sessionConfiguration: { inactivityTimeoutMs: 500 },
    };
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const first = await initialize(options);
      const original = first.sessionId;
      now.mockReturnValue(1_500);
      const rotated = first.sessionId;
      expect(rotated).not.toBe(original);
      browser.emitWindow('pagehide');
      await first.shutdown();

      browser.setHistoryKey('different-tab-entry');
      const otherTab = await initialize(options);
      expect(otherTab.tabId).not.toBe(first.tabId);
      expect(otherTab.sessionId).not.toBe(rotated);
      expect(options.onDiagnostic).toHaveBeenCalledWith(
        'session_restore_skipped',
        'history_mismatch',
      );
      await otherTab.shutdown();
    } finally {
      now.mockRestore();
    }
  });
});

describe('INIT-03 startup limits', () => {
  it('rejects invalid numeric limits before reserving the document SDK slot', async () => {
    browserGlobals();
    const options = {
      appId: `option-limits-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    };
    for (const [name, value] of [
      ['inactivityTimeoutMs', 0],
      ['maxStoredBytes', -1],
      ['maxLogBytes', 0],
      ['maxFieldsPerLog', 1.5],
      ['maxStagedLogs', 0],
      ['maxStagedBytes', Number.POSITIVE_INFINITY],
      ['maxStagedStateChanges', 0],
      ['maxStagedStateBytes', Number.NaN],
      ['retentionMs', 0],
      ['maxMemoryLogs', -1],
      ['maxPendingMetrics', -1],
      ['maxPendingGeneratedLogs', Number.NaN],
      ['maxPendingSankeys', Number.POSITIVE_INFINITY],
    ] as const)
      await expect(initialize({ ...options, [name]: value })).rejects.toThrow(
        `invalid browser ${name}`,
      );
    const sdk = await initialize({
      ...options,
      maxPendingMetrics: 0,
      maxPendingGeneratedLogs: 0,
      maxPendingSankeys: 0,
    });
    await sdk.log('info', 'valid-after-rejections');
    await sdk.shutdown();
  });
});

test('BUF-05 retries an aborted capture transaction and commits a single durable manifest', async () => {
  browserGlobals();
  const sdk = await initialize({
    appId: `capture-abort-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
  });
  const originalPut = IDBObjectStore.prototype.put;
  let attempts = 0;
  const put = jest
    .spyOn(IDBObjectStore.prototype, 'put')
    .mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = originalPut.call(this, value, key);
      if (this.name === 'captures' && ++attempts === 1)
        this.transaction.abort();
      return request;
    });
  try {
    await sdk.log('info', 'retained');
    const capture = await sdk.capture();
    expect(attempts).toBe(2);
    expect(await sdk.readCapture(capture)).toEqual([
      expect.objectContaining({
        message: 'retained',
        sessionId: sdk.sessionId,
      }),
    ]);
    expect(sdk.getStatus().persistence).toBe('indexeddb');
    expect(await sdk.claimCapture()).toMatchObject({ id: capture.id });
    expect(await sdk.claimCapture()).toBeUndefined();
  } finally {
    put.mockRestore();
    await sdk.shutdown();
  }
});

describe('ID-03/ID-04 state before workflow configuration', () => {
  it('restores state on proven reload but isolates a new tab with copied session storage', async () => {
    const browser = browserGlobals();
    const options = {
      appId: `preconfig-state-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    };
    const first = await initialize(options);
    await first.setFeatureFlagExposure('checkout', 'enabled');
    await first.setApplicationState('cart_count', 3);
    const originalTabId = first.tabId;
    browser.emitWindow('pagehide');
    await first.shutdown();

    const restored = await initialize(options);
    expect(restored.tabId).toBe(originalTabId);
    expect(
      restored.workflows.getState(StateScope.FEATURE_FLAG, 'checkout'),
    ).toBe('enabled');
    expect(
      restored.workflows.getState(StateScope.GLOBAL_STATE, 'cart_count'),
    ).toBe('3');
    restored.configurePreviewWorkflows([
      {
        id: 'restored-state-match',
        execution: 'exclusive',
        states: [
          {
            id: 'start',
            transitions: [
              {
                to: 'done',
                matcher: {
                  type: 'state',
                  scope: StateScope.FEATURE_FLAG,
                  key: 'checkout',
                  predicate: { op: 'equals', value: 'enabled' },
                },
                actions: [{ type: 'metric', name: 'restored', value: 1 }],
              },
            ],
          },
          { id: 'done', transitions: [] },
        ],
      },
    ]);
    await restored.log('info', 'state after reload');
    expect(await restored.claimMetric()).toMatchObject({
      name: 'restored',
      value: 1,
    });
    await restored.clearFeatureFlagExposure('checkout');
    browser.emitWindow('pagehide');
    await restored.shutdown();

    const cleared = await initialize(options);
    expect(cleared.tabId).toBe(originalTabId);
    expect(
      cleared.workflows.getState(StateScope.FEATURE_FLAG, 'checkout'),
    ).toBeUndefined();
    expect(
      cleared.workflows.getState(StateScope.GLOBAL_STATE, 'cart_count'),
    ).toBe('3');
    browser.emitWindow('pagehide');
    await cleared.shutdown();

    browser.setHistoryKey('new-tab-history');
    const copiedStorageTab = await initialize(options);
    expect(copiedStorageTab.tabId).not.toBe(originalTabId);
    expect(
      copiedStorageTab.workflows.getState(
        StateScope.GLOBAL_STATE,
        'cart_count',
      ),
    ).toBeUndefined();
    await copiedStorageTab.shutdown();
  });
});

describe('LOG-03 persistent fields', () => {
  it('snapshots values, lets event fields override them, and removes them from later wire logs', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `persistent-fields-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    sdk.addField('scope', 'first');
    await sdk.log('info', 'before-override');
    sdk.addField('scope', 'second');
    await sdk.log('info', 'event-override', { scope: 'event' });
    sdk.removeField('scope');
    await sdk.log('info', 'after-removal');

    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    expect(logs.map((row) => [row.message, row.fields.scope])).toEqual([
      ['before-override', 'first'],
      ['event-override', 'event'],
      ['after-removal', undefined],
    ]);
    const upload = encodeCaptureUpload(batch, logs, 'test-buffer');
    if (upload.requestType.case !== 'logUpload')
      throw new Error('missing log upload');
    const encodedValues = upload.requestType.value.protoLogs.map(
      (bytes) =>
        fromBinary(LogSchema, bytes).fields.find(
          (field) => field.key === 'scope',
        )?.value?.dataType,
    );
    expect(encodedValues).toEqual([
      { case: 'stringData', value: 'first' },
      { case: 'stringData', value: 'event' },
      undefined,
    ]);
    await sdk.shutdown();
  });
});

describe('INIT-01/BUF-01/ID-01 browser namespace', () => {
  it('keeps the installation ID across visits with equivalent endpoint URLs', async () => {
    browserGlobals();
    const options = {
      appId: `installation-${crypto.randomUUID()}`,
      apiKey: 'test-key',
    };
    const first = await initialize({
      ...options,
      endpoint: 'https://api.example.test',
      webSocketUrl: null,
    });
    await first.shutdown();

    const second = await initialize({
      ...options,
      endpoint: 'https://API.example.test:443/',
      webSocketUrl: null,
    });
    try {
      expect(second.sessionId).not.toBe(first.sessionId);
      expect(second.installationId).toBe(first.installationId);
    } finally {
      await second.shutdown();
    }
  });

  it('imports the device ID stored by an older bundle with a trailing-slash endpoint', async () => {
    browserGlobals();
    const legacyId = crypto.randomUUID();
    // This is the key the previous SDK used for this app and endpoint ending in a slash.
    localStorage.setItem(
      'bitdrift-installation-legacy-install-staging-b9a0dd9e',
      legacyId,
    );
    const sdk = await initialize({
      appId: 'legacy-install-staging',
      endpoint: 'https://api.example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
    });
    try {
      expect(sdk.installationId).toBe(legacyId);
    } finally {
      await sdk.shutdown();
    }
  });

  it.each(['localStorage', 'indexedDB'])(
    'preserves the installation ID when %s is unavailable',
    async (storageName) => {
      browserGlobals();
      const original = Object.getOwnPropertyDescriptor(
        globalThis,
        storageName,
      )!;
      Object.defineProperty(globalThis, storageName, {
        configurable: true,
        get() {
          throw new Error('storage denied');
        },
      });
      const options = {
        appId: `installation-${crypto.randomUUID()}`,
        endpoint: 'https://api.example.test',
        webSocketUrl: null,
        apiKey: 'test-key',
      };
      try {
        const first = await initialize(options);
        await first.shutdown();
        const second = await initialize(options);
        try {
          expect(second.installationId).toBe(first.installationId);
        } finally {
          await second.shutdown();
        }
      } finally {
        Object.defineProperty(globalThis, storageName, original);
      }
    },
  );

  it('allows only one live SDK connection across app and endpoint namespaces', async () => {
    browserGlobals();
    const first = await initialize({
      appId: `single-connection-${crypto.randomUUID()}`,
      endpoint: 'https://api.example.test',
      webSocketUrl: null,
      apiKey: 'first-key',
    });
    const other = {
      appId: `other-app-${crypto.randomUUID()}`,
      endpoint: 'https://other-api.example.test',
      webSocketUrl: null,
      apiKey: 'second-key',
    };
    await expect(initialize(other)).rejects.toThrow(
      'only one browser Capture SDK instance may run per tab',
    );
    await first.shutdown();
    const second = await initialize(other);
    expect(second).not.toBe(first);
    await second.shutdown();
  });

  it('reuses a live instance and retains logs when the SDK key rotates', async () => {
    browserGlobals();
    const appId = `namespace-${crypto.randomUUID()}`;
    const base = {
      appId,
      endpoint: 'https://api.example.test',
      webSocketUrl: null,
    };
    const first = await initialize({ ...base, apiKey: 'key-before-rotation' });
    expect(await initialize({ ...base, apiKey: 'key-before-rotation' })).toBe(
      first,
    );
    expect(await initialize({ ...base, apiKey: 'key-after-rotation' })).toBe(
      first,
    );
    await first.log('info', 'before-key-rotation');
    await first.shutdown();

    const second = await initialize({ ...base, apiKey: 'key-after-rotation' });
    expect(second).not.toBe(first);
    expect(second.sessionId).not.toBe(first.sessionId);
    const logs = await second.readCapture(await second.capture());
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'before-key-rotation',
          sessionId: first.sessionId,
        }),
      ]),
    );
    await second.shutdown();

    const otherEndpoint = await initialize({
      appId,
      endpoint: 'https://other-api.example.test',
      webSocketUrl: null,
      apiKey: 'key-after-rotation',
    });
    expect(otherEndpoint.installationId).not.toBe(first.installationId);
    expect(
      await otherEndpoint.readCapture(await otherEndpoint.capture()),
    ).toEqual([]);
    await otherEndpoint.shutdown();
  });
});

describe('SESS-03/SESS-05 inactivity rotation', () => {
  it('does not count background logging as activity and rotates once at the boundary', async () => {
    browserGlobals();
    let now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const changes: Array<[string, string | undefined]> = [];
      const sdk = await initialize({
        appId: `inactivity-${crypto.randomUUID()}`,
        endpoint: 'https://example.test',
        webSocketUrl: null,
        apiKey: 'test-key',
        inactivityTimeoutMs: 1_000,
        onSessionChanged: (current, previous) =>
          changes.push([current, previous]),
      });
      const first = sdk.sessionId;
      await sdk.log('info', 'initial');
      now += 999;
      await sdk.log('info', 'background-before-expiry');
      expect(sdk.sessionId).toBe(first);

      now += 1;
      await sdk.log('info', 'background-after-expiry');
      const second = sdk.sessionId;
      expect(second).not.toBe(first);
      await sdk.log('info', 'same-boundary');
      expect(sdk.sessionId).toBe(second);

      now += 500;
      sdk.session.activity(now);
      now += 999;
      await sdk.log('info', 'background-after-activity');
      expect(sdk.sessionId).toBe(second);
      now += 1;
      await sdk.log('info', 'background-after-second-expiry');
      const third = sdk.sessionId;
      expect(third).not.toBe(second);

      const logs = await sdk.readCapture(await sdk.capture());
      expect(logs.map((log) => [log.message, log.sessionId])).toEqual([
        ['initial', first],
        ['background-before-expiry', first],
        ['background-after-expiry', second],
        ['same-boundary', second],
        ['background-after-activity', second],
        ['background-after-second-expiry', third],
      ]);
      expect(changes).toEqual([
        [first, undefined],
        [second, first],
        [third, second],
      ]);
      await sdk.shutdown();
    } finally {
      clock.mockRestore();
    }
  });

  it('SESS-05 keeps session rotation usable when the host callback throws', async () => {
    browserGlobals();
    const diagnostics: string[] = [];
    const sdk = await initialize({
      appId: `session-callback-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      onSessionChanged: () => {
        throw new Error('host callback failed');
      },
      onDiagnostic: (code) => diagnostics.push(code),
    });
    const next = sdk.startNewSession();
    await sdk.log('info', 'after-callback-failure');
    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs.at(-1)?.sessionId).toBe(next);
    expect(
      diagnostics.filter((code) => code === 'session_callback_failed'),
    ).toHaveLength(2);
    await sdk.shutdown();
  });

  it('SESS-03 credits foreground return and proven navigation as activity', async () => {
    const { emitWindow } = browserGlobals();
    let now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const options = {
        appId: `lifecycle-activity-${crypto.randomUUID()}`,
        endpoint: 'https://example.test',
        webSocketUrl: null,
        apiKey: 'test-key',
        inactivityTimeoutMs: 1_000,
      };
      const firstSdk = await initialize(options);
      const first = firstSdk.sessionId;

      now += 900;
      emitWindow('pageshow');
      now += 999;
      await firstSdk.log('info', 'before-foreground-expiry');
      expect(firstSdk.sessionId).toBe(first);
      now += 1;
      await firstSdk.log('info', 'after-foreground-expiry');
      const second = firstSdk.sessionId;
      expect(second).not.toBe(first);

      now += 500;
      emitWindow('pagehide');
      await firstSdk.shutdown();
      now += 100;
      const secondSdk = await initialize(options);
      expect(secondSdk.sessionId).toBe(second);
      now += 999;
      await secondSdk.log('info', 'before-navigation-expiry');
      expect(secondSdk.sessionId).toBe(second);
      now += 1;
      await secondSdk.log('info', 'after-navigation-expiry');
      expect(secondSdk.sessionId).not.toBe(second);
      await secondSdk.shutdown();
    } finally {
      clock.mockRestore();
    }
  });

  it('SESS-03 credits same-document navigation and removes listeners on shutdown', async () => {
    const { emitWindow, emitNavigation, windowListenerCount } =
      browserGlobals();
    let now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const sdk = await initialize({
        appId: `route-activity-${crypto.randomUUID()}`,
        endpoint: 'https://example.test',
        webSocketUrl: null,
        apiKey: 'test-key',
        inactivityTimeoutMs: 1_000,
      });
      const first = sdk.sessionId;
      for (const [index, dispatch] of [
        () => emitNavigation(),
        () => emitWindow('popstate'),
        () => emitWindow('hashchange'),
      ].entries()) {
        now += 899;
        dispatch();
        expect({ index, sessionId: sdk.sessionId }).toEqual({
          index,
          sessionId: first,
        });
        now += 100;
        await sdk.log('info', 'after-navigation');
        expect(sdk.sessionId).toBe(first);
      }
      now += 1_000;
      await sdk.log('info', 'after-inactivity');
      expect(sdk.sessionId).not.toBe(first);
      await sdk.shutdown();
      expect(windowListenerCount('popstate')).toBe(0);
      expect(windowListenerCount('hashchange')).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });
});
