// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { initialize } from '../../packages/browser/src/index.js';

type StreamingAction = {
  type: 'capture';
  streamMaxLogs?: number | null;
  id?: string;
};

type ProbeResult = {
  marker: string;
  sessionId: string;
  tabId: string;
  actionId: string;
  streamMaxLogs: number;
  messages: string[];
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
  throw new Error('browser streaming backend probe timed out');
}

async function run(
  apiKey: string,
  webSocketUrl: string,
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
              transitions: Array<{ actions?: StreamingAction[] }>;
            }>;
          }
        >;
      }
    ).definitions;
    const captureActions = [...definitions.values()]
      .flatMap((definition) => definition.states)
      .flatMap((state) => state.transitions)
      .flatMap((transition) => transition.actions ?? [])
      .filter((action) => action.type === 'capture');
    const streaming = captureActions.find(
      (action) =>
        typeof action.streamMaxLogs === 'number' &&
        action.streamMaxLogs >= 1 &&
        action.streamMaxLogs <= 100_000,
    );
    if (!streaming || !streaming.streamMaxLogs || !streaming.id)
      throw new Error(
        `server did not deliver a bounded streaming capture action: ${JSON.stringify(captureActions)}`,
      );

    const messages = [`${marker}-retained`, 'trigger'];
    await sdk.log('info', messages[0], { stream_probe: marker });
    await sdk.log('info', 'trigger', { stream_probe: marker });
    if (!sdk.workflows.hasActiveStreams())
      throw new Error('delivered workflow did not start a stream');

    for (
      let index = 0;
      index < Math.min(2, streaming.streamMaxLogs);
      index += 1
    ) {
      const message = `${marker}-stream-${index}`;
      messages.push(message);
      await sdk.log('info', message, { stream_probe: marker });
    }
    if (
      sdk.workflows.hasActiveStreams() !==
      streaming.streamMaxLogs > messages.length - 2
    )
      throw new Error('stream state did not match its configured count');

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
      marker,
      sessionId: sdk.sessionId,
      tabId: sdk.tabId,
      actionId: streaming.id,
      streamMaxLogs: streaming.streamMaxLogs,
      messages,
      diagnostics,
    };
  } finally {
    await sdk.shutdown();
  }
}

Object.assign(globalThis, { runBrowserStreamProbe: run });
