// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { initialize } from '../src/index.js';
import type { BrowserLog, LogStore } from '../src/types.js';
import { StateScope } from '../src/generated/bitdrift_public/protobuf/state/v1/scope_pb.js';

function browserGlobals(): void {
  const values = new Map<string, string>();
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

function stallAppends(store: LogStore): {
  entered: Promise<void>;
  release: () => void;
} {
  let entered!: () => void;
  let release!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const append = store.append.bind(store);
  store.append = async (log: BrowserLog) => {
    entered();
    await gate;
    await append(log);
  };
  return { entered: enteredPromise, release };
}

function stallTabState(store: LogStore): {
  entered: Promise<void>;
  release: () => void;
} {
  let entered!: () => void;
  let release!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const save = store.saveTabState.bind(store);
  store.saveTabState = async (tabId, state) => {
    entered();
    await gate;
    await save(tabId, state);
  };
  return { entered: enteredPromise, release };
}

describe('LOG-08 bounded application-log staging', () => {
  it('drops excess calls while a write is stalled, preserving accepted order', async () => {
    browserGlobals();
    const diagnostics: Array<[string, string | undefined]> = [];
    const sdk = await initialize({
      appId: `staging-count-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      maxStagedLogs: 2,
      onDiagnostic: (code, detail) => diagnostics.push([code, detail]),
    });
    const stalled = stallAppends((sdk as unknown as { store: LogStore }).store);
    const first = sdk.log('info', 'first');
    await stalled.entered;
    const second = sdk.log('info', 'second');
    await expect(sdk.log('info', 'dropped')).resolves.toBeUndefined();
    expect(diagnostics).toContainEqual(['log_staging_limit', 'count']);
    stalled.release();
    await Promise.all([first, second]);
    const capture = await sdk.capture();
    expect((await sdk.readCapture(capture)).map((log) => log.message)).toEqual([
      'first',
      'second',
    ]);
    expect(sdk.getStatus().diagnosticCounts.log_staging_limit).toBe(1);
    await sdk.shutdown();
  });

  it('bounds staged payload bytes and accepts another call after draining', async () => {
    browserGlobals();
    const diagnostics: Array<[string, string | undefined]> = [];
    const sdk = await initialize({
      appId: `staging-bytes-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      maxStagedBytes: 190,
      onDiagnostic: (code, detail) => diagnostics.push([code, detail]),
    });
    const stalled = stallAppends((sdk as unknown as { store: LogStore }).store);
    const first = sdk.log('info', 'a'.repeat(80));
    await stalled.entered;
    await expect(sdk.log('info', 'b'.repeat(80))).resolves.toBeUndefined();
    expect(diagnostics).toContainEqual(['log_staging_limit', 'bytes']);
    stalled.release();
    await first;
    await sdk.log('info', 'c'.repeat(80));
    const capture = await sdk.capture();
    expect((await sdk.readCapture(capture)).map((log) => log.message)).toEqual([
      'a'.repeat(80),
      'c'.repeat(80),
    ]);
    await sdk.shutdown();
  });
});

describe('ID-03 bounded state-change staging', () => {
  it('drops excess changes while persistence is stalled without reordering accepted changes', async () => {
    browserGlobals();
    const diagnostics: Array<[string, string | undefined]> = [];
    const sdk = await initialize({
      appId: `state-staging-count-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      maxStagedStateChanges: 2,
      onDiagnostic: (code, detail) => diagnostics.push([code, detail]),
    });
    const stalled = stallTabState(
      (sdk as unknown as { store: LogStore }).store,
    );
    const first = sdk.setFeatureFlagExposure('mode', 'initial');
    await stalled.entered;
    const second = sdk.setFeatureFlagExposure('mode', 'final');
    await expect(
      sdk.setFeatureFlagExposure('dropped', true),
    ).resolves.toBeUndefined();
    expect(diagnostics).toContainEqual(['state_staging_limit', 'count']);
    stalled.release();
    await Promise.all([first, second]);
    expect(sdk.workflows.getState(StateScope.FEATURE_FLAG, 'mode')).toBe(
      'final',
    );
    expect(
      sdk.workflows.getState(StateScope.FEATURE_FLAG, 'dropped'),
    ).toBeUndefined();
    expect(sdk.getStatus().diagnosticCounts.state_staging_limit).toBe(1);
    await sdk.shutdown();
  });

  it('bounds state payload bytes and accepts a later update after draining', async () => {
    browserGlobals();
    const diagnostics: Array<[string, string | undefined]> = [];
    const sdk = await initialize({
      appId: `state-staging-bytes-${crypto.randomUUID()}`,
      endpoint: 'https://example.test',
      webSocketUrl: null,
      apiKey: 'test-key',
      maxStagedStateBytes: 100,
      onDiagnostic: (code, detail) => diagnostics.push([code, detail]),
    });
    const stalled = stallTabState(
      (sdk as unknown as { store: LogStore }).store,
    );
    const first = sdk.setFeatureFlagExposure('mode', 'a'.repeat(40));
    await stalled.entered;
    await expect(
      sdk.setFeatureFlagExposure('mode', 'b'.repeat(40)),
    ).resolves.toBeUndefined();
    expect(diagnostics).toContainEqual(['state_staging_limit', 'bytes']);
    stalled.release();
    await first;
    await sdk.setFeatureFlagExposure('mode', 'c'.repeat(40));
    expect(sdk.workflows.getState(StateScope.FEATURE_FLAG, 'mode')).toBe(
      'c'.repeat(40),
    );
    await sdk.shutdown();
  });
});
