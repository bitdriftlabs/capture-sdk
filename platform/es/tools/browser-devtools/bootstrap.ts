// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import {
  initialize,
  type BrowserCapture,
  type BrowserOptions,
} from '../../packages/browser/src/index.js';
import { startBrowserInstrumentation } from '../../packages/web-instrumentation/src/browser.js';
import { registerReplay } from '../../packages/web-instrumentation/src/replay.js';

type Options = Omit<BrowserOptions, 'apiKey' | 'appId' | 'endpoint'> & {
  endpoint?: string;
  entityId?: string;
  instrumentationOptions?: Parameters<typeof startBrowserInstrumentation>[0];
  replayOptions?: Parameters<typeof registerReplay>[1];
};

export async function startCapture(
  apiKey: string,
  appId: string,
  {
    endpoint = 'https://api.bitdrift.dev',
    sessionReplay = true,
    entityId,
    instrumentationOptions,
    replayOptions,
    ...sdkOptions
  }: Options = {},
): Promise<boolean> {
  if (!apiKey || !appId) throw new Error('Pass apiKey and appId to the IIFE.');

  const page = window as Window & {
    bitdriftDevTools?: { sdk?: BrowserCapture; stop(): Promise<void> };
  };
  if ('bitdriftDevTools' in page) return false;

  let instrumentation:
    | ReturnType<typeof startBrowserInstrumentation>
    | undefined;
  let unregisterReplay: (() => void) | undefined;
  let stopping: Promise<void> | undefined;

  const handle: NonNullable<typeof page.bitdriftDevTools> = { stop };
  page.bitdriftDevTools = handle;
  const ready = Promise.resolve().then(start);
  try {
    await ready;
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
  return true;

  async function start() {
    instrumentation = startBrowserInstrumentation(instrumentationOptions);
    const sdk = await initialize({
      ...sdkOptions,
      apiKey,
      appId,
      endpoint,
      sessionReplay,
    });
    handle.sdk = sdk;
    if (entityId) sdk.setEntityId(entityId);
    await instrumentation.attach(sdk);
    if (sessionReplay !== false) {
      unregisterReplay = registerReplay(sdk, {
        ...replayOptions,
        getPageSpanId: instrumentation.getPageSpanId,
      });
    }
  }

  function stop() {
    stopping ??= ready
      .catch(() => {})
      .then(async () => {
        try {
          unregisterReplay?.();
        } finally {
          try {
            await instrumentation?.stop();
          } finally {
            await handle.sdk?.shutdown();
          }
        }
      })
      .finally(() => {
        if (page.bitdriftDevTools === handle) delete page.bitdriftDevTools;
      });
    return stopping;
  }
}
