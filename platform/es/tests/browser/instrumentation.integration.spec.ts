// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { expect, test, type Page } from '@playwright/test';
import { EventType, IncrementalSource } from '@rrweb/types';
import { build } from 'esbuild';
import { inflateSync } from 'fflate';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import type { initialize } from '../../packages/browser/src/index.js';
import type { startBrowserInstrumentation } from '../../packages/web-instrumentation/src/browser.js';
import type {
  registerReplay,
  startReplay,
} from '../../packages/web-instrumentation/src/replay.js';

type Globals = {
  BitdriftCapture: { initialize: typeof initialize };
  BitdriftInstrumentation: {
    startBrowserInstrumentation: typeof startBrowserInstrumentation;
  };
  BitdriftReplay: {
    registerReplay: typeof registerReplay;
    startReplay: typeof startReplay;
  };
  rrweb: typeof import('rrweb');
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
        /\/startup-request(?:[?#]|$)/.test(stringFields.url ?? ''),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0].stringFields.url).toMatch(/\/startup-request$/);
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

async function loadReplay(page: Page) {
  await page.addScriptTag({ path: resolve(addonDist, 'replay.global.js') });
  const player = await build({
    entryPoints: ['rrweb'],
    bundle: true,
    globalName: 'rrweb',
    write: false,
  });
  await page.addScriptTag({ content: player.outputFiles[0].text });
}

test('keeps scroll alignment as media resizes without recording images or canvas content', async ({
  page,
}) => {
  await page.setContent(`<!doctype html>
    <style>
      body { margin: 0 }
      video, img { display: block; width: 100%; height: auto !important; transform: scale(.9) }
      canvas { display: block }
      canvas[data-expanded] { width: 600px; height: 200px }
      main { height: 2000px }
    </style>
    <div style="width:900px">
      <video muted loop></video>
      <img alt="private-image">
      <canvas width="1200" height="600"></canvas>
    </div><main></main>`);
  await loadReplay(page);

  const result = await page.evaluate(async (canvasMutation) => {
    const { BitdriftReplay, rrweb } = window as unknown as Globals;
    const video = document.querySelector('video')!;
    const image = document.querySelector('img')!;
    const canvas = document.querySelector('canvas')!;
    const context = canvas.getContext('2d')!;
    context.fillRect(0, 0, 30, 30);
    const frame = () => new Promise(requestAnimationFrame);
    const batches: string[] = [];
    const recording = BitdriftReplay.startReplay((log) =>
      batches.push(atob(log.fields.rrweb)),
    );
    await frame();
    image.src =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="2700" height="1500"/>',
      );
    await image.decode();
    video.poster = image.src;
    // This attribute is stripped on replay, so CSS alone cannot size the canvas.
    canvas.setAttribute('data-expanded', '');
    context.fillText('private-drawing', 50, 50);
    for (let i = 0; i < 60 && video.offsetHeight !== 500; i++) await frame();
    await frame();
    window.scrollTo(0, 1100);
    await frame();
    await frame();
    recording.stop();
    const events = batches.flatMap((batch) => JSON.parse(batch));
    const layout = (doc: Document) => ({
      top: doc.querySelector('main')!.getBoundingClientRect().top,
      sizes: Array.from(
        doc.querySelectorAll<HTMLElement>('video,img,canvas'),
        (el) => [el.offsetWidth, el.offsetHeight],
      ),
    });
    const live = layout(document);
    const replay = new rrweb.Replayer(events);
    replay.pause(events[events.length - 1].timestamp - events[0].timestamp + 1);
    await frame();
    const playback = layout(replay.iframe.contentDocument!);
    replay.destroy();
    return {
      live,
      playback,
      hasMedia: batches.some((batch) =>
        /data:image|rr_dataURL|private-image|private-drawing/.test(batch),
      ),
      hasCanvasCommands: events.some(
        (event) => event.data?.source === canvasMutation,
      ),
    };
  }, IncrementalSource.CanvasMutation);
  expect(result.live).toEqual({
    top: 100,
    sizes: [
      [900, 500],
      [900, 500],
      [600, 200],
    ],
  });
  expect(result.playback).toEqual(result.live);
  expect(result.hasMedia).toBe(false);
  expect(result.hasCanvasCommands).toBe(false);
});

test('preserves border-box and flex media sizes in replay', async ({
  page,
}) => {
  await page.setContent(`<!doctype html>
    <style>
      .padded canvas { box-sizing: border-box; width: 300px; padding: 0 50px }
      .padded.expanded canvas { width: 400px; padding: 0 100px }
      .row { display: flex; width: 300px }
      .row > * { min-width: 0; width: 300px }
      .row canvas { width: 600px }
    </style>
    <div class="padded"><canvas></canvas></div>
    <div class="row"><canvas></canvas><div></div></div>`);
  await loadReplay(page);
  const result = await page.evaluate(async () => {
    const { BitdriftReplay, rrweb } = window as unknown as Globals;
    const widths = (doc: Document) =>
      Array.from(
        doc.querySelectorAll('canvas'),
        (canvas) => canvas.offsetWidth,
      );
    const frame = () => new Promise(requestAnimationFrame);
    const batches: string[] = [];
    const recording = BitdriftReplay.startReplay((log) =>
      batches.push(atob(log.fields.rrweb)),
    );
    await frame();
    await frame();
    // The content stays 200px wide. Only the border box grows.
    document.querySelector('.padded')!.classList.add('expanded');
    await frame();
    await frame();
    recording.stop();
    const live = widths(document);
    const events = batches.flatMap((batch) => JSON.parse(batch));
    const replay = new rrweb.Replayer(events);
    replay.pause(events[events.length - 1].timestamp - events[0].timestamp + 1);
    await frame();
    const playback = widths(replay.iframe.contentDocument!);
    replay.destroy();
    return { live, playback };
  });
  expect(result.live).toEqual([400, 200]);
  expect(result.playback).toEqual(result.live);
});

for (const captureStyles of [true, false]) {
  test(`keeps canvas layout across class and ID changes with captureStyles=${captureStyles}`, async ({
    page,
  }) => {
    await page.setContent(`<!doctype html>
      <style>
        .stacked, #stacked, [data-expanded] canvas { display: block }
        [data-frame] { padding: 5px 10px; border: 2px solid }
        [data-expanded] .extra { display: none }
      </style>
      <canvas width="240" height="120" style="opacity:.5;background:url(/private.png)"></canvas>
      <canvas id="stacked" width="180" height="90"></canvas>
      <canvas data-frame width="400" height="200" style="width:100px;height:50px"></canvas>
      <section>
        <canvas width="150" height="75"></canvas>
        <canvas class="extra"></canvas>
      </section>
      <canvas style="box-sizing:border-box;width:120px;height:60px;padding:5px;border:2px solid"></canvas>
      <main></main>`);
    await loadReplay(page);
    const result = await page.evaluate(async (captureStyles) => {
      const { BitdriftReplay, rrweb } = window as unknown as Globals;
      const frame = () => new Promise(requestAnimationFrame);
      const layout = (doc: Document) => ({
        sizes: Array.from(doc.querySelectorAll('canvas'), (canvas) => [
          canvas.offsetWidth,
          canvas.offsetHeight,
        ]),
        top: doc.querySelector('main')!.getBoundingClientRect().top,
      });
      const [first, second] = document.querySelectorAll('canvas');
      const batches: string[] = [];
      const recording = BitdriftReplay.startReplay(
        (log) => batches.push(atob(log.fields.rrweb)),
        undefined,
        { captureStyles },
      );
      await frame();
      await frame();
      // Switch the two display modes without changing either canvas's dimensions.
      first.className = 'stacked';
      second.removeAttribute('id');
      // A parent can change the layout without a canvas mutation or resize.
      document.querySelector('section')!.setAttribute('data-expanded', '');
      await frame();
      await frame();
      recording.stop();
      const live = layout(document);
      const events = batches.flatMap((batch) => JSON.parse(batch));
      const replay = new rrweb.Replayer(events);
      replay.pause(
        events[events.length - 1].timestamp - events[0].timestamp + 1,
      );
      await frame();
      const doc = replay.iframe.contentDocument!;
      const playback = layout(doc);
      const displays = Array.from(
        doc.querySelectorAll('canvas'),
        (canvas) => doc.defaultView!.getComputedStyle(canvas).display,
      );
      const opacity = doc.querySelector('canvas')!.style.opacity;
      replay.destroy();
      return { live, playback, displays, opacity, batches };
    }, captureStyles);
    expect(result.playback).toEqual(result.live);
    expect(result.displays).toEqual([
      'block',
      'inline-block',
      'inline-block',
      'block',
      'none',
      'inline-block',
    ]);
    expect(result.opacity).toBe(captureStyles ? '0.5' : '');
    expect(result.batches.join('')).not.toContain('private.png');
    if (!captureStyles)
      expect(result.batches.join('')).not.toMatch(
        /stacked|expanded|opacity|background|padding|border/,
      );
  });
}

for (const edit of ['rule', 'declaration', 'text', 'replace', 'remove']) {
  test(`refreshes fixed-size canvas flow after a stylesheet edit (${edit})`, async ({
    page,
  }) => {
    await page.setContent(`<!doctype html>
      <style>canvas { display: block }</style>
      <canvas width="120" height="60"></canvas>
      <canvas width="120" height="60"></canvas>
      <main></main>`);
    await loadReplay(page);
    const result = await page.evaluate(async (edit) => {
      const { BitdriftReplay, rrweb } = window as unknown as Globals;
      const frame = () => new Promise(requestAnimationFrame);
      const top = (doc: Document) =>
        doc.querySelector('main')!.getBoundingClientRect().top;
      const style = document.querySelector('style')!;
      const batches: string[] = [];
      const recording = BitdriftReplay.startReplay((log) =>
        batches.push(atob(log.fields.rrweb)),
      );
      await frame();
      await frame();
      const initial = top(document);
      const css = 'canvas { display: inline-block }';
      switch (edit) {
        case 'rule':
          style.sheet!.insertRule(css, 1);
          break;
        case 'declaration':
          (style.sheet!.cssRules[0] as CSSStyleRule).style.setProperty(
            'display',
            'inline-block',
          );
          break;
        case 'text':
          style.firstChild!.textContent = css;
          break;
        case 'replace':
          style.textContent = css;
          break;
        case 'remove':
          style.remove();
          break;
      }
      await frame();
      await frame();
      recording.stop();
      const live = top(document);
      const events = batches.flatMap((batch) => JSON.parse(batch));
      const replay = new rrweb.Replayer(events);
      replay.pause(
        events[events.length - 1].timestamp - events[0].timestamp + 1,
      );
      await frame();
      const playback = top(replay.iframe.contentDocument!);
      replay.destroy();
      return { initial, live, playback };
    }, edit);
    expect(result.live).toBeLessThan(result.initial);
    expect(result.playback).toBe(result.live);
  });
}
