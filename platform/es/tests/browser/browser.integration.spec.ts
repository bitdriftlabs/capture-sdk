// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import {
  chromium,
  expect,
  firefox,
  test,
  webkit,
  type Page,
} from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Status = {
  tabId: string;
  installationId: string;
  sessionId: string;
  parentSessionId?: string;
  repeatedInitializeSameInstance?: boolean;
  retainedLogCommitted?: boolean;
  triggerLogCommitted?: boolean;
  diagnostics?: string[];
  sdkStatus?: {
    sdkVersion: string;
    connection: string;
    persistence: string;
    sleeping: boolean;
    diagnosticCounts: Record<string, number>;
  };
};

async function status(page: Page): Promise<Status> {
  await expect(page.locator('#status')).toContainText('"sessionId"');
  return JSON.parse(await page.locator('#status').innerText()) as Status;
}

test.beforeEach(async ({ request }) => {
  await request.post('/__reset');
});

test('ID-05/WF-04 server-pushed handshake and configuration state gates a workflow metric', async ({
  page,
  request,
}) => {
  await request.post('/__enable-server-state');
  await page.goto('/');
  await expect(page.locator('#status')).toContainText('"sessionId"');
  await page.locator('#log').click();
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        metrics: Array<{ name: string }>;
      };
      return result.metrics.filter(
        (metric) => metric.name === 'server-state-counter',
      ).length;
    })
    .toBe(1);
});

test('WF-08/OUT-01 server-delivered native two-hop generated logs trigger metric and capture', async ({
  page,
  request,
}) => {
  await request.post('/__enable-generated-chain');
  await page.goto('/');
  const current = await status(page);
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();

  type Received = {
    logs: Array<{
      uploadUuid: string;
      sessionId: string;
      message: string;
      fields: string[];
      stringFields: Record<string, string>;
    }>;
    metrics: Array<{ name: string; value: number }>;
  };
  const received = async (): Promise<Received> =>
    (await (await request.get('/__received')).json()) as Received;
  await expect
    .poll(
      async () =>
        (await received()).metrics.filter((metric) => metric.name === 'chained')
          .length,
    )
    .toBe(1);
  await expect
    .poll(async () => {
      const logs = (await received()).logs;
      return [...new Set(logs.map((log) => log.uploadUuid))].some((id) => {
        const messages = logs
          .filter((log) => log.uploadUuid === id)
          .map((log) => log.message);
        return messages.join(',') === 'trigger,derived,derived-again';
      });
    })
    .toBe(true);

  const result = await received();
  const capture = result.logs.find((log) => log.message === 'derived-again');
  expect(capture).toBeDefined();
  const chain = result.logs.filter(
    (log) => log.uploadUuid === capture!.uploadUuid,
  );
  expect(chain.map((log) => log.message)).toEqual([
    'trigger',
    'derived',
    'derived-again',
  ]);
  expect(chain.map((log) => log.sessionId)).toEqual(
    Array(3).fill(current.sessionId),
  );
  expect(chain.map((log) => log.stringFields._bd_browser_tab_id)).toEqual(
    Array(3).fill(current.tabId),
  );
  expect(
    new Set(chain.map((log) => log.stringFields._bd_browser_event_id)).size,
  ).toBe(3);
  expect(chain.every((log) => !log.fields.includes('_generate_log_id'))).toBe(
    true,
  );
  expect(result.metrics.filter((metric) => metric.name === 'chained')).toEqual([
    expect.objectContaining({ value: 1 }),
  ]);
});

test('OUT-01 retries a workflow metric after a lost acknowledgement without applying it twice', async ({
  page,
  request,
}) => {
  test.setTimeout(70_000);
  await request.post('/__enable-server-state');
  await request.post('/__drop-next-metric-ack');
  await page.goto('/');
  await status(page);
  await page.locator('#log').click();
  await expect
    .poll(
      async () => {
        const received = (await request
          .get('/__received')
          .then((response) => response.json())) as {
          metricUploads: string[];
        };
        return received.metricUploads.length;
      },
      { timeout: 50_000 },
    )
    .toBe(2);
  const received = (await request
    .get('/__received')
    .then((response) => response.json())) as {
    metricUploads: string[];
    metrics: Array<{ uploadUuid: string; name: string }>;
  };
  expect(received.metricUploads).toHaveLength(2);
  expect(received.metricUploads[1]).toBe(received.metricUploads[0]);
  expect(received.metrics).toHaveLength(1);
  expect(received.metrics[0]).toMatchObject({
    uploadUuid: received.metricUploads[0],
    name: 'server-state-counter',
  });
});

test('OUT-01 retries a workflow histogram sample after a lost acknowledgement without applying it twice', async ({
  page,
  request,
}) => {
  test.setTimeout(70_000);
  await request.post('/__enable-histogram-retry');
  await request.post('/__drop-next-metric-ack');
  await page.goto('/');
  await status(page);
  await page.locator('#log').click();
  await expect
    .poll(
      async () => {
        const received = (await request
          .get('/__received')
          .then((response) => response.json())) as {
          metricUploads: string[];
        };
        return received.metricUploads.length;
      },
      { timeout: 50_000 },
    )
    .toBe(2);
  const received = (await request
    .get('/__received')
    .then((response) => response.json())) as {
    metricUploads: string[];
    metrics: Array<{
      uploadUuid: string;
      name: string;
      kind: string;
      value: number;
    }>;
  };
  expect(received.metricUploads).toHaveLength(2);
  expect(received.metricUploads[1]).toBe(received.metricUploads[0]);
  expect(received.metrics).toEqual([
    {
      uploadUuid: received.metricUploads[0],
      name: 'server-histogram-retry',
      tags: {},
      kind: 'inlineHistogramValues',
      value: 42,
    },
  ]);
});

test('LOG-07 removes and regex-scrubs configured fields before simulator upload', async ({
  page,
  request,
}) => {
  await page.goto('/');
  await status(page);
  await page.getByRole('button', { name: 'Log filtered event' }).click();
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();
  await expect
    .poll(async () => {
      const received = (await request
        .get('/__received')
        .then((response) => response.json())) as {
        logs: Array<{
          message: string;
          fields: string[];
          stringFields: Record<string, string>;
        }>;
      };
      return received.logs.find((log) => log.message === 'filter-trigger');
    })
    .toMatchObject({
      message: 'filter-trigger',
      fields: expect.arrayContaining(['public']),
    });
  const received = (await request
    .get('/__received')
    .then((response) => response.json())) as {
    logs: Array<{
      message: string;
      fields: string[];
      stringFields: Record<string, string>;
    }>;
  };
  expect(
    received.logs.find((log) => log.message === 'filter-trigger')?.fields,
  ).not.toContain('secret');
  expect(
    received.logs.find((log) => log.message === 'filter-trigger')?.stringFields
      .public,
  ).toBe('<removed> visible');
});

test('BUF-02 server buffer byte limit bounds historical capture', async ({
  page,
  request,
}) => {
  await request.post('/__enable-buffer-limit');
  await page.goto('/');
  await status(page);
  for (let index = 0; index < 20; index += 1)
    await page.locator('#log').click();
  await page.locator('#trigger').click();
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        logs: Array<{ message: string }>;
      };
      return result.logs.filter((log) => log.message === 'trigger').length;
    })
    .toBe(1);
  const result = (await (await request.get('/__received')).json()) as {
    logs: Array<{ message: string }>;
  };
  const retainedCount = result.logs.filter(
    (log) => log.message === 'retained',
  ).length;
  expect(retainedCount).toBeGreaterThan(0);
  expect(retainedCount).toBeLessThan(20);
});

test('OUT-02 emits a queryable Sankey path and path-tagged counter', async ({
  page,
  request,
}) => {
  await page.goto('/');
  await status(page);
  await page.getByRole('button', { name: 'Start Sankey path' }).click();
  await page.getByRole('button', { name: 'Complete Sankey path' }).click();
  await expect
    .poll(async () => {
      const result = (await request
        .get('/__received')
        .then((response) => response.json())) as {
        sankeyPaths: Array<{
          diagramId: string;
          pathId: string;
          nodes: string[];
        }>;
        metrics: Array<{ name: string; tags: Record<string, string> }>;
      };
      const path = result.sankeyPaths.find(
        (item) => item.diagramId === 'browser_journey',
      );
      const metric = result.metrics.find(
        (item) => item.name === 'browser_journey',
      );
      return (
        path?.nodes.join(',') === 'start,done' &&
        metric?.tags._path_id === path.pathId
      );
    })
    .toBe(true);
});

test('OUT-02 retries a lost Sankey acknowledgement with one server-side path', async ({
  page,
  request,
}) => {
  test.setTimeout(70_000);
  await page.goto('/');
  await status(page);
  await request.post('/__drop-next-sankey-ack');
  await page.getByRole('button', { name: 'Start Sankey path' }).click();
  await page.getByRole('button', { name: 'Complete Sankey path' }).click();

  await expect
    .poll(
      async () => {
        const received = (await request
          .get('/__received')
          .then((response) => response.json())) as {
          sankeyIntents: unknown[];
        };
        return received.sankeyIntents.length;
      },
      { timeout: 50_000 },
    )
    .toBe(2);
  // The simulator stores one path per diagram/path ID and asks the client to
  // drop its acknowledged retry. Both intents must retain the same upload ID.
  const received = (await request
    .get('/__received')
    .then((response) => response.json())) as {
    sankeyPaths: Array<{
      uploadUuid: string;
      diagramId: string;
      pathId: string;
      nodes: string[];
    }>;
    sankeyIntents: Array<{ id: string; diagramId: string; pathId: string }>;
  };
  expect(received.sankeyIntents).toHaveLength(2);
  expect(received.sankeyIntents[1]).toEqual(received.sankeyIntents[0]);
  expect(received.sankeyPaths).toHaveLength(1);
  expect(received.sankeyPaths[0]).toMatchObject({
    uploadUuid: received.sankeyIntents[0].id,
    pathId: received.sankeyIntents[0].pathId,
    nodes: ['start', 'done'],
  });
});

test('SESS-06/SESS-07 new tabs get distinct sessions and an opener can establish parentage', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const parent = await status(page);
  const [newTab] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('link', { name: 'Open a new tab' }).click(),
  ]);
  const child = await status(newTab);
  expect(child.sessionId).not.toBe(parent.sessionId);
  expect(child.tabId).not.toBe(parent.tabId);
  expect(child.parentSessionId).toBeUndefined();
  await newTab.close();

  const [openerTab] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('link', { name: 'Open with opener' }).click(),
  ]);
  const linked = await status(openerTab);
  expect(linked.sessionId).not.toBe(parent.sessionId);
  expect(linked.parentSessionId).toBe(parent.sessionId);
  await openerTab.close();
});

test('ID-01 installation identity survives reload and is shared across tabs', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const first = await status(page);
  expect(first.installationId).toBeTruthy();

  await page.reload();
  const reloaded = await status(page);
  expect(reloaded.installationId).toBe(first.installationId);

  const secondTab = await context.newPage();
  try {
    await secondTab.goto('/?page=installation-peer');
    const peer = await status(secondTab);
    expect(peer.installationId).toBe(first.installationId);
    expect(peer.tabId).not.toBe(reloaded.tabId);
    expect(peer.sessionId).not.toBe(reloaded.sessionId);
  } finally {
    await secondTab.close();
  }
});

test('SESS-06 reload and same-tab navigation use conservative continuity', async ({
  page,
}) => {
  await page.goto('/');
  const original = await status(page);
  const hasNavigationHistory = await page.evaluate(() => {
    const nav = (
      window as Window & {
        navigation?: { entries?: () => unknown[] };
      }
    ).navigation;
    return Boolean(nav && typeof nav.entries === 'function');
  });
  await page.reload();
  const reloaded = await status(page);
  if (hasNavigationHistory) expect(reloaded.sessionId).toBe(original.sessionId);
  else expect(reloaded.sessionId).not.toBe(original.sessionId);
  await page.getByRole('link', { name: 'Navigate in this tab' }).click();
  const navigated = await status(page);
  if (hasNavigationHistory)
    expect(navigated.sessionId).toBe(reloaded.sessionId);
  else expect(navigated.sessionId).not.toBe(reloaded.sessionId);
  await page.goBack();
  await page.locator('#refresh').click();
  const restored = await status(page);
  expect(restored.tabId).toBeTruthy();
  expect(restored.sessionId).toBeTruthy();
  if (hasNavigationHistory) {
    expect(restored.tabId).toBe(original.tabId);
    expect(restored.sessionId).toBe(original.sessionId);
  }
  await page.goForward();
  await page.locator('#refresh').click();
  const forward = await status(page);
  expect(forward.tabId).toBeTruthy();
  expect(forward.sessionId).toBeTruthy();
  if (hasNavigationHistory) {
    expect(forward.tabId).toBe(original.tabId);
    expect(forward.sessionId).toBe(original.sessionId);
  }
});

test('SESS-06 copied session storage does not assign a second tab the first tab identity', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const original = await status(page);
  const copiedStorage = await page.evaluate(() =>
    Object.entries(sessionStorage).map(([key, value]) => [key, value]),
  );
  const duplicate = await context.newPage();
  await duplicate.addInitScript((entries) => {
    for (const [key, value] of entries) sessionStorage.setItem(key, value);
  }, copiedStorage);
  await duplicate.goto('/?page=duplicate');
  const other = await status(duplicate);
  expect(other.tabId).not.toBe(original.tabId);
  expect(other.sessionId).not.toBe(original.sessionId);
  await duplicate.close();
});

test('ID-03/ID-04 state written before configuration follows only proven tab continuity', async ({
  page,
  context,
}) => {
  await page.goto('/blank');
  const first = await page.evaluate(async () => {
    const { initialize } = await import('/sdk.js');
    const sdk = await initialize({
      appId: 'preconfig-state-browser',
      endpoint: location.origin,
      apiKey: 'test-key',
    });
    await sdk.setFeatureFlagExposure('checkout', 'enabled');
    await sdk.setApplicationState('cart_count', 3);
    return { tabId: sdk.tabId, sessionId: sdk.sessionId };
  });
  const copiedStorage = await page.evaluate(() =>
    Object.entries(sessionStorage).map(([key, value]) => [key, value]),
  );
  const hasNavigationHistory = await page.evaluate(() => {
    const nav = (
      window as Window & { navigation?: { entries?: () => unknown[] } }
    ).navigation;
    return Boolean(nav && typeof nav.entries === 'function');
  });
  await page.reload();
  const reloaded = await page.evaluate(async () => {
    const { initialize } = await import('/sdk.js');
    const sdk = await initialize({
      appId: 'preconfig-state-browser',
      endpoint: location.origin,
      apiKey: 'test-key',
    });
    sdk.configurePreviewWorkflows([
      {
        id: 'state-after-navigation',
        execution: 'exclusive',
        states: [
          {
            id: 'start',
            transitions: [
              {
                to: 'done',
                matcher: {
                  type: 'state',
                  scope: 1,
                  key: 'checkout',
                  predicate: { op: 'equals', value: 'enabled' },
                },
                actions: [
                  { type: 'metric', name: 'recovered-state', value: 1 },
                ],
              },
            ],
          },
          { id: 'done', transitions: [] },
        ],
      },
    ]);
    await sdk.log('info', 'after-reload');
    const metric = await sdk.claimMetric();
    return {
      tabId: sdk.tabId,
      checkout: sdk.workflows.getState(1, 'checkout'),
      cartCount: sdk.workflows.getState(2, 'cart_count'),
      metricName: metric?.name,
    };
  });
  if (hasNavigationHistory) {
    expect(reloaded.tabId).toBe(first.tabId);
    expect(reloaded.checkout).toBe('enabled');
    expect(reloaded.cartCount).toBe('3');
    expect(reloaded.metricName).toBe('recovered-state');
  } else {
    expect(reloaded.tabId).not.toBe(first.tabId);
    expect(reloaded.checkout).toBeUndefined();
    expect(reloaded.cartCount).toBeUndefined();
    expect(reloaded.metricName).toBeUndefined();
  }

  const duplicate = await context.newPage();
  await duplicate.addInitScript((entries) => {
    for (const [key, value] of entries) sessionStorage.setItem(key, value);
  }, copiedStorage);
  await duplicate.goto('/blank');
  const copied = await duplicate.evaluate(async () => {
    const { initialize } = await import('/sdk.js');
    const sdk = await initialize({
      appId: 'preconfig-state-browser',
      endpoint: location.origin,
      apiKey: 'test-key',
    });
    const result = {
      tabId: sdk.tabId,
      checkout: sdk.workflows.getState(1, 'checkout'),
    };
    await sdk.shutdown();
    return result;
  });
  expect(copied.tabId).not.toBe(first.tabId);
  expect(copied.tabId).not.toBe(reloaded.tabId);
  expect(copied.checkout).toBeUndefined();
  await page.evaluate(async () => {
    const { initialize } = await import('/sdk.js');
    const sdk = await initialize({
      appId: 'preconfig-state-browser',
      endpoint: location.origin,
      apiKey: 'test-key',
    });
    await sdk.shutdown();
  });
  await duplicate.close();
});

test('SESS-06/SESS-07 scripted tabs remain independent after source closure', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const parent = await status(page);
  const [opened] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate(() => window.open('/?page=scripted', '_blank')),
  ]);
  const child = await status(opened);
  expect(child.sessionId).not.toBe(parent.sessionId);
  expect(child.parentSessionId).toBe(parent.sessionId);
  await page.close();
  await opened.reload();
  const resumed = await status(opened);
  expect(resumed.sessionId).toBeTruthy();
  expect(resumed.sessionId).not.toBe(parent.sessionId);
  await opened.close();
});

test('SESS-06/SESS-07 window.open with noopener creates an unrelated session', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const original = await status(page);
  const [opened] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate(() => window.open('/?page=noopener', '_blank', 'noopener')),
  ]);
  const child = await status(opened);
  expect(child.tabId).not.toBe(original.tabId);
  expect(child.sessionId).not.toBe(original.sessionId);
  expect(child.parentSessionId).toBeUndefined();
  expect((await status(page)).sessionId).toBe(original.sessionId);
  await opened.close();
});

test('SESS-06 modifier-opened internal links start an independent tab session', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const original = await status(page);
  const [opened] = await Promise.all([
    context.waitForEvent('page'),
    page
      .getByRole('link', { name: 'Navigate in this tab' })
      .click({ modifiers: ['Meta'] }),
  ]);
  const child = await status(opened);
  expect(child.tabId).not.toBe(original.tabId);
  expect(child.sessionId).not.toBe(original.sessionId);
  expect((await status(page)).sessionId).toBe(original.sessionId);
  await opened.close();
});

test('SESS-03 interaction extends the session until the inactivity boundary', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const original = await status(page);
  const baseTime = await page.evaluate(() => {
    const time = Date.now();
    Date.now = () => time;
    window.dispatchEvent(new Event('pointerdown'));
    return time;
  });
  const timeoutMs = 30 * 60_000;
  await page.evaluate(
    (time) => {
      Date.now = () => time;
    },
    baseTime + timeoutMs - 1,
  );
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await expect
    .poll(async () => (await status(page)).retainedLogCommitted)
    .toBe(true);
  expect((await status(page)).sessionId).toBe(original.sessionId);

  await page.evaluate(
    (time) => {
      Date.now = () => time;
    },
    baseTime + 2 * timeoutMs - 1,
  );
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await expect
    .poll(async () => (await status(page)).sessionId)
    .not.toBe(original.sessionId);
  const rotated = await status(page);
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        logs: Array<{ message: string; sessionId: string }>;
      };
      return result.logs;
    })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'retained',
          sessionId: original.sessionId,
        }),
        expect.objectContaining({
          message: 'retained',
          sessionId: rotated.sessionId,
        }),
        expect.objectContaining({
          message: 'trigger',
          sessionId: rotated.sessionId,
        }),
      ]),
    );
});

test('SESS-03 back-forward cache restore refreshes activity before the next interaction', async ({
  page,
}) => {
  await page.goto('/');
  const original = await status(page);
  const timeoutMs = 30 * 60_000;
  // Keep the logical clock and synthetic events in one browser task so a
  // browser focus event cannot land between the clock change and assertion.
  const observed = await page.evaluate((timeout) => {
    let now = Date.now();
    const start = now;
    Date.now = () => now;
    const saved = () => {
      const key = Object.keys(sessionStorage).find((entry) =>
        entry.startsWith('bitdrift-session-'),
      );
      if (!key) throw new Error('missing persisted browser session');
      return JSON.parse(sessionStorage.getItem(key)!) as {
        sessionId: string;
        lastActivityMs: number;
      };
    };
    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(
      new PageTransitionEvent('pagehide', { persisted: true }),
    );
    now = start + timeout - 1;
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    );
    const returned = saved();
    now = start + 2 * timeout - 2;
    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(
      new PageTransitionEvent('pagehide', { persisted: true }),
    );
    const stillActive = saved();
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    );
    now = start + 3 * timeout - 2;
    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(
      new PageTransitionEvent('pagehide', { persisted: true }),
    );
    const rotated = saved();
    return { start, returned, stillActive, rotated };
  }, timeoutMs);
  expect(observed.returned.sessionId).toBe(original.sessionId);
  expect(observed.returned.lastActivityMs).toBe(observed.start + timeoutMs - 1);
  expect(observed.stillActive.sessionId).toBe(original.sessionId);
  expect(observed.rotated.sessionId).not.toBe(original.sessionId);
});

test('SESS-03 same-document hash navigation refreshes activity', async ({
  page,
}) => {
  await page.goto('/');
  const original = await status(page);
  const baseTime = await page.evaluate(() => {
    const time = Date.now();
    Date.now = () => time;
    window.dispatchEvent(new Event('pointerdown'));
    return time;
  });
  const timeoutMs = 30 * 60_000;
  await page.evaluate(
    async (time) => {
      Date.now = () => time;
      const changed = new Promise<void>((resolve) =>
        window.addEventListener('hashchange', () => resolve(), { once: true }),
      );
      location.hash = 'activity';
      await changed;
    },
    baseTime + timeoutMs - 1,
  );
  await page.evaluate(
    (time) => {
      Date.now = () => time;
      (document.querySelector('#refresh') as HTMLButtonElement).click();
    },
    baseTime + 2 * timeoutMs - 2,
  );
  expect((await status(page)).sessionId).toBe(original.sessionId);
  await page.evaluate(
    (time) => {
      Date.now = () => time;
      (document.querySelector('#refresh') as HTMLButtonElement).click();
    },
    baseTime + 2 * timeoutMs - 1,
  );
  expect((await status(page)).sessionId).not.toBe(original.sessionId);
});

test('BUF-06/BUF-04 capture includes two tab sessions with original attribution', async ({
  page,
  context,
  request,
}) => {
  await page.goto('/');
  const first = await status(page);
  const secondPage = await context.newPage();
  await secondPage.goto('/?page=second');
  const second = await status(secondPage);
  expect(second.sessionId).not.toBe(first.sessionId);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await secondPage.getByRole('button', { name: 'Log retained event' }).click();
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        logs: Array<{ message: string; sessionId: string }>;
      };
      return result.logs;
    })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'retained',
          sessionId: first.sessionId,
        }),
        expect.objectContaining({
          message: 'retained',
          sessionId: second.sessionId,
        }),
        expect.objectContaining({
          message: 'trigger',
          sessionId: first.sessionId,
        }),
      ]),
    );
  await secondPage.close();
});

test('BUF-02/NET-03 multi-buffer capture negotiates one counted intent for both tabs', async ({
  page,
  context,
  request,
}) => {
  await request.post('/__enable-multi-buffer');
  await page.goto('/?page=alpha');
  const first = await status(page);
  const secondPage = await context.newPage();
  await secondPage.goto('/?page=beta');
  const second = await status(secondPage);
  expect(first.sessionId).not.toBe(second.sessionId);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await secondPage.getByRole('button', { name: 'Log retained event' }).click();
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();
  await expect
    .poll(async () => {
      const response = await request.get('/__received');
      const body = (await response.json()) as { logs: unknown[] };
      return body.logs.length;
    })
    .toBe(3);
  const received = (await (await request.get('/__received')).json()) as {
    uploads: string[];
    logs: Array<{
      uploadUuid: string;
      message: string;
      sessionId: string;
      stringFields: Record<string, string>;
    }>;
    logIntents: Array<{
      intentUuid: string;
      bufferId: string;
      sessionId: string;
      logCount: number;
      byteCount: number;
      workflowActionIds: string[];
    }>;
  };
  expect(received.uploads).toHaveLength(1);
  expect(received.logIntents).toHaveLength(1);
  expect(received.logIntents[0]).toMatchObject({
    intentUuid: received.uploads[0],
    bufferId: 'demo-alpha',
    sessionId: first.sessionId,
    logCount: 3,
    workflowActionIds: ['demo-flush'],
  });
  expect(received.logIntents[0].byteCount).toBeGreaterThan(0);
  expect(
    received.logs.map((log) => [
      log.message,
      log.sessionId,
      log.stringFields.page,
      log.uploadUuid,
    ]),
  ).toEqual(
    expect.arrayContaining([
      ['retained', first.sessionId, '?page=alpha', received.uploads[0]],
      ['retained', second.sessionId, '?page=beta', received.uploads[0]],
      ['trigger', first.sessionId, '?page=alpha', received.uploads[0]],
    ]),
  );
  await secondPage.close();
});

test('BUF-06 concurrent tab triggers retain distinct uploads and session attribution', async ({
  page,
  context,
  request,
}) => {
  await page.goto('/');
  const first = await status(page);
  const secondPage = await context.newPage();
  await secondPage.goto('/?page=second');
  const second = await status(secondPage);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await secondPage.getByRole('button', { name: 'Log retained event' }).click();
  await Promise.all([
    page.getByRole('button', { name: 'Trigger workflow capture' }).click(),
    secondPage
      .getByRole('button', { name: 'Trigger workflow capture' })
      .click(),
  ]);
  await expect
    .poll(async () => {
      const received = (await (await request.get('/__received')).json()) as {
        uploads: string[];
        logs: Array<{ message: string; sessionId: string }>;
      };
      return {
        uploadCount: received.uploads.length,
        triggerSessions: [
          ...new Set(
            received.logs
              .filter((entry) => entry.message === 'trigger')
              .map((entry) => entry.sessionId),
          ),
        ].sort(),
      };
    })
    .toEqual({
      uploadCount: 2,
      triggerSessions: [first.sessionId, second.sessionId].sort(),
    });
  await secondPage.close();
});

test('BUF-05/NET-04 a capture above the WebSocket frame limit uploads all browser logs', async ({
  page,
  request,
}) => {
  test.setTimeout(45_000);
  const marker = `bulk-${crypto.randomUUID()}`;
  await page.goto(`/?bulk=${marker}`);
  const initial = await status(page);
  await expect
    .poll(
      async () => {
        const received = (await (await request.get('/__received')).json()) as {
          uploads: string[];
          logs: Array<{ message: string; sessionId: string }>;
        };
        const bulk = received.logs.filter((log) =>
          log.message.startsWith(`${marker}-`),
        );
        const triggers = received.logs.filter(
          (log) => log.message === 'trigger',
        );
        return {
          logCount: bulk.length,
          uniqueMessages: new Set(bulk.map((log) => log.message)).size,
          wrongSessions: bulk.filter(
            (log) => log.sessionId !== initial.sessionId,
          ).length,
          triggerCount: triggers.length,
          multipleUploads: received.uploads.length > 1,
        };
      },
      { timeout: 30_000 },
    )
    .toEqual({
      logCount: 40,
      uniqueMessages: 40,
      wrongSessions: 0,
      triggerCount: 1,
      multipleUploads: true,
    });
});

test('ID-01/BUF-06 installation and retained history survive browser restart with a new tab session', async ({
  browserName,
  baseURL,
  request,
}) => {
  test.skip(
    browserName === 'webkit',
    'Playwright 1.46 WebKit persistent-context launcher segfaults before page creation on this host',
  );
  const browserType = { chromium, firefox, webkit }[browserName];
  const profile = await mkdtemp(join(tmpdir(), 'capture-browser-restart-'));
  try {
    const firstContext = await browserType.launchPersistentContext(profile, {
      baseURL,
      headless: true,
      channel: test.info().project.name === 'edge' ? 'msedge' : undefined,
    });
    let original: Status;
    try {
      const firstPage = await firstContext.newPage();
      await firstPage.goto('/?page=before-restart');
      original = await status(firstPage);
      await firstPage
        .getByRole('button', { name: 'Log retained event' })
        .click();
      await expect
        .poll(async () => (await status(firstPage)).retainedLogCommitted)
        .toBe(true);
    } finally {
      await firstContext.close();
    }

    const restartedContext = await browserType.launchPersistentContext(
      profile,
      {
        baseURL,
        headless: true,
        channel: test.info().project.name === 'edge' ? 'msedge' : undefined,
      },
    );
    try {
      const restartedPage = await restartedContext.newPage();
      await restartedPage.goto('/?page=after-restart');
      const resumed = await status(restartedPage);
      expect(resumed.installationId).toBe(original.installationId);
      expect(resumed.tabId).not.toBe(original.tabId);
      expect(resumed.sessionId).not.toBe(original.sessionId);
      await restartedPage
        .getByRole('button', { name: 'Trigger workflow capture' })
        .click();
      await expect
        .poll(async () => {
          const result = (await (await request.get('/__received')).json()) as {
            logs: Array<{
              message: string;
              sessionId: string;
              fields: Record<string, unknown>;
            }>;
          };
          return result.logs;
        })
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              message: 'retained',
              sessionId: original.sessionId,
            }),
            expect.objectContaining({
              message: 'trigger',
              sessionId: resumed.sessionId,
            }),
          ]),
        );
    } finally {
      await restartedContext.close();
    }
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test('NET-01B/BUF-04 remote flush streams two later logs without intent negotiation', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const current = await status(page);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  const command = await request.post('/__remote-flush');
  expect(command.status()).toBe(204);
  const count = async () => {
    const result = (await (await request.get('/__received')).json()) as {
      logs: Array<{ message: string; sessionId: string }>;
      intentCount: number;
    };
    expect(result.intentCount).toBe(0);
    return result.logs.filter(
      (log) =>
        log.message === 'retained' && log.sessionId === current.sessionId,
    ).length;
  };
  await expect.poll(count).toBe(1);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await expect.poll(count).toBe(2);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await expect.poll(count).toBe(3);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await page.waitForTimeout(250);
  expect(await count()).toBe(3);
});

test('BUF-05/NET-03 a suspended offline trigger uploads after pageshow', async ({
  page,
  context,
  request,
}) => {
  await page.goto('/');
  const original = await status(page);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();
  const whileOffline = (await (await request.get('/__received')).json()) as {
    logs: Array<{ message: string }>;
  };
  expect(whileOffline.logs.some((entry) => entry.message === 'trigger')).toBe(
    false,
  );
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await expect
    .poll(
      async () => {
        const result = (await (await request.get('/__received')).json()) as {
          logs: Array<{ message: string; sessionId: string }>;
        };
        return result.logs.filter(
          (entry) =>
            entry.message === 'trigger' &&
            entry.sessionId === original.sessionId,
        ).length;
      },
      { timeout: 15_000 },
    )
    .toBe(1);
});

test('WF-06 reconciles an elapsed workflow timeout on the first log after pageshow', async ({
  page,
  request,
}) => {
  await request.post('/__enable-timeout-workflow');
  await page.goto('/');
  const original = await status(page);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  const timeoutMetrics = async () => {
    const received = (await (await request.get('/__received')).json()) as {
      metrics: Array<{ name: string }>;
    };
    return received.metrics.filter(
      (metric) => metric.name === 'suspended-timeout-counter',
    ).length;
  };
  expect(await timeoutMetrics()).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.waitForTimeout(450);
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  expect(await timeoutMetrics()).toBe(0);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await expect.poll(timeoutMetrics).toBe(1);
  await page.getByRole('button', { name: 'Refresh simulator result' }).click();
  expect((await status(page)).sessionId).toBe(original.sessionId);
  await page.getByRole('button', { name: 'Log retained event' }).click();
  expect(await timeoutMetrics()).toBe(1);
});

test('BUF-05/NET-02 a network-offline trigger uploads after reconnection', async ({
  page,
  context,
  request,
}) => {
  await page.goto('/');
  const original = await status(page);
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();
  const whileOffline = (await (await request.get('/__received')).json()) as {
    logs: Array<{ message: string }>;
  };
  expect(whileOffline.logs.some((entry) => entry.message === 'trigger')).toBe(
    false,
  );
  await context.setOffline(false);
  await expect
    .poll(
      async () => {
        const result = (await (await request.get('/__received')).json()) as {
          logs: Array<{ message: string; sessionId: string }>;
        };
        return result.logs.filter(
          (entry) =>
            entry.message === 'trigger' &&
            entry.sessionId === original.sessionId,
        ).length;
      },
      { timeout: 15_000 },
    )
    .toBe(1);
});

test('NET-02 an idle tab suspends its socket offline and reconnects online', async ({
  page,
  context,
  request,
}) => {
  const connections = async () => {
    const result = (await (await request.get('/__received')).json()) as {
      activeConnections: number;
    };
    return result.activeConnections;
  };
  await page.goto('/');
  const original = await status(page);
  await expect.poll(connections).toBe(1);
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  // Firefox may update navigator.onLine without dispatching an offline event.
  // In that case the SDK reconciles connectivity on its ten-second upload tick.
  await expect.poll(connections, { timeout: 15_000 }).toBe(0);
  await context.setOffline(false);
  await expect.poll(connections, { timeout: 5_000 }).toBe(1);
  expect((await status(page)).sessionId).toBe(original.sessionId);
});

test('BUF-05 another tab recovers an abandoned upload with the same ID', async ({
  page,
  context,
  request,
}) => {
  await page.goto('/');
  const original = await status(page);
  await request.post('/__drop-next-ack');
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();
  await expect
    .poll(async () => {
      const received = (await (await request.get('/__received')).json()) as {
        uploads: string[];
      };
      return received.uploads.length;
    })
    .toBe(1);
  await page.close();

  const recoveryTab = await context.newPage();
  await recoveryTab.addInitScript(() => {
    const openedAt = Date.now();
    Date.now = () => openedAt + 31_000;
  });
  await recoveryTab.goto('/?page=recovery');
  const resumed = await status(recoveryTab);
  expect(resumed.sessionId).not.toBe(original.sessionId);
  await expect
    .poll(async () => {
      const received = (await (await request.get('/__received')).json()) as {
        intentCount: number;
      };
      return received.intentCount;
    })
    .toBe(2);
  const received = (await (await request.get('/__received')).json()) as {
    uploads: string[];
    logs: Array<{ uploadUuid: string; message: string; sessionId: string }>;
  };
  expect(received.uploads).toHaveLength(1);
  expect(received.logs.filter((entry) => entry.message === 'trigger')).toEqual([
    expect.objectContaining({
      uploadUuid: received.uploads[0],
      sessionId: original.sessionId,
    }),
  ]);
  await recoveryTab.close();
});

test('BUF-05 retries a pending capture once after browser restart and lost ACK', async ({
  browserName,
  baseURL,
  request,
}) => {
  test.skip(
    browserName === 'webkit',
    'Playwright 1.46 WebKit persistent-context launcher segfaults before page creation on this host',
  );
  const browserType = { chromium, firefox, webkit }[browserName];
  const profile = await mkdtemp(join(tmpdir(), 'capture-pending-restart-'));
  const options = {
    baseURL,
    headless: true,
    channel: test.info().project.name === 'edge' ? 'msedge' : undefined,
  };
  const received = async () =>
    (await (await request.get('/__received')).json()) as {
      logUploadAttempts: string[];
      uploads: string[];
      logs: Array<{
        uploadUuid: string;
        message: string;
        sessionId: string;
        stringFields: Record<string, string>;
      }>;
    };
  try {
    const first = await browserType.launchPersistentContext(profile, options);
    let original: Status;
    let uploadId: string;
    try {
      const page = await first.newPage();
      await page.goto('/');
      original = await status(page);
      expect(original.sdkStatus?.persistence).toBe('indexeddb');
      await request.post('/__drop-next-ack');
      await page
        .getByRole('button', { name: 'Trigger workflow capture' })
        .click();
      await expect
        .poll(async () => (await received()).logUploadAttempts.length)
        .toBe(1);
      [uploadId] = (await received()).logUploadAttempts;
    } finally {
      await first.close();
    }

    const restarted = await browserType.launchPersistentContext(
      profile,
      options,
    );
    try {
      const page = await restarted.newPage();
      await page.addInitScript(() => {
        const now = Date.now.bind(Date);
        // Move past the dead document's 30-second claim lease.
        Date.now = () => now() + 31_000;
      });
      await page.goto('/?page=after-pending-restart');
      const resumed = await status(page);
      expect(resumed.installationId).toBe(original.installationId);
      expect(resumed.tabId).not.toBe(original.tabId);
      expect(resumed.sessionId).not.toBe(original.sessionId);
      await expect
        .poll(async () => (await received()).logUploadAttempts)
        .toEqual([uploadId, uploadId]);
      const { uploads, logs } = await received();
      expect(uploads).toEqual([uploadId]);
      expect(logs).toEqual([
        expect.objectContaining({
          uploadUuid: uploadId,
          message: 'trigger',
          sessionId: original.sessionId,
          stringFields: expect.objectContaining({
            _bd_browser_tab_id: original.tabId,
          }),
        }),
      ]);
    } finally {
      await restarted.close();
    }
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test('BUF-05 IndexedDB failure falls back to bounded document memory', async ({
  page,
  request,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', {
      value: {
        open: () => {
          throw new Error('test IndexedDB failure');
        },
      },
    });
  });
  await page.goto('/');
  const fallback = await status(page);
  expect(fallback.sdkStatus?.persistence).toBe('memory');
  expect(fallback.sdkStatus?.diagnosticCounts.indexeddb_unavailable).toBe(1);
  expect(fallback.diagnostics).toEqual(
    expect.arrayContaining([expect.stringContaining('indexeddb_unavailable')]),
  );
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        logs: Array<{ message: string; sessionId: string }>;
      };
      return result.logs.filter(
        (entry) => entry.sessionId === fallback.sessionId,
      );
    })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: 'retained' }),
        expect.objectContaining({ message: 'trigger' }),
      ]),
    );
});

test('BUF-01 a blocked IndexedDB upgrade falls back without hanging initialization', async ({
  page,
  context,
  request,
}) => {
  const appId = 'browser-demo';
  const config = (await (await request.get('/__sdk-config')).json()) as {
    endpoint: string;
  };
  const endpoint = config.endpoint;
  const key = `${appId}|${endpoint}`;
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1)
    hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
  const databaseName = `bitdrift-browser-${appId}-${(hash >>> 0).toString(16)}`;
  const blocker = await context.newPage();
  try {
    await blocker.goto('/__received');
    await blocker.evaluate(async (name) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name, 5);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.onversionchange = () => undefined;
      Object.assign(window, { blockedDatabase: database });
    }, databaseName);
    await page.goto('/');
    await expect
      .poll(async () => (await status(page)).sdkStatus?.persistence)
      .toBe('memory');
    expect(
      (await status(page)).sdkStatus?.diagnosticCounts.indexeddb_unavailable,
    ).toBe(1);
    await page.getByRole('button', { name: 'Log retained event' }).click();
    await page
      .getByRole('button', { name: 'Trigger workflow capture' })
      .click();
    await expect
      .poll(async () => {
        const received = (await request
          .get('/__received')
          .then((response) => response.json())) as {
          logs: Array<{ message: string }>;
        };
        return received.logs.some((log) => log.message === 'retained');
      })
      .toBe(true);
  } finally {
    await blocker.evaluate(() => {
      (
        window as Window & { blockedDatabase?: IDBDatabase }
      ).blockedDatabase?.close();
    });
    await blocker.close();
  }
});

test('INIT-04/INIT-05 sleep retains capture and status reflects reconnect', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const before = await status(page);
  expect(before.sdkStatus?.sdkVersion).toBe('0.0.0-web-preview');
  expect(before.sdkStatus?.persistence).toBe('indexeddb');
  await page.getByRole('button', { name: 'Sleep SDK' }).click();
  await expect
    .poll(async () => (await status(page)).sdkStatus?.sleeping)
    .toBe(true);
  const sleeping = await status(page);
  expect(sleeping.sdkStatus).toMatchObject({
    connection: 'sleeping',
    sleeping: true,
  });
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pageshow'));
  });
  await page.getByRole('button', { name: 'Refresh simulator result' }).click();
  expect((await status(page)).sdkStatus?.connection).toBe('sleeping');
  await page.getByRole('button', { name: 'Log retained event' }).click();
  await expect
    .poll(async () => (await status(page)).retainedLogCommitted)
    .toBe(true);
  await page.getByRole('button', { name: 'Trigger workflow capture' }).click();
  await expect
    .poll(async () => (await status(page)).triggerLogCommitted)
    .toBe(true);
  const whileSleeping = (await (await request.get('/__received')).json()) as {
    logs: Array<{ message: string }>;
  };
  expect(whileSleeping.logs.some((entry) => entry.message === 'trigger')).toBe(
    false,
  );
  await page.getByRole('button', { name: 'Wake SDK' }).click();
  await expect
    .poll(async () => (await status(page)).sdkStatus?.sleeping)
    .toBe(false);
  const awake = await status(page);
  expect(awake.sdkStatus?.sleeping).toBe(false);
  await expect
    .poll(async () => {
      await page
        .getByRole('button', { name: 'Refresh simulator result' })
        .click();
      return (await status(page)).sdkStatus?.connection;
    })
    .toBe('connected');
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        logs: Array<{ message: string; sessionId: string }>;
      };
      return result.logs.filter(
        (entry) => entry.sessionId === before.sessionId,
      );
    })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: 'retained' }),
        expect.objectContaining({ message: 'trigger' }),
      ]),
    );
});

test('INIT-06 shutdown closes the tab connection and prevents resume', async ({
  page,
  request,
}) => {
  await page.goto('/');
  await status(page);
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        activeConnections: number;
      };
      return result.activeConnections;
    })
    .toBe(1);
  await page.getByRole('button', { name: 'Shut down SDK' }).click();
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        activeConnections: number;
      };
      return result.activeConnections;
    })
    .toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await page.waitForTimeout(100);
  const result = (await (await request.get('/__received')).json()) as {
    activeConnections: number;
  };
  expect(result.activeConnections).toBe(0);
});

test('INIT-01/NET-04 repeated initialization keeps one tab connection', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const original = await status(page);
  await expect
    .poll(async () => {
      const received = (await (await request.get('/__received')).json()) as {
        activeConnections: number;
      };
      return received.activeConnections;
    })
    .toBe(1);
  await page.getByRole('button', { name: 'Initialize again' }).click();
  await expect
    .poll(async () => (await status(page)).repeatedInitializeSameInstance)
    .toBe(true);
  const repeated = await status(page);
  expect(repeated.sessionId).toBe(original.sessionId);
  expect(repeated.tabId).toBe(original.tabId);
  expect(repeated).toMatchObject({ repeatedInitializeSameInstance: true });
  const received = (await (await request.get('/__received')).json()) as {
    activeConnections: number;
  };
  expect(received.activeConnections).toBe(1);
});

test('CMD-01 direct command waits for an ACK, retries its stable update, and completes once', async ({
  page,
  request,
}) => {
  await page.goto('/');
  await status(page);
  await request.post('/__drop-next-command-ack');
  const response = await request.post('/__send-command');
  expect(response.ok()).toBe(true);
  const { commandId } = (await response.json()) as { commandId: string };
  await expect
    .poll(
      async () => {
        const result = (await (await request.get('/__received')).json()) as {
          commandUpdates: Array<{
            commandId: string;
            sequence: string;
            outcome: string;
            echo?: string;
          }>;
        };
        return result.commandUpdates.filter(
          (entry) => entry.commandId === commandId,
        );
      },
      { timeout: 10_000 },
    )
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sequence: '1', outcome: 'accepted' }),
        expect.objectContaining({
          sequence: '2',
          outcome: 'completed',
          echo: 'browser-matrix',
        }),
      ]),
    );
  const result = (await (await request.get('/__received')).json()) as {
    commandUpdates: Array<{ commandId: string; sequence: string }>;
  };
  const updates = result.commandUpdates.filter(
    (entry) => entry.commandId === commandId,
  );
  expect(
    updates.filter((entry) => entry.sequence === '1').length,
  ).toBeGreaterThanOrEqual(2);
  expect(updates.filter((entry) => entry.sequence === '2')).toHaveLength(1);
});

test('CMD-01 terminal command updates retry after a lost ACK', async ({
  page,
  request,
}) => {
  await page.goto('/');
  await status(page);
  await request.post('/__drop-next-command-terminal-ack');
  const response = await request.post('/__send-command');
  const { commandId } = (await response.json()) as { commandId: string };
  await expect
    .poll(
      async () => {
        const result = (await (await request.get('/__received')).json()) as {
          commandUpdates: Array<{
            commandId: string;
            sequence: string;
            echo?: string;
          }>;
        };
        return result.commandUpdates.filter(
          (entry) => entry.commandId === commandId && entry.sequence === '2',
        );
      },
      { timeout: 10_000 },
    )
    .toEqual([
      expect.objectContaining({ echo: 'browser-matrix' }),
      expect.objectContaining({ echo: 'browser-matrix' }),
    ]);
  const result = (await (await request.get('/__received')).json()) as {
    commandUpdates: Array<{ commandId: string; sequence: string }>;
  };
  expect(
    result.commandUpdates.filter(
      (entry) => entry.commandId === commandId && entry.sequence === '1',
    ),
  ).toHaveLength(1);
});

test('CMD-01 a proven reload retries the terminal update under the original command owner', async ({
  page,
  request,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Firefox and WebKit conservatively start a new session on full navigation',
  );
  await page.goto('/');
  const before = await status(page);
  await request.post('/__drop-next-command-terminal-ack');
  const response = await request.post('/__send-command');
  const { commandId } = (await response.json()) as { commandId: string };
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        commandUpdates: Array<{ commandId: string; sequence: string }>;
      };
      return result.commandUpdates.filter(
        (entry) => entry.commandId === commandId && entry.sequence === '2',
      ).length;
    })
    .toBe(1);
  await page.reload();
  const after = await status(page);
  expect(after.sessionId).toBe(before.sessionId);
  expect(after.tabId).toBe(before.tabId);
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        commandUpdates: Array<{
          commandId: string;
          sequence: string;
          outcome: string;
          echo?: string;
          validOwner?: boolean;
          connectionId: string;
        }>;
      };
      return result.commandUpdates.filter(
        (entry) => entry.commandId === commandId && entry.sequence === '2',
      ).length;
    })
    .toBeGreaterThanOrEqual(2);
  const result = (await (await request.get('/__received')).json()) as {
    commandUpdates: Array<{
      commandId: string;
      sequence: string;
      outcome: string;
      echo?: string;
      validOwner?: boolean;
      connectionId: string;
    }>;
  };
  const terminal = result.commandUpdates.filter(
    (entry) => entry.commandId === commandId && entry.sequence === '2',
  );
  expect(terminal).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        outcome: 'completed',
        echo: 'browser-matrix',
        validOwner: true,
      }),
    ]),
  );
  expect(terminal.every((entry) => entry.validOwner)).toBe(true);
  expect(
    new Set(terminal.map((entry) => entry.connectionId)).size,
  ).toBeGreaterThanOrEqual(2);
});

test('CMD-02/WF-10 a proven reload cancels an action-only command without reinvoking it', async ({
  page,
  request,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Firefox and WebKit conservatively start a new session on full navigation',
  );
  await page.goto('/');
  const before = await status(page);
  await expect
    .poll(async () => {
      await page.locator('#refresh').click();
      return (await status(page)).sdkStatus?.connection;
    })
    .toBe('connected');
  await page.locator('#command-recovery').click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Number(localStorage.getItem('browser-demo.pending.invocations') ?? '0'),
      ),
    )
    .toBe(1);

  await page.reload();
  const after = await status(page);
  expect(after.tabId).toBe(before.tabId);
  expect(after.sessionId).toBe(before.sessionId);
  expect(
    await page.evaluate(() =>
      Number(localStorage.getItem('browser-demo.pending.invocations') ?? '0'),
    ),
  ).toBe(1);

  await page.locator('#trigger').click();
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        logs: Array<{
          sessionId: string;
          message: string;
          stringFields: Record<string, string>;
        }>;
      };
      return result.logs.filter(
        (log) =>
          log.message === 'Command completed' &&
          log.stringFields._command_cancellation_reason === 'sdk_restart',
      );
    })
    .toEqual([
      expect.objectContaining({
        sessionId: before.sessionId,
        stringFields: expect.objectContaining({
          _result: 'canceled',
          _command_cancellation_reason: 'sdk_restart',
        }),
      }),
    ]);
  expect(
    await page.evaluate(() =>
      Number(localStorage.getItem('browser-demo.pending.invocations') ?? '0'),
    ),
  ).toBe(1);
});

test('CMD-01 a direct command resumes its accepted update after socket reconnection', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const before = await status(page);
  await request.post('/__drop-next-command-ack');
  const response = await request.post('/__send-command');
  const { commandId } = (await response.json()) as { commandId: string };
  await expect
    .poll(async () => {
      const result = (await (await request.get('/__received')).json()) as {
        commandUpdates: Array<{ commandId: string; sequence: string }>;
      };
      return result.commandUpdates.filter(
        (entry) => entry.commandId === commandId && entry.sequence === '1',
      ).length;
    })
    .toBeGreaterThanOrEqual(1);
  await request.post('/__disconnect');
  await expect
    .poll(
      async () => {
        const result = (await (await request.get('/__received')).json()) as {
          commandUpdates: Array<{
            commandId: string;
            sequence: string;
            outcome: string;
          }>;
        };
        return result.commandUpdates.filter(
          (entry) => entry.commandId === commandId,
        );
      },
      { timeout: 10_000 },
    )
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sequence: '1', outcome: 'accepted' }),
        expect.objectContaining({ sequence: '2', outcome: 'completed' }),
      ]),
    );
  await page.getByRole('button', { name: 'Refresh simulator result' }).click();
  const after = await status(page);
  expect(after.sessionId).toBe(before.sessionId);
});
