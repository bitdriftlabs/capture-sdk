// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { decodeWorkflows, initialize } from '../../packages/browser/src/index.js';

type ProbeResult = {
  sessionId: string;
  workflowId: string;
  configuredMetricIds: string[];
  observedMetrics: string[];
  metricAcknowledgements: number;
};

async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('browser funnel backend probe timed out');
}

async function run(
  apiKey: string,
  webSocketUrl: string,
  workflowId: string,
  startMessage: string,
  doneMessage: string,
  expectedMetricIds: string[],
): Promise<ProbeResult> {
  const observedMetrics: string[] = [];
  let metricAcknowledgements = 0;
  const sdk = await initialize({
    appId: 'browser-demo',
    appVersion: '1.0.0',
    endpoint: 'http://127.0.0.1:8001',
    webSocketUrl,
    apiKey,
    onMetric: (name, value) => observedMetrics.push(`${name}:${value}`),
    onDiagnostic: (code) => {
      if (code === 'metric_upload_acknowledged') metricAcknowledgements += 1;
    },
  });
  try {
    let configuredMetricIds: string[] = [];
    await until(async () => {
      if (sdk.getStatus().connection !== 'connected') return false;
      const bytes = await (
        sdk as unknown as {
          store: { loadWorkflowConfiguration(): Promise<Uint8Array | undefined> };
        }
      ).store.loadWorkflowConfiguration();
      if (!bytes) return false;
      const config = decodeWorkflows(bytes);
      configuredMetricIds = config.workflows
        .flatMap((workflow) =>
          workflow.states.flatMap((state) =>
            state.transitions.flatMap((transition) =>
              transition.actions
                .filter((action) => action.actionType.case === 'actionEmitMetric')
                .map((action) =>
                  action.actionType.case === 'actionEmitMetric'
                    ? action.actionType.value.id
                    : '',
                ),
            ),
          ),
        );
      return expectedMetricIds.every((id) => configuredMetricIds.includes(id));
    });

    await sdk.log('info', startMessage);
    await sdk.log('info', doneMessage);
    await until(
      () =>
        expectedMetricIds.every((id) =>
          observedMetrics.includes(`${id}:1`),
        ) && metricAcknowledgements >= expectedMetricIds.length,
    );
    return {
      sessionId: sdk.sessionId,
      workflowId,
      configuredMetricIds,
      observedMetrics,
      metricAcknowledgements,
    };
  } finally {
    await sdk.shutdown();
  }
}

Object.assign(globalThis, { runBrowserFunnelProbe: run });
