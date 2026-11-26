// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

async function matchInSdk(page: Page, regexWorkerUrl?: string) {
  return page.evaluate(async (workerUrl) => {
    const sdkUrl = '/sdk.js';
    const { initialize } = (await import(
      sdkUrl
    )) as typeof import('../../packages/browser/src/index.js');
    const metrics: string[] = [];
    const sdk = await initialize({
      appId: 'regex-worker-test',
      endpoint: location.origin,
      apiKey: 'test-key',
      regexWorkerUrl: workerUrl,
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
        skipped: sdk.getStatus().diagnosticCounts.regex_workflow_skipped ?? 0,
        messages: (await sdk.readCapture(await sdk.capture())).map(
          ({ message }) => message,
        ),
      };
    } finally {
      await sdk.shutdown();
    }
  }, regexWorkerUrl);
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
    skipped: 0,
    messages: ['hello world', 'later'],
  });
});

test('skips the regex workflow under restrictive CSP and retains both logs', async ({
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
    skipped: 1,
    messages: ['hello world', 'later'],
  });
  expect(errors).toEqual([]);
});

test('uses the packaged same-origin regex worker after a slow fetch under worker-src self', async ({
  page,
}) => {
  await page.route('**/worker-self', (route) =>
    route.fulfill({
      headers: { 'content-security-policy': "worker-src 'self'" },
      contentType: 'text/html',
      body: '<!doctype html><title>Application with same-origin workers</title>',
    }),
  );
  await page.goto('/worker-self');
  const worker = page.waitForEvent('worker');
  expect(await matchInSdk(page, '/sdk-regex-worker.js?cold-start')).toEqual({
    metrics: ['greeting'],
    skipped: 0,
    messages: ['hello world', 'later'],
  });
  expect(new URL((await worker).url()).pathname).toBe('/sdk-regex-worker.js');
});
