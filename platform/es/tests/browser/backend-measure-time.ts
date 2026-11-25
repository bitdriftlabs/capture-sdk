// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { decodeWorkflows, initialize } from '../../packages/browser/src/index.js';

type ProbeResult = {
  sessionId: string;
  tabId: string;
  workflowId: string;
  metricId: string;
  downstreamMetricId?: string;
  generatedLogId: string;
  measuredMs: number;
  marker: string;
  observedMetrics: string[];
  metricUploadAcknowledgements: number;
  diagnostics: string[];
};

async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('measure-time backend probe timed out');
}

async function run(
  apiKey: string,
  webSocketUrl: string,
  workflowId: string,
  metricId: string,
  marker: string,
  startMessage = 'web-measure-start',
  endMessage = 'web-measure-end',
  generatedMessage = 'web-measure-span',
  downstreamMetricId?: string,
): Promise<ProbeResult> {
  const diagnostics: string[] = [];
  const observedMetrics: string[] = [];
  let metricUploadAcknowledgements = 0;
  const sdk = await initialize({
    appId: 'browser-demo',
    appVersion: '1.0.0',
    endpoint: 'http://127.0.0.1:8001',
    webSocketUrl,
    apiKey,
    onMetric: (name, value) => observedMetrics.push(`${name}:${value}`),
    onDiagnostic: (code) => {
      diagnostics.push(code);
      if (code === 'metric_upload_acknowledged')
        metricUploadAcknowledgements += 1;
    },
  });
  try {
    let generatedLogId = '';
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
      if (
        !actions.some(
          (action) =>
            action.actionType.case === 'actionEmitMetric' &&
            action.actionType.value.id === metricId,
        )
      )
        return false;
      if (
        downstreamMetricId &&
        !actions.some(
          (action) =>
            action.actionType.case === 'actionEmitMetric' &&
            action.actionType.value.id === downstreamMetricId,
        )
      )
        return false;
      const generatedAction = actions.find(
        (action) =>
          action.actionType.case === 'actionGenerateLog' &&
          action.actionType.value.message === generatedMessage,
      );
      if (generatedAction?.actionType.case === 'actionGenerateLog')
        generatedLogId = generatedAction.actionType.value.id;
      return generatedLogId.length > 0;
    });

    await sdk.log('info', startMessage, { probe: marker });
    await new Promise((resolve) => setTimeout(resolve, 140));
    await sdk.log('info', endMessage, { probe: marker });

    const database = (sdk as unknown as { store: { database: IDBDatabase } })
      .store.database;
    await until(
      () =>
        new Promise<boolean>((resolve, reject) => {
          const request = database
            .transaction('captures')
            .objectStore('captures')
            .count();
          request.onsuccess = () =>
            resolve(
              request.result === 0 &&
                metricUploadAcknowledgements >= (downstreamMetricId ? 2 : 1),
            );
          request.onerror = () => reject(request.error);
        }),
    );
    const logs = await new Promise<
      Array<{ message: string; generatedLogId?: string; fields: Record<string, unknown> }>
    >((resolve, reject) => {
      const request = database.transaction('logs').objectStore('logs').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const generated = logs.find((log) => log.message === generatedMessage);
    if (!generated || generated.generatedLogId !== generatedLogId)
      throw new Error('server-delivered measure-time log was not generated');
    const measuredMs = Number(generated.fields._duration_ms);
    if (!Number.isFinite(measuredMs) || measuredMs < 100)
      throw new Error(`invalid generated duration: ${measuredMs}`);
    if (!observedMetrics.includes(`${metricId}:${measuredMs}`))
      throw new Error(`measure-time histogram action mismatch: ${observedMetrics}`);
    if (
      downstreamMetricId &&
      !observedMetrics.includes(`${downstreamMetricId}:1`)
    )
      throw new Error(`generated-log downstream action mismatch: ${observedMetrics}`);
    if (diagnostics.includes('generated_log_failed'))
      throw new Error('generated log failed');
    return {
      sessionId: sdk.sessionId,
      tabId: sdk.tabId,
      workflowId,
      metricId,
      downstreamMetricId,
      generatedLogId,
      measuredMs,
      marker,
      observedMetrics,
      metricUploadAcknowledgements,
      diagnostics,
    };
  } finally {
    await sdk.shutdown();
  }
}

Object.assign(globalThis, { runBrowserMeasureTimeProbe: run });
