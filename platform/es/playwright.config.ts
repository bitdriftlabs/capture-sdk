// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Runs browser SDK integration tests against an isolated local simulator.
 * Browser projects share the harness, with an optional installed Edge channel.
 */
import { defineConfig, devices } from '@playwright/test';

const testPort = Number(process.env.BROWSER_TEST_PORT ?? '4176');
if (!Number.isInteger(testPort) || testPort < 1 || testPort > 65_535)
  throw new Error('BROWSER_TEST_PORT must be a valid TCP port');

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '*.integration.spec.ts',
  timeout: 30_000,
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${testPort}` },
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    ...(process.env.BROWSER_TEST_EDGE === '1'
      ? [
          {
            name: 'edge',
            use: { ...devices['Desktop Chrome'], channel: 'msedge' as const },
          },
        ]
      : []),
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
  ],
  webServer: {
    command: `PORT=${testPort} node tests/browser/server.mjs`,
    url: `http://127.0.0.1:${testPort}/__received`,
    reuseExistingServer: !process.env.CI,
    timeout: 15_000,
  },
});
