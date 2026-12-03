import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const apiKey = process.env.BROWSER_API_KEY;
const webSocketUrl = process.env.BROWSER_BACKEND_WS_URL;
if (!apiKey || !webSocketUrl)
  throw new Error('BROWSER_API_KEY and BROWSER_BACKEND_WS_URL are required');
const marker = process.env.BROWSER_FILTER_MARKER ?? `filter-${randomUUID()}`;
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await context.route('http://127.0.0.1:4176/probe', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Browser filter probe</title></head><body></body></html>',
    }),
  );
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:4176/probe');
  await page.addScriptTag({
    path: resolve('tests/browser/public/backend-filter-probe.js'),
  });
  const result = await page.evaluate(
    async ({ apiKey, webSocketUrl, marker }) =>
      await window.runBrowserFilterProbe(apiKey, webSocketUrl, marker),
    { apiKey, webSocketUrl, marker },
  );
  process.stdout.write(`${JSON.stringify({ marker, ...result })}\n`);
  await context.close();
} finally {
  await browser.close();
}
