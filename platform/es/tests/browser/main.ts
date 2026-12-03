// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Drives the interactive browser test harness. Controls emit deterministic
 * workflow inputs, exercise SDK lifecycle and command recovery, and report tab,
 * session, and simulator state for Playwright probes and manual verification.
 */
import {
  initialize,
  type BrowserOptions,
} from '../../packages/browser/dist/index.js';

const status = document.querySelector<HTMLPreElement>('#status')!;
const diagnostics: string[] = [];
const metricEvents: string[] = [];
const runtime = (await fetch('/__sdk-config').then((response) =>
  response.json(),
)) as {
  endpoint: string;
  webSocketUrl: string;
  apiKey: string;
};
const sdkOptions: BrowserOptions = {
  appId: 'browser-demo',
  appVersion: '1.0.0',
  endpoint: runtime.endpoint,
  webSocketUrl: runtime.webSocketUrl,
  apiKey: runtime.apiKey,
  onDiagnostic: (code, detail) => {
    diagnostics.push(`${code}: ${detail ?? ''}`);
    status.textContent = diagnostics.slice(-8).join('\n');
  },
  onMetric: (name, value) => metricEvents.push(`${name}=${value}`),
};
const sdk = await initialize(sdkOptions);
let repeatedInitializeSameInstance: boolean | undefined;
let retainedLogCommitted = false;
let triggerLogCommitted = false;
let bulkComplete = false;
sdk.registerCommand('browser-demo.echo', ({ arguments: args }) => ({
  fields: { echo: String(args.message ?? '') },
}));
sdk.registerCommand('browser-demo.pending', () => {
  localStorage.setItem(
    'browser-demo.pending.invocations',
    String(
      Number(localStorage.getItem('browser-demo.pending.invocations') ?? '0') +
        1,
    ),
  );
  return new Promise(() => undefined);
});

async function refresh(): Promise<void> {
  const result = await fetch('/__received').then((response) => response.json());
  status.textContent = JSON.stringify(
    {
      page: new URLSearchParams(location.search).get('page') ?? 'first',
      tabId: sdk.tabId,
      installationId: sdk.installationId,
      sessionId: sdk.sessionId,
      parentSessionId: sdk.parentSessionId,
      sdkStatus: sdk.getStatus(),
      repeatedInitializeSameInstance,
      retainedLogCommitted,
      triggerLogCommitted,
      bulkComplete,
      received: result,
      metricEvents,
      diagnostics: diagnostics.slice(-8),
    },
    null,
    2,
  );
}

document.querySelector('#log')!.addEventListener('click', async () => {
  await sdk.log('info', 'retained', { page: location.search || 'first' });
  retainedLogCommitted = true;
  await refresh();
});
document
  .querySelector('#command-recovery')!
  .addEventListener('click', async () => {
    await sdk.log('info', 'command-recovery');
    await refresh();
  });
document.querySelector('#trigger')!.addEventListener('click', async () => {
  await sdk.log('info', 'trigger', {
    page: location.search || 'first',
    latency_ms: '42.5',
  });
  triggerLogCommitted = true;
  await refresh();
});
document
  .querySelector('#filter-trigger')!
  .addEventListener('click', async () => {
    await sdk.log('info', 'filter-trigger', {
      secret: 'sensitive-browser-fixture',
      public: 'sensitive visible',
    });
    await refresh();
  });
document
  .querySelector('#journey-start')!
  .addEventListener('click', async () => {
    await sdk.log('info', 'journey-start');
    await refresh();
  });
document.querySelector('#journey-done')!.addEventListener('click', async () => {
  await sdk.log('info', 'journey-done');
  await refresh();
});
document.querySelector('#refresh')!.addEventListener('click', () => {
  void refresh();
});
document.querySelector('#reinitialize')!.addEventListener('click', async () => {
  repeatedInitializeSameInstance = (await initialize(sdkOptions)) === sdk;
  await refresh();
});
document.querySelector('#sleep')!.addEventListener('click', () => {
  sdk.setSleepMode(true);
  void refresh();
});
document.querySelector('#wake')!.addEventListener('click', () => {
  sdk.setSleepMode(false);
  void refresh();
});
document.querySelector('#shutdown')!.addEventListener('click', async () => {
  await sdk.shutdown();
  await refresh();
});
await refresh();

const smokeMarker = new URLSearchParams(location.search).get('smoke');
if (smokeMarker) {
  const deadline = Date.now() + 10_000;
  while (
    Date.now() < deadline &&
    (sdk.getStatus().connection !== 'connected' ||
      !(sdk as unknown as { hasWorkflowConfiguration: boolean })
        .hasWorkflowConfiguration)
  )
    await new Promise((resolve) => setTimeout(resolve, 50));
  if (
    sdk.getStatus().connection !== 'connected' ||
    !(sdk as unknown as { hasWorkflowConfiguration: boolean })
      .hasWorkflowConfiguration
  ) {
    diagnostics.push('smoke_configuration_timeout');
  } else {
    await sdk.log('info', 'safari-smoke-retained', { smokeMarker });
    await sdk.log('info', 'trigger', {
      smokeMarker,
      latency_ms: '42.5',
    });
  }
  await refresh();
}

const bulkMarker = new URLSearchParams(location.search).get('bulk');
if (bulkMarker) {
  const deadline = Date.now() + 10_000;
  while (
    Date.now() < deadline &&
    (sdk.getStatus().connection !== 'connected' ||
      !(sdk as unknown as { hasWorkflowConfiguration: boolean })
        .hasWorkflowConfiguration)
  )
    await new Promise((resolve) => setTimeout(resolve, 50));
  if (
    sdk.getStatus().connection !== 'connected' ||
    !(sdk as unknown as { hasWorkflowConfiguration: boolean })
      .hasWorkflowConfiguration
  ) {
    diagnostics.push('bulk_configuration_timeout');
  } else {
    for (let index = 0; index < 40; index += 1)
      await sdk.log('info', `${bulkMarker}-${index}`, {
        bulkMarker,
        payload: 'x'.repeat(40_000),
      });
    await sdk.log('info', 'trigger', { bulkMarker });
    bulkComplete = true;
  }
  await refresh();
}
