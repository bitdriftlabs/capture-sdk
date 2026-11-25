// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { initialize } from '../../packages/browser/src/index.js';

type ProbeResult = {
  sessionId: string;
  uploadId: string;
  marker: string;
  parentId: string;
  childId: string;
  eventIds: string[];
};

async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('browser span backend probe timed out');
}

async function run(
  apiKey: string,
  webSocketUrl: string,
  marker: string,
): Promise<ProbeResult> {
  const sdk = await initialize({
    appId: 'browser-demo',
    appVersion: '1.0.0',
    endpoint: 'http://127.0.0.1:8001',
    webSocketUrl,
    apiKey,
  });
  try {
    await until(
      () =>
        sdk.getStatus().connection === 'connected' &&
        (sdk as unknown as { hasWorkflowConfiguration: boolean })
          .hasWorkflowConfiguration,
    );
    const parent = sdk.startSpan('browser-backend-parent', {
      fields: { marker },
    });
    if (!parent) throw new Error('parent span did not start');
    const child = sdk.startSpan('browser-backend-child', {
      parentSpanId: parent.id,
      fields: { marker },
    });
    if (!child) throw new Error('child span did not start');
    await child.end('success');
    await parent.end('success');

    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    if (
      logs.length !== 4 ||
      logs.some((log) => log.sessionId !== sdk.sessionId) ||
      logs.map((log) => log.fields._span_type).join(',') !==
        'start,start,end,end' ||
      logs.map((log) => log.fields._span_id).join(',') !==
        [parent.id, child.id, child.id, parent.id].join(',') ||
      logs[1].fields._span_parent_id !== parent.id ||
      logs[2].fields._result !== 'success' ||
      logs[3].fields._result !== 'success'
    )
      throw new Error('captured browser span pair did not match');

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
      uploadId: batch.id,
      marker,
      parentId: parent.id,
      childId: child.id,
      eventIds: logs.map((log) => log.id),
    };
  } finally {
    await sdk.shutdown();
  }
}

Object.assign(globalThis, { runBrowserSpanProbe: run });
