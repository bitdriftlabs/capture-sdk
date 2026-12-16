import { resolve } from 'node:path';
import { generatedChainBytes } from '../../packages/browser/test/support/generate-workflow-fixtures.mjs';
import { chromium } from '@playwright/test';

const apiKey = process.env.BROWSER_API_KEY;
const webSocketUrl = process.env.BROWSER_BACKEND_WS_URL;
if (!apiKey || !webSocketUrl)
  throw new Error('BROWSER_API_KEY and BROWSER_BACKEND_WS_URL are required');

const workflowBytesBase64 = generatedChainBytes();
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await context.route('http://127.0.0.1:4176/probe', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Generated chain probe</title></head><body></body></html>',
    }),
  );
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:4176/probe');
  await page.addScriptTag({
    path: resolve('tests/browser/public/backend-generated-chain.js'),
  });
  const result = await page.evaluate(
    async ({ apiKey, webSocketUrl, workflowBytesBase64 }) =>
      await window.runBrowserGeneratedChainProbe(
        apiKey,
        webSocketUrl,
        workflowBytesBase64,
      ),
    { apiKey, webSocketUrl, workflowBytesBase64 },
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
  await context.close();
} finally {
  await browser.close();
}
