// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { decodeWorkflows, initialize } from '../../packages/browser/src/index.js';

type StoredLog = {
  id: string;
  message: string;
  timestampMs: number;
  order: number;
  sessionId: string;
  tabId: string;
  generatedLogId?: string;
  fields: Record<string, unknown>;
};

async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('two-hop backend probe timed out');
}

async function rows<T>(database: IDBDatabase, store: string): Promise<T[]> {
  return await new Promise((resolve, reject) => {
    const request = database.transaction(store).objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(
  apiKey: string,
  webSocketUrl: string,
  workflowId: string,
  countMetricId: string,
  captureActionId: string,
  marker: string,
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
    const generatedIds = new Map<string, string>();
    await until(async () => {
      if (sdk.getStatus().connection !== 'connected') return false;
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
      for (const action of actions)
        if (action.actionType.case === 'actionGenerateLog')
          generatedIds.set(
            action.actionType.value.message,
            action.actionType.value.id,
          );
      return (
        generatedIds.has('web-two-hop-span-one') &&
        generatedIds.has('web-two-hop-span-two') &&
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
    });

    await sdk.log('info', 'web-two-hop-start', { probe: marker });
    await new Promise((resolve) => setTimeout(resolve, 120));
    await sdk.log('info', 'web-two-hop-middle', { probe: marker });
    await new Promise((resolve) => setTimeout(resolve, 120));
    await sdk.log('info', 'web-two-hop-end', { probe: marker });

    const database = (sdk as unknown as { store: { database: IDBDatabase } })
      .store.database;
    await until(async () => {
      if (!metrics.includes(`${countMetricId}:1`) || metricAcknowledgements < 1)
        return false;
      const [captures, logs] = await Promise.all([
        rows(database, 'captures'),
        rows<StoredLog>(database, 'logs'),
      ]);
      return (
        captures.length === 0 &&
        logs.filter((log) => log.sessionId === sdk.sessionId).length === 5
      );
    });
    const logs = (await rows<StoredLog>(database, 'logs'))
      .filter((log) => log.sessionId === sdk.sessionId)
      .sort((left, right) => left.order - right.order);
    const messages = logs.map((log) => log.message);
    if (
      messages.join(',') !==
      'web-two-hop-start,web-two-hop-middle,web-two-hop-span-one,web-two-hop-end,web-two-hop-span-two'
    )
      throw new Error(`two-hop log order mismatch: ${messages}`);
    for (const [message, id] of generatedIds) {
      const log = logs.find((item) => item.message === message);
      if (!log || log.generatedLogId !== id)
        throw new Error(`generated-log identity mismatch for ${message}`);
    }
    const durationsMs = logs
      .filter((log) => log.generatedLogId)
      .map((log) => Number(log.fields._duration_ms));
    if (durationsMs.length !== 2 || durationsMs.some((value) => value < 100))
      throw new Error(`invalid two-hop durations: ${durationsMs}`);
    if (diagnostics.includes('generated_log_failed'))
      throw new Error('generated log failed');

    return {
      workflowId,
      sessionId: sdk.sessionId,
      tabId: sdk.tabId,
      marker,
      countMetricId,
      captureActionId,
      generatedIds: Object.fromEntries(generatedIds),
      eventIds: logs.map((log) => log.id),
      messages,
      durationsMs,
      metrics,
      metricAcknowledgements,
      diagnostics,
    };
  } finally {
    await sdk.shutdown();
  }
}

Object.assign(globalThis, { runBrowserTwoHopProbe: run });
