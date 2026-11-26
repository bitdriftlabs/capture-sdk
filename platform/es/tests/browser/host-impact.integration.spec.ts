// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

async function matchInSdk(page: Page) {
  return page.evaluate(async () => {
    const sdkUrl = '/sdk.js';
    const { initialize } = (await import(
      sdkUrl
    )) as typeof import('../../packages/browser/src/index.js');
    const metrics: string[] = [];
    const sdk = await initialize({
      appId: 'regex-worker-test',
      endpoint: location.origin,
      apiKey: 'test-key',
      onMetric: (name) => metrics.push(name),
    });
    try {
      sdk.configurePreviewWorkflows([
        {
          id: 'greeting',
          execution: 'exclusive',
          states: [
            {
              id: 'start',
              transitions: [
                {
                  to: 'end',
                  matcher: {
                    type: 'message',
                    predicate: {
                      op: 'regex',
                      value: '^hello(?= world) world$',
                    },
                  },
                  actions: [{ type: 'metric', name: 'greeting', value: 1 }],
                },
              ],
            },
            { id: 'end', transitions: [] },
          ],
        },
      ]);
      await sdk.log('info', 'hello world');
      sdk.configurePreviewWorkflows([]);
      await sdk.log('info', 'later');
      return {
        metrics,
        dropped: sdk.getStatus().diagnosticCounts.regex_event_dropped ?? 0,
        messages: (await sdk.readCapture(await sdk.capture())).map(
          ({ message }) => message,
        ),
      };
    } finally {
      await sdk.shutdown();
    }
  });
}

test('runs JavaScript regex matching in a worker from the published bundle', async ({
  page,
}) => {
  await page.goto('/blank');
  const worker = page.waitForEvent('worker');
  const result = await matchInSdk(page);
  expect((await worker).url()).toMatch(/^blob:/);
  expect(result).toEqual({
    metrics: ['greeting'],
    dropped: 0,
    messages: ['hello world', 'later'],
  });
});

test('drops a regex-dependent event under restrictive CSP and continues logging', async ({
  page,
}) => {
  await page.route('**/worker-blocked', (route) =>
    route.fulfill({
      headers: { 'content-security-policy': "worker-src 'none'" },
      contentType: 'text/html',
      body: '<!doctype html><title>Application with strict CSP</title>',
    }),
  );
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.goto('/worker-blocked');
  expect(await matchInSdk(page)).toEqual({
    metrics: [],
    dropped: 1,
    messages: ['later'],
  });
  expect(errors).toEqual([]);
});
