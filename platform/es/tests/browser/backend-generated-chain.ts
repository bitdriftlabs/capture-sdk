// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { fromBinary } from '@bufbuild/protobuf';
import { initialize } from '../../packages/browser/src/index.js';
import { WorkflowsConfigurationSchema } from '../../packages/browser/src/generated/bitdrift_public/protobuf/workflow/v1/workflow_pb.js';
import fixture from '../../packages/browser/test/fixtures/native-generated-log-chain.json';

type ProbeResult = {
  sessionId: string;
  uploadId: string;
  eventIds: string[];
  messages: string[];
  metrics: string[];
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
  throw new Error('generated-chain backend probe timed out');
}

async function run(apiKey: string, webSocketUrl: string): Promise<ProbeResult> {
  const metrics: string[] = [];
  const diagnostics: string[] = [];
  const sdk = await initialize({
    appId: 'browser-demo',
    appVersion: '1.0.0',
    endpoint: 'http://127.0.0.1:8001',
    webSocketUrl,
    apiKey,
    onMetric: (name, value) => metrics.push(`${name}:${value}`),
    onDiagnostic: (code) => diagnostics.push(code),
  });
  try {
    await until(
      () =>
        sdk.getStatus().connection === 'connected' &&
        (sdk as unknown as { hasWorkflowConfiguration: boolean })
          .hasWorkflowConfiguration,
    );
    const bytes = Uint8Array.from(atob(fixture.workflowBytesBase64), (char) =>
      char.charCodeAt(0),
    );
    await sdk.configureWorkflows(
      fromBinary(WorkflowsConfigurationSchema, bytes),
    );
    await sdk.log('info', 'trigger');
    if (metrics.join(',') !== 'chained:1')
      throw new Error(
        `generated-log chain metric mismatch: ${metrics.join(',')}`,
      );

    const batch = await sdk.capture();
    const logs = await sdk.readCapture(batch);
    const messages = logs.map((log) => log.message);
    if (messages.join(',') !== 'trigger,derived,derived-again')
      throw new Error(`generated-log chain mismatch: ${messages.join(',')}`);
    if (
      logs[1].generatedLogId !== 'derived-id' ||
      logs[2].generatedLogId !== 'second-id' ||
      logs.some((log) => Object.hasOwn(log.fields, '_generate_log_id'))
    )
      throw new Error('generated-log matching identity was not preserved');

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
    if (diagnostics.some((code) => code === 'generated_log_failed'))
      throw new Error('generated log failed during backend probe');
    return {
      sessionId: sdk.sessionId,
      uploadId: batch.id,
      eventIds: logs.map((log) => log.id),
      messages,
      metrics,
      diagnostics,
    };
  } finally {
    await sdk.shutdown();
  }
}

Object.assign(globalThis, { runBrowserGeneratedChainProbe: run });
