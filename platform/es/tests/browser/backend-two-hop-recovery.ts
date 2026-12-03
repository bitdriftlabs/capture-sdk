// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import {
  decodeWorkflows,
  initialize,
} from '../../packages/browser/src/index.js';

type StoredLog = {
  id: string;
  message: string;
  order: number;
  sessionId: string;
  tabId: string;
  fields: Record<string, unknown>;
};

type RecoveryStart = {
  workflowId: string;
  sessionId: string;
  tabId: string;
  marker: string;
  pendingGeneratedId: string;
};

async function until(
  predicate: () => boolean | Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('two-hop recovery probe timed out');
}

async function rows<T>(database: IDBDatabase, store: string): Promise<T[]> {
  return await new Promise((resolve, reject) => {
    const request = database.transaction(store).objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function hasActions(
  sdk: Awaited<ReturnType<typeof initialize>>,
  countMetricId: string,
  captureActionId: string,
): Promise<boolean> {
  const bytes = await (
    sdk as unknown as {
      store: { loadWorkflowConfiguration(): Promise<Uint8Array | undefined> };
    }
  ).store.loadWorkflowConfiguration();
  if (!bytes) return false;
  const actions = decodeWorkflows(bytes).workflows.flatMap((workflow) =>
    workflow.states.flatMap((state) =>
      state.transitions.flatMap((transition) => transition.actions),
    ),
  );
  return (
    ['web-two-hop-span-one', 'web-two-hop-span-two'].every((message) =>
      actions.some(
        (action) =>
          action.actionType.case === 'actionGenerateLog' &&
          action.actionType.value.message === message,
      ),
    ) &&
    actions.some(
      (action) =>
        action.actionType.case === 'actionEmitMetric' &&
        action.actionType.value.id === countMetricId,
    ) &&
    actions.some(
      (action) =>
        action.actionType.case === 'actionFlushBuffers' &&
        action.actionType.value.id === captureActionId,
    )
  );
}

async function start(
  apiKey: string,
  webSocketUrl: string,
  workflowId: string,
  countMetricId: string,
  captureActionId: string,
  marker: string,
): Promise<RecoveryStart> {
  const sdk = await initialize({
    appId: 'browser-demo',
    appVersion: '1.0.0',
    endpoint: 'http://127.0.0.1:8001',
    webSocketUrl,
    apiKey,
  });
  await until(
    async () =>
      sdk.getStatus().connection === 'connected' &&
      (await hasActions(sdk, countMetricId, captureActionId)),
  );
  const store = (
    sdk as unknown as {
      store: {
        commitWorkflowEvent: (...args: unknown[]) => Promise<unknown>;
        loadGeneratedLogs: (tabId: string) => Promise<Array<{ id: string }>>;
      };
    }
  ).store;
  const originalCommit = store.commitWorkflowEvent.bind(store);
  let committed = false;
  store.commitWorkflowEvent = async (...args: unknown[]) => {
    const result = await originalCommit(...args);
    const log = args[0] as StoredLog;
    if (log.message === 'web-two-hop-middle') {
      committed = true;
      await new Promise<never>(() => undefined);
    }
    return result;
  };
  await sdk.log('info', 'web-two-hop-start', { probe: marker });
  void sdk.log('info', 'web-two-hop-middle', { probe: marker });
  await until(() => committed);
  const pending = await store.loadGeneratedLogs(sdk.tabId);
  if (pending.length !== 1)
    throw new Error(
      `expected one durable generated output, got ${pending.length}`,
    );
  return {
    workflowId,
    sessionId: sdk.sessionId,
    tabId: sdk.tabId,
    marker,
    pendingGeneratedId: pending[0].id,
  };
}

async function resume(
  apiKey: string,
  webSocketUrl: string,
  countMetricId: string,
  captureActionId: string,
  previous: RecoveryStart,
) {
  const diagnostics: string[] = [];
  const metrics: string[] = [];
  let metricAcknowledgements = 0;
  const sdk = await initialize({
    appId: 'browser-demo',
    appVersion: '1.0.0',
    endpoint: 'http://127.0.0.1:8001',
    webSocketUrl,
    apiKey,
    onMetric: (name, value) => metrics.push(`${name}:${value}`),
    onDiagnostic: (code) => {
      diagnostics.push(code);
      if (code === 'metric_upload_acknowledged') metricAcknowledgements++;
    },
  });
  try {
    if (sdk.sessionId !== previous.sessionId || sdk.tabId !== previous.tabId)
      throw new Error('reload did not preserve the confirmed tab session');
    await until(
      async () =>
        sdk.getStatus().connection === 'connected' &&
        (await hasActions(sdk, countMetricId, captureActionId)),
    );
    const database = (sdk as unknown as { store: { database: IDBDatabase } })
      .store.database;
    await until(async () => {
      const logs = await rows<StoredLog>(database, 'logs');
      const pending = await rows(database, 'generatedLogs');
      return (
        pending.length === 0 &&
        logs.some((log) => log.message === 'web-two-hop-span-one')
      );
    });
    await sdk.log('info', 'web-two-hop-end', { probe: previous.marker });
    await until(async () => {
      if (!metrics.includes(`${countMetricId}:1`) || metricAcknowledgements < 1)
        return false;
      const [captures, logs, pending] = await Promise.all([
        rows(database, 'captures'),
        rows<StoredLog>(database, 'logs'),
        rows(database, 'generatedLogs'),
      ]);
      return (
        captures.length === 0 &&
        pending.length === 0 &&
        logs.filter((log) => log.sessionId === previous.sessionId).length === 5
      );
    });
    const logs = (await rows<StoredLog>(database, 'logs'))
      .filter((log) => log.sessionId === previous.sessionId)
      .sort((left, right) => left.order - right.order);
    const messages = logs.map((log) => log.message);
    if (
      messages.join(',') !==
      'web-two-hop-start,web-two-hop-middle,web-two-hop-span-one,web-two-hop-end,web-two-hop-span-two'
    )
      throw new Error(`recovered chain mismatch: ${messages}`);
    if (logs[2].id !== previous.pendingGeneratedId)
      throw new Error('recovered generated output changed identity');
    if (logs.some((log) => log.tabId !== previous.tabId))
      throw new Error('recovered chain changed tab attribution');
    if (metrics.filter((item) => item === `${countMetricId}:1`).length !== 1)
      throw new Error('downstream count action duplicated');
    if (
      diagnostics.includes('workflow_checkpoint_ignored') ||
      diagnostics.includes('generated_log_recovery_failed')
    )
      throw new Error(`recovery diagnostics: ${diagnostics}`);
    return {
      ...previous,
      countMetricId,
      captureActionId,
      eventIds: logs.map((log) => log.id),
      messages,
      durationsMs: logs
        .filter((log) => log.fields._duration_ms !== undefined)
        .map((log) => Number(log.fields._duration_ms)),
      metrics,
      metricAcknowledgements,
      diagnostics,
    };
  } finally {
    await sdk.shutdown();
  }
}

Object.assign(globalThis, {
  startBrowserTwoHopRecoveryProbe: start,
  resumeBrowserTwoHopRecoveryProbe: resume,
});
