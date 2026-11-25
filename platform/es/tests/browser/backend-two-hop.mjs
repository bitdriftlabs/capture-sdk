import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const apiKey = process.env.BROWSER_API_KEY;
const webSocketUrl = process.env.BROWSER_BACKEND_WS_URL;
const workflowId = process.env.BROWSER_TWO_HOP_WORKFLOW_ID;
const countMetricId = process.env.BROWSER_TWO_HOP_COUNT_ID;
const captureActionId = process.env.BROWSER_TWO_HOP_CAPTURE_ID;
if (!apiKey || !webSocketUrl || !workflowId || !countMetricId || !captureActionId)
  throw new Error('two-hop backend probe environment is incomplete');

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await context.route('http://127.0.0.1:4176/probe', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Two-hop probe</title></head><body></body></html>',
    }),
  );
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:4176/probe');
  await page.addScriptTag({
    path: resolve('tests/browser/public/backend-two-hop.js'),
  });
  const result = await page.evaluate(
    async (options) => await window.runBrowserTwoHopProbe(...options),
    [
      apiKey,
      webSocketUrl,
      workflowId,
      countMetricId,
      captureActionId,
      `two-hop-${randomUUID()}`,
    ],
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
  await context.close();
} finally {
  await browser.close();
}
