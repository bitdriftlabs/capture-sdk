import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const monorepo = process.env.BROWSER_MONOREPO_DIR
  ? resolve(process.env.BROWSER_MONOREPO_DIR)
  : resolve(here, '../../../../../monorepo');
const demoUrl = process.env.BROWSER_DEMO_URL ?? 'http://127.0.0.1:4175';
const workflowId = process.env.BROWSER_CAPTURE_WORKFLOW_ID;
const marker = `backend-two-tab-${crypto.randomUUID()}`;

async function until(read, predicate, label, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify(last)}`);
}

async function pageStatus(page) {
  await page.waitForFunction(() =>
    document.querySelector('#status')?.textContent?.includes('"sessionId"'),
  );
  return JSON.parse((await page.locator('#status').textContent()) ?? '{}');
}

function timeline(sessionId) {
  const result = spawnSync(
    'just',
    ['local-dev::bd', 'timeline', 'logs', sessionId, '-ojson'],
    {
      cwd: monorepo,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0) {
    return { error: result.error?.message ?? result.stderr?.slice(-500) };
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { error: `invalid Timeline JSON: ${result.stdout.slice(0, 100)}` };
  }
}

function capturedSessions(workflowId) {
  const result = spawnSync(
    'just',
    ['local-dev::bd', 'workflow', 'captured-sessions', workflowId, '--last', '2h', '-ojson'],
    {
      cwd: monorepo,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    return { error: result.error?.message ?? result.stderr?.slice(-500) };
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { error: `invalid captured-sessions JSON: ${result.stdout.slice(0, 100)}` };
  }
}

function matchingLogs(result, pageMarker) {
  return (result.logs ?? [])
    .filter(
      (log) => log.fields?.fields?.page?.string_data === `?page=${pageMarker}`,
    )
    .map((log) => ({
      message: log.message,
      eventId: log.fields.fields._bd_browser_event_id?.string_data,
      tabId: log.fields.fields._bd_browser_tab_id?.string_data,
    }));
}

const received = await fetch(new URL('/__received', demoUrl)).then((response) =>
  response.json(),
);
if (received.mode !== 'backend')
  throw new Error(`${demoUrl} is not running the backend-mode demo`);

const browser = await chromium.launch({
  headless: true,
  ...(process.env.BROWSER_TEST_EDGE === '1' ? { channel: 'msedge' } : {}),
});
try {
  const context = await browser.newContext();
  const firstPage = await context.newPage();
  const secondPage = await context.newPage();
  await firstPage.goto(new URL(`/?page=${marker}-first`, demoUrl).href);
  await secondPage.goto(new URL(`/?page=${marker}-second`, demoUrl).href);
  const first = await pageStatus(firstPage);
  const second = await pageStatus(secondPage);
  if (
    first.sessionId === second.sessionId ||
    first.tabId === second.tabId ||
    first.installationId !== second.installationId
  )
    throw new Error(
      'two tabs did not establish distinct sessions and tab IDs under one installation',
    );
  if (
    first.sdkStatus?.persistence !== 'indexeddb' ||
    second.sdkStatus?.persistence !== 'indexeddb'
  )
    throw new Error('two-tab probe requires durable IndexedDB persistence');

  await firstPage.getByRole('button', { name: 'Log retained event' }).click();
  await secondPage.getByRole('button', { name: 'Log retained event' }).click();
  await firstPage
    .getByRole('button', { name: 'Trigger workflow capture' })
    .click();

  const firstResult = await until(
    () => timeline(first.sessionId),
    (result) => {
      const logs = matchingLogs(result, `${marker}-first`);
      return (
        logs.some((log) => log.message === 'retained') &&
        logs.some((log) => log.message === 'trigger')
      );
    },
    'queryable retained and trigger logs in the first session',
  );
  const secondResult = await until(
    () => timeline(second.sessionId),
    (result) =>
      matchingLogs(result, `${marker}-second`).some(
        (log) => log.message === 'retained',
      ),
    'queryable retained log in the second session',
  );
  const firstLogs = matchingLogs(firstResult, `${marker}-first`);
  const secondLogs = matchingLogs(secondResult, `${marker}-second`);
  const logs = [...firstLogs, ...secondLogs];
  if (
    logs.some((log) => !log.eventId || !log.tabId) ||
    new Set(logs.map((log) => log.eventId)).size !== logs.length ||
    firstLogs.some((log) => log.tabId !== first.tabId) ||
    secondLogs.some((log) => log.tabId !== second.tabId)
  )
    throw new Error(
      `Timeline lost event or tab attribution: ${JSON.stringify(logs)}`,
    );

  const captured = workflowId
    ? await until(
        () => capturedSessions(workflowId),
        (result) =>
          [first.sessionId, second.sessionId].every((sessionId) =>
            result.captured_sessions?.some(
              (session) => session.session_id === sessionId,
            ),
          ),
        'both original sessions in the workflow captured-session list',
      )
    : undefined;

  process.stdout.write(
    `${JSON.stringify({ marker, firstSessionId: first.sessionId, secondSessionId: second.sessionId, firstLogs, secondLogs, queryable: true, capturedSessionsVerified: Boolean(captured) }, null, 2)}\n`,
  );
} finally {
  await browser.close();
}
