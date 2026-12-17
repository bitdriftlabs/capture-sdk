// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { initialize } from '../src/index.js';

function browserGlobals(): void {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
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

describe('DEV-02 diagnostic callback isolation', () => {
  it('reports a blocked database upgrade and keeps logging in bounded memory', async () => {
    browserGlobals();
    const appId = `blocked-upgrade-${crypto.randomUUID()}`;
    const endpoint = 'https://example.test';
    const key = `${appId}|${endpoint}`;
    let hash = 2166136261;
    for (let index = 0; index < key.length; index += 1)
      hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
    const name = `bitdrift-browser-${appId.slice(0, 40)}-${(hash >>> 0).toString(16)}`;
    const oldDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 5);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const sdk = await initialize({
        appId,
        endpoint,
        webSocketUrl: null,
        apiKey: 'test-key',
      });
      expect(sdk.getStatus().persistence).toBe('memory');
      expect(sdk.getStatus().diagnosticCounts.indexeddb_unavailable).toBe(1);
      await sdk.log('info', 'after-blocked-upgrade');
      expect(
        (await sdk.readCapture(await sdk.capture())).map((row) => row.message),
      ).toContain('after-blocked-upgrade');
      await sdk.shutdown();
    } finally {
      oldDb.close();
    }
  });

  it('continues with bounded memory when the storage diagnostic callback throws', async () => {
    browserGlobals();
    const original = globalThis.indexedDB;
    const diagnostics: string[] = [];
    Object.defineProperty(globalThis, 'indexedDB', {
      value: {
        open: () => {
          throw new Error('IndexedDB unavailable');
        },
      },
      configurable: true,
    });
    try {
      const sdk = await initialize({
        appId: `diagnostic-fallback-${crypto.randomUUID()}`,
        endpoint: 'https://example.test',
        webSocketUrl: null,
        apiKey: 'test-key',
        onDiagnostic: (code) => {
          diagnostics.push(code);
          throw new Error('host callback failed');
        },
      });
      expect(sdk.getStatus().persistence).toBe('memory');
      expect(sdk.getStatus().diagnosticCounts.indexeddb_unavailable).toBe(1);
      expect(diagnostics).toContain('indexeddb_unavailable');
      await sdk.log('info', 'still-usable');
      expect(await sdk.readCapture(await sdk.capture())).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: 'still-usable' }),
        ]),
      );
      await sdk.shutdown();
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', {
        value: original,
        configurable: true,
      });
    }
  });

  it('keeps later logs usable after a throwing log-limit diagnostic', async () => {
    browserGlobals();
    const diagnostics: string[] = [];
    const sdk = await initialize({
      appId: `diagnostic-log-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      maxFieldsPerLog: 1,
      onDiagnostic: (code) => {
        diagnostics.push(code);
        throw new Error('host callback failed');
      },
    });
    await sdk.log('info', 'rejected', { first: 1, second: 2 });
    await sdk.log('info', 'accepted', { first: 1 });
    expect(diagnostics).toContain('log_field_limit');
    expect(sdk.getStatus().diagnosticCounts.log_field_limit).toBe(1);
    const logs = await sdk.readCapture(await sdk.capture());
    expect(logs.map((log) => log.message)).toEqual(['accepted']);
    await sdk.shutdown();
  });

  it('counts loss diagnostics without an application callback', async () => {
    browserGlobals();
    const sdk = await initialize({
      appId: `diagnostic-status-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      maxFieldsPerLog: 1,
    });
    await sdk.log('info', 'too-many-fields', { first: 1, second: 2 });
    const status = sdk.getStatus();
    expect(status.diagnosticCounts.log_field_limit).toBe(1);
    status.diagnosticCounts.log_field_limit = 99;
    expect(sdk.getStatus().diagnosticCounts.log_field_limit).toBe(1);
    await sdk.shutdown();
  });
});
