import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const apiKey = process.env.BROWSER_API_KEY;
const webSocketUrl = process.env.BROWSER_BACKEND_WS_URL;
const workflowId = process.env.BROWSER_FUNNEL_WORKFLOW_ID;
const startMessage = process.env.BROWSER_FUNNEL_START;
const doneMessage = process.env.BROWSER_FUNNEL_DONE;
const expectedMetricIds = process.env.BROWSER_FUNNEL_METRIC_IDS?.split(',');
if (
  !apiKey ||
  !webSocketUrl ||
  !workflowId ||
  !startMessage ||
  !doneMessage ||
  !expectedMetricIds?.length
)
  throw new Error('browser funnel backend probe environment is incomplete');

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await context.route('http://127.0.0.1:4176/probe', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Browser funnel probe</title></head><body></body></html>',
    }),
  );
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:4176/probe');
  await page.addScriptTag({
    path: resolve('tests/browser/public/backend-funnel.js'),
  });
  const result = await page.evaluate(
    async (options) => await window.runBrowserFunnelProbe(...options),
    [
      apiKey,
      webSocketUrl,
      workflowId,
      startMessage,
      doneMessage,
      expectedMetricIds,
    ],
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
  await context.close();
} finally {
  await browser.close();
}
