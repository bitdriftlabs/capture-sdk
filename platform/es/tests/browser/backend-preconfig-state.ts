// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { initialize } from '../../packages/browser/src/index.js';

type ProbeResult = {
  sessionId: string;
  tabId: string;
  workflowId: string;
  compiledWorkflowId: string;
  actionId: string;
  marker: string;
  diagnostics: string[];
};

async function until(
  predicate: () => boolean | Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('preconfiguration state backend probe timed out');
}

async function run(
  apiKey: string,
  webSocketUrl: string,
  workflowId: string,
  actionId: string,
  marker: string,
): Promise<ProbeResult> {
  const diagnostics: string[] = [];
  const sdk = await initialize({
    appId: 'browser-demo',
    appVersion: '1.0.0',
    endpoint: 'http://127.0.0.1:8001',
    webSocketUrl,
    apiKey,
    onDiagnostic: (code) => diagnostics.push(code),
  });
  try {
    await sdk.setFeatureFlagExposure('preconfig_flag', 'enabled');
    if (
      (sdk as unknown as { hasWorkflowConfiguration: boolean })
        .hasWorkflowConfiguration
    )
      throw new Error('configuration arrived before the exposure was saved');
    await until(
      () =>
        sdk.getStatus().connection === 'connected' &&
        (sdk as unknown as { hasWorkflowConfiguration: boolean })
          .hasWorkflowConfiguration,
    );
    const definitions = (
      sdk.workflows as unknown as {
        definitions: Map<
          string,
          {
            states: Array<{
              transitions: Array<{
                actions?: Array<{ type: string; id?: string }>;
              }>;
            }>;
          }
        >;
      }
    ).definitions;
    const compiledWorkflowId = [...definitions].find(([, definition]) =>
      definition.states.some((state) =>
        state.transitions.some((transition) =>
          transition.actions?.some(
            (action) => action.type === 'capture' && action.id === actionId,
          ),
        ),
      ),
    )?.[0];
    if (!compiledWorkflowId)
      throw new Error(
        `temporary workflow action was not delivered by Loop API: ${JSON.stringify([...definitions.keys()])}; diagnostics=${JSON.stringify(diagnostics)}`,
      );
    await sdk.log('info', 'preconfig-trigger', { preconfig_probe: marker });

    const database = (sdk as unknown as { store: { database: IDBDatabase } })
      .store.database;
    await until(
      () =>
        new Promise<boolean>((resolve, reject) => {
          const request = database
            .transaction('captures')
            .objectStore('captures')
            .count();
          request.onsuccess = () => resolve(request.result === 0);
          request.onerror = () => reject(request.error);
        }),
    );
    return {
      sessionId: sdk.sessionId,
      tabId: sdk.tabId,
      workflowId,
      compiledWorkflowId,
      actionId,
      marker,
      diagnostics,
    };
  } finally {
    await sdk.shutdown();
  }
}

Object.assign(globalThis, { runBrowserPreconfigStateProbe: run });
