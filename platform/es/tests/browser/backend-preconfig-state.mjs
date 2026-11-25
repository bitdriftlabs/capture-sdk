import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const apiKey = process.env.BROWSER_API_KEY;
const webSocketUrl = process.env.BROWSER_BACKEND_WS_URL;
const workflowId = process.env.BROWSER_PRECONFIG_WORKFLOW_ID;
const actionId = process.env.BROWSER_PRECONFIG_ACTION_ID;
if (!apiKey || !webSocketUrl || !workflowId || !actionId)
  throw new Error(
    'BROWSER_API_KEY, BROWSER_BACKEND_WS_URL, BROWSER_PRECONFIG_WORKFLOW_ID, and BROWSER_PRECONFIG_ACTION_ID are required',
  );

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await context.route('http://127.0.0.1:4176/probe', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Preconfiguration state probe</title></head><body></body></html>',
    }),
  );
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:4176/probe');
  await page.addScriptTag({
    path: resolve('tests/browser/public/backend-preconfig-state.js'),
  });
  const marker = `preconfig-${crypto.randomUUID()}`;
  const result = await page.evaluate(
    async ({ apiKey, webSocketUrl, workflowId, actionId, marker }) =>
      await window.runBrowserPreconfigStateProbe(
        apiKey,
        webSocketUrl,
        workflowId,
        actionId,
        marker,
      ),
    { apiKey, webSocketUrl, workflowId, actionId, marker },
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
  await context.close();
} finally {
  await browser.close();
}
