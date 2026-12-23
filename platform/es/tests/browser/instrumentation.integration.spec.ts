// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { expect, test } from '@playwright/test';
import { EventType } from '@rrweb/types';
import { build } from 'esbuild';
import { inflateSync } from 'fflate';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import type { initialize } from '../../packages/browser/src/index.js';
import type { startBrowserInstrumentation } from '../../packages/web-instrumentation/src/browser.js';
import type { registerReplay } from '../../packages/web-instrumentation/src/replay.js';

type Globals = {
  BitdriftCapture: { initialize: typeof initialize };
  BitdriftInstrumentation: {
    startBrowserInstrumentation: typeof startBrowserInstrumentation;
  };
  BitdriftReplay: { registerReplay: typeof registerReplay };
};

const workspace = resolve(__dirname, '../..');
const addonDist = resolve(workspace, 'packages/web-instrumentation/dist');
const sdkDist = resolve(workspace, 'packages/browser/dist');

type UploadedLog = {
  message: string;
  sessionId: string;
  stringFields: Record<string, string>;
};

for (const install of ['script tags', 'npm imports']) {
  test(`captures startup telemetry and rrweb through ${install}`, async ({
    page,
    request,
  }) => {
    await request.post('/__reset');
    const config = await (await request.get('/__sdk-config')).json();
    const itemCount = 150;
    const items = Array.from(
      { length: itemCount },
      () => `<i id="fixture-${randomBytes(24).toString('hex')}"></i>`,
    ).join('');
    await page.route('**/addon-fixture', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><style>.fixture{color:red}</style><main class="fixture"><input value="private-value">private-text${items}</main>`,
      }),
    );
    await page.route('**/startup-request?feature=example', (route) =>
      route.fulfill({ body: 'ok' }),
    );
    await page.goto('/addon-fixture');

    if (install === 'script tags') {
      await page.addScriptTag({
        path: resolve(addonDist, 'instrumentation.global.js'),
      });
      await page.addScriptTag({ path: resolve(sdkDist, 'browser.global.js') });
      await page.addScriptTag({ path: resolve(addonDist, 'replay.global.js') });
    } else {
      const bundled = await build({
        stdin: {
          contents: `
            import { initialize } from '@bitdrift/browser';
            import { startBrowserInstrumentation } from '@bitdrift/web-instrumentation';
            import { registerReplay } from '@bitdrift/web-instrumentation/replay';
            Object.assign(window, {
              BitdriftCapture: { initialize },
              BitdriftInstrumentation: { startBrowserInstrumentation },
              BitdriftReplay: { registerReplay },
            });
          `,
          resolveDir: workspace,
        },
        bundle: true,
        platform: 'browser',
        write: false,
      });
      await page.addScriptTag({ content: bundled.outputFiles[0].text });
    }

    const { session, diagnostics } = await page.evaluate(async (config) => {
      const { BitdriftCapture, BitdriftInstrumentation, BitdriftReplay } =
        window as unknown as Globals;
      const instrumentation =
        BitdriftInstrumentation.startBrowserInstrumentation();
      await fetch('/startup-request?feature=example');
      for (const index of [0, 1, 2]) {
        window.dispatchEvent(
          new ErrorEvent('error', {
            message: `startup-fixture-error-${index}`,
          }),
        );
      }

      const diagnostics: string[] = [];
      const sdk = await BitdriftCapture.initialize({
        ...config,
        appId: 'browser-demo',
        sessionReplay: true,
        maxStagedLogs: 1,
        maxStagedBytes: 4096,
        maxLogBytes: 4096,
        onDiagnostic: (code, detail) =>
          diagnostics.push(`${code} ${detail ?? ''}`),
      });
      await instrumentation.attach(sdk);
      sdk.addField('replay_persistent_context', 'x'.repeat(1024));
      sdk.addFieldProvider(() => ({
        replay_provider_context: '雪"\\'.repeat(128),
      }));
      const unregisterReplay = BitdriftReplay.registerReplay(sdk, {
        getPageSpanId: instrumentation.getPageSpanId,
      });
      document.querySelector('main')!.classList.add('updated');
      const capture = await sdk.capture();
      unregisterReplay();
      await instrumentation.stop();
      return { session: capture.triggerSessionId, diagnostics };
    }, config);

    expect(
      diagnostics.filter((message) =>
        /^(log_too_large|session_replay_capture_failed)\b/.test(message),
      ),
    ).toEqual([]);

    let uploaded: UploadedLog[] = [];
    await expect
      .poll(
        async () => {
          const response = await (await request.get('/__received')).json();
          uploaded = response.logs.filter(
            (log: UploadedLog) => log.sessionId === session,
          );
          const parts = uploaded.filter(
            ({ stringFields }) => stringFields.rrweb_sequence === '0',
          );
          return (
            !!parts.length &&
            parts.length === Number(parts[0].stringFields.rrweb_parts)
          );
        },
        {
          message: `replay baseline upload. SDK diagnostics: ${diagnostics.join(', ')}`,
        },
      )
      .toBe(true);

    const requests = uploaded.filter(
      ({ message, stringFields }) =>
        message === 'web_networkRequest' &&
        stringFields.url?.endsWith('/startup-request?feature=example'),
    );
    expect(requests).toHaveLength(1);
    const parent = requests[0].stringFields._span_parent_id;
    expect(parent).toBeTruthy();
    const errors = uploaded.filter(
      ({ message, stringFields }) =>
        message === 'web_error' &&
        stringFields.message?.startsWith('startup-fixture-error-'),
    );
    expect(errors.map(({ stringFields }) => stringFields.message)).toEqual([
      'startup-fixture-error-0',
      'startup-fixture-error-1',
      'startup-fixture-error-2',
    ]);
    expect(
      errors.map(({ stringFields }) => stringFields._span_parent_id),
    ).toEqual([parent, parent, parent]);

    // The Timeline reader uses the same capture fields to reconstruct the snapshot.
    const baseline = uploaded
      .map(({ stringFields }) => stringFields)
      .filter(({ rrweb_sequence }) => rrweb_sequence === '0')
      .sort((a, b) => Number(a.rrweb_part) - Number(b.rrweb_part));
    expect(baseline.length).toBeGreaterThan(1);
    expect(baseline.map(({ _span_parent_id }) => _span_parent_id)).toEqual(
      baseline.map(() => parent),
    );
    for (const fields of baseline) {
      expect(fields.replay_persistent_context).toBe('x'.repeat(1024));
      expect(fields.replay_provider_context).toBe('雪"\\'.repeat(128));
    }
    expect(baseline.map(({ rrweb_part }) => Number(rrweb_part))).toEqual(
      baseline.map((_, index) => index),
    );
    const payload = baseline.map(({ rrweb }) => rrweb).join('');
    const header = /^deflate:(\d+):/.exec(payload);
    const bytes = Buffer.from(payload.slice(header?.[0].length ?? 0), 'base64');
    const snapshot = Buffer.from(
      header ? inflateSync(bytes) : bytes,
    ).toString();
    expect(
      JSON.parse(snapshot).map(({ type }: { type: number }) => type),
    ).toEqual([EventType.Meta, EventType.FullSnapshot]);
    expect(snapshot).toContain('color');
    expect(snapshot.match(/"tagName":"i"/g)).toHaveLength(itemCount);
    expect(snapshot).not.toMatch(/private-text|private-value/);
  });
}
