import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const apiKey = process.env.BROWSER_API_KEY;
const webSocketUrl = process.env.BROWSER_BACKEND_WS_URL;
const workflowId = process.env.BROWSER_MEASURE_WORKFLOW_ID;
const metricId = process.env.BROWSER_MEASURE_METRIC_ID;
const downstreamMetricId = process.env.BROWSER_MEASURE_DOWNSTREAM_METRIC_ID;
if (!apiKey || !webSocketUrl || !workflowId || !metricId)
  throw new Error('measure-time backend probe environment is incomplete');

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await context.route('http://127.0.0.1:4176/probe', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Measure-time probe</title></head><body></body></html>',
    }),
  );
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:4176/probe');
  await page.addScriptTag({
    path: resolve('tests/browser/public/backend-measure-time.js'),
  });
  const result = await page.evaluate(
    async (options) => await window.runBrowserMeasureTimeProbe(...options),
    [
      apiKey,
      webSocketUrl,
      workflowId,
      metricId,
      `measure-${randomUUID()}`,
      process.env.BROWSER_MEASURE_START ?? 'web-measure-start',
      process.env.BROWSER_MEASURE_END ?? 'web-measure-end',
      process.env.BROWSER_MEASURE_GENERATED ?? 'web-measure-span',
      downstreamMetricId,
    ],
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
  await context.close();
} finally {
  await browser.close();
}
