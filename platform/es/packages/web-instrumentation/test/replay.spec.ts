// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { randomBytes } from 'node:crypto';
import { inflateSync } from 'fflate';
import { TextEncoder } from 'node:util';
import { EventType, IncrementalSource, type eventWithTime } from '@rrweb/types';
import { record } from '@rrweb/record';
import { sanitizeCss } from '../src/replay-css.js';
import { createReplaySanitizer } from '../src/replay-privacy.js';
import { startReplay, type ReplayLog } from '../src/replay.js';

Object.assign(globalThis, { TextEncoder });
let replay: ReturnType<typeof startReplay>;
let logs: ReplayLog[];

function begin(captureStyles?: boolean, maxPartBytes?: number) {
  logs = [];
  replay = startReplay(
    (log) => logs.push(log),
    () => 'page-1',
    { captureStyles, maxPartBytes },
  );
}

function decode(): eventWithTime[] {
  const batches = new Map<string, string[]>();
  for (const log of logs) {
    const {
      rrweb_sequence: sequence,
      rrweb_part: part,
      rrweb_parts: count,
      rrweb,
    } = log.fields;
    const chunks = batches.get(sequence) ?? [];
    expect(+part).toBe(chunks.length);
    chunks.push(rrweb);
    expect(+count).toBeGreaterThanOrEqual(chunks.length);
    batches.set(sequence, chunks);
  }
  return [...batches.values()].flatMap((parts) => {
    const payload = parts.join('');
    const header = /^deflate:(\d+):/.exec(payload);
    const bytes = Buffer.from(payload.slice(header?.[0].length ?? 0), 'base64');
    const json = header
      ? Buffer.from(inflateSync(bytes)).toString()
      : bytes.toString();
    return JSON.parse(json);
  });
}

afterEach(() => {
  replay?.stop();
  document.body.innerHTML = '';
  history.replaceState(null, '', '/');
});

it('records rrweb meta and full snapshot, masking page content and blocking subtrees', () => {
  history.replaceState(null, '', '/private?token=secret');
  document.body.innerHTML = `<a href="/secret" title="secret" style="background:url(/secret)">secret</a>
  <input value="secret"><textarea>secret</textarea>
  <div data-bitdrift-replay-block><aside>secret</aside></div>
  <div data-redacted><article>secret</article></div>`;
  begin();
  const events = decode();
  expect(events.map((e) => e.type)).toEqual([
    EventType.Meta,
    EventType.FullSnapshot,
  ]);
  expect(JSON.stringify(events)).not.toMatch(/secret|private|aside|article/);
  expect(JSON.stringify(events)).toContain('******');
  expect(logs[0]).toMatchObject({
    type: 'sessionReplay',
    parentSpanId: 'page-1',
    fields: { rrweb_sequence: '0' },
  });
  expect(logs[0].fields).not.toHaveProperty('screen');
});

it('splits a snapshot to fit a smaller log budget without truncation', () => {
  document.body.innerHTML = Array.from(
    { length: 1000 },
    () => '<p id="item-' + randomBytes(32).toString('hex') + '">large</p>',
  ).join('');
  begin(true, 18 * 1024);
  expect(logs.length).toBeGreaterThan(1);
  for (const log of logs) {
    expect(Buffer.byteLength(JSON.stringify(log))).toBeLessThan(32 * 1024);
    expect(log.fields.rrweb_parts).toBe(String(logs.length));
    expect(log.fields.rrweb_recording_id).toBe(
      logs[0].fields.rrweb_recording_id,
    );
  }
  expect(JSON.stringify(decode()).match(/"tagName":"p"/g)).toHaveLength(1000);
});

it('redacts incremental changes, flushes on pagehide and detaches on stop', async () => {
  document.body.innerHTML = '<p>before</p><input>';
  begin();
  document.querySelector('p')!.firstChild!.textContent = 'secret';
  document.querySelector('p')!.setAttribute('title', 'secret');
  document.body.insertAdjacentHTML('beforeend', '<a href="/secret">secret</a>');
  const input = document.querySelector('input')!;
  input.value = 'secret';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  window.dispatchEvent(new Event('pagehide'));
  const events = decode();
  expect(events).toContainEqual(
    expect.objectContaining({
      type: EventType.IncrementalSnapshot,
      data: expect.objectContaining({ source: IncrementalSource.Mutation }),
    }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      data: expect.objectContaining({ source: IncrementalSource.Input }),
    }),
  );
  expect(JSON.stringify(events)).not.toContain('secret');
  expect(logs.at(-1)?.fields.rrweb_sequence).toBe('1');
  expect(logs.at(-1)?.fields.rrweb_baseline).toBe('0');
  replay.stop();
  document.body.textContent = 'after';
  await Promise.resolve();
  replay.flush();
  expect(decode()).toEqual(events);
});

it('prevents overlapping recorders and uses a new ID after restart', () => {
  begin();
  const first = logs[0].fields.rrweb_recording_id;
  expect(() => startReplay(() => {})).toThrow('already running');
  replay.stop();
  replay.stop();
  begin();
  expect(logs[0].fields.rrweb_recording_id).not.toBe(first);
});

it('omits styles when explicitly disabled', () => {
  document.body.innerHTML =
    '<style>.badge{color:red}</style><p class="badge" style="width:5px">hello</p>';
  begin(false);
  expect(JSON.stringify(decode())).not.toMatch(/badge|color|5px|_cssText/);
});

it('flushes pending canvas layout on stop without capturing page styles', () => {
  document.body.innerHTML = `<style>canvas { display: block }</style>
    <canvas style="width:120px;height:60px;background:url(/secret)"></canvas>`;
  begin(false);
  expect(JSON.stringify(decode())).toContain('display:block');
  logs.length = 0;
  document.querySelector('style')!.textContent =
    'canvas { display: inline-block; color: red }';
  replay.stop();
  const changes = JSON.stringify(decode());
  expect(changes).toContain('display:inline-block;width:120px;height:60px');
  expect(changes).not.toMatch(/secret|color|background/);
});

it('keeps media dimensions without capturing page styles, sources or blocked identifiers', () => {
  document.body.innerHTML = `<video style="width:640px;height:360px" poster="/secret"><source src="/secret"></video>
    <img style="width:128px;height:96px" srcset="/secret 2x" alt="secret">
    <canvas width="1200" height="600" style="width:480px;height:240px;padding:4px 8px;border:2px solid;opacity:.5;background:url(/secret)"></canvas>
    <img data-redacted class="secret" style="width:720px;height:400px">
    <div data-redacted><canvas style="width:510px;height:300px"></canvas></div>`;
  begin(false);
  const json = JSON.stringify(decode());
  expect(json).toContain('"width":"640"');
  expect(json).toContain('"height":"360"');
  expect(json).toContain('"width":"128","height":"96"');
  expect(json).toContain('"width":"500","height":"252"');
  expect(json.match(/"style":"[^"]*"/g)).toEqual([
    '"style":"display:inline-block;width:500px;height:252px"',
  ]);
  expect(json).not.toMatch(
    /secret|opacity|background|padding|border|"width":"(720|510)"|"height":"(400|300)"/,
  );
});

it.each(['video', 'img', 'canvas'])(
  'preserves inserted %s sizes across sanitized style changes',
  async (tag) => {
    begin();
    const element = document.createElement(tag);
    element.style.cssText = 'width:320.5px;height:200px;object-fit:cover';
    if (tag !== 'canvas') element.setAttribute('src', '/secret');
    document.body.append(element);
    await new Promise((resolve) => setTimeout(resolve, 10));
    replay.flush();
    const added = JSON.stringify(decode().slice(2));
    expect(added).toContain('width:320.5px!important;height:200px!important');
    expect(added).toContain('object-fit');
    expect(added).not.toContain('secret');

    logs.length = 0;
    element.style.backgroundImage = 'url(/secret)';
    await new Promise((resolve) => setTimeout(resolve, 10));
    replay.flush();
    const edited = JSON.stringify(decode());
    expect(edited).toContain('width:320.5px!important;height:200px!important');
    expect(edited).not.toMatch(/secret|url\(/);
  },
);

it('remeasures border-box media on inline style edits without a resize notification', async () => {
  document.body.innerHTML =
    '<canvas style="box-sizing:border-box;width:300px;height:100px;padding:0 50px"></canvas>';
  begin();
  const canvas = document.querySelector('canvas')!;
  canvas.style.width = '400px';
  canvas.style.padding = '0 100px';
  await new Promise((resolve) => setTimeout(resolve, 10));
  replay.flush();
  const updates = JSON.stringify(decode().slice(2));
  expect(updates).toContain('width:400px!important');
  expect(updates).not.toContain('width:300px!important');
});

it('keeps CSS and layout mutations while masking content, inputs and blocked identifiers', async () => {
  document.body.innerHTML = `<style>.card { color: red; background: url("/secret"); } .card::before {content: "secret"}</style>
    <p id="title" class="card" style="margin:8px;background:url(/secret)">secret</p>
    <input value="secret"><div class="secret" data-redacted>secret</div>`;
  begin();
  const snapshot = JSON.stringify(decode());
  expect(snapshot).toContain('_cssText');
  expect(snapshot).toMatch(/color:\s*red/);
  expect(snapshot).toContain('"class":"card"');
  expect(snapshot).toContain('"id":"title"');
  expect(snapshot).toContain('margin:8px');
  expect(snapshot).toContain('******');
  expect(snapshot).not.toMatch(/secret|url\(/i);
  const element = document.querySelector('p')!;
  element.className = 'changed';
  element.style.padding = '15px';
  element.textContent = 'secret';
  const input = document.querySelector('input')!;
  input.value = 'secret';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  // jsdom omits the sheet owner that rrweb uses to resolve the style node.
  const style = document.querySelector('style')!;
  Object.defineProperty(style.sheet!, 'ownerNode', { value: style });
  style.sheet!.insertRule(
    '.changed {opacity: 0.5; background:url(/secret)}',
    0,
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  replay.flush();
  const updates = JSON.stringify(decode().slice(2));
  expect(updates).toContain('changed');
  expect(updates).toContain('15px');
  expect(updates).toContain('opacity');
  expect(updates).not.toMatch(/secret|url\(/i);
});

it('strips imports, escaped URLs, image sets, fonts, comments and generated content', () => {
  const clean =
    sanitizeCss(String.raw`@import "secret"; @font-face{font-family:secret;src:url(/secret)}
  /* secret */ .item { background:u\72l("/secret"); color:blue; content:"secret"; background-image:image-set("secret" 1x, url(secret) 2x); }`);
  expect(clean).not.toMatch(/secret|@import|@font-face|image-set|url/i);
  expect(clean).toContain('color:blue');
});

it('redacts quoted, bare and escaped attribute operands in raw stylesheet text edits', async () => {
  document.body.innerHTML = '<style>input{color:blue}</style><input>';
  begin();

  document.querySelector('style')!.firstChild!.textContent = String.raw`
    input[value=example-secret][data-token^=\65 scaped][title="quoted-example" i][disabled]{color:red}
  `;
  await new Promise((resolve) => setTimeout(resolve, 10));
  replay.flush();

  const updates = decode().filter(
    (event) =>
      event.type === EventType.IncrementalSnapshot &&
      event.data.source === IncrementalSource.Mutation,
  );
  expect(updates).toContainEqual(
    expect.objectContaining({
      data: expect.objectContaining({
        texts: [
          expect.objectContaining({
            value: expect.stringContaining(
              'input[value=""][data-token^=""][title="" i][disabled]{color:red}',
            ),
          }),
        ],
      }),
    }),
  );
  expect(JSON.stringify(updates)).not.toMatch(
    /example-secret|scaped|quoted-example/,
  );
});

it('compresses a styled snapshot that would exceed the SDK staging budget', () => {
  document.body.innerHTML =
    '<style>' +
    Array.from(
      { length: 18000 },
      (_, i) =>
        '.control-' + i + ' { display: grid; width: 150px; font-weight: 400; }',
    ).join('') +
    '</style><p class="control-1">private</p>';
  begin(true);
  const events = decode();
  const decodedBytes = Buffer.byteLength(JSON.stringify(events));
  const stagedBytes = logs.reduce(
    (total, log) => total + Buffer.byteLength(JSON.stringify(log)),
    0,
  );
  expect(decodedBytes).toBeGreaterThan(1024 * 1024);
  expect(stagedBytes).toBeLessThan(1024 * 1024);
  expect(logs[0].fields.rrweb).toMatch(/^deflate:/);
  expect(JSON.stringify(events)).toContain('.control-17999');
});

it('can take a fresh masked baseline on request', () => {
  document.body.innerHTML = '<p>initial</p>';
  begin(true);
  logs.length = 0;
  document.body.innerHTML =
    '<main><button class="primary">private</button></main>';
  replay.takeSnapshot();

  const events = decode();
  const baseline = events.slice(
    events.findIndex((event) => event.type === EventType.Meta),
  );
  expect(baseline.slice(0, 2).map(({ type }) => type)).toEqual([
    EventType.Meta,
    EventType.FullSnapshot,
  ]);
  expect(JSON.stringify(baseline[1])).toContain('"tagName":"button"');
  expect(JSON.stringify(baseline[1])).toContain('"class":"primary"');
  expect(JSON.stringify(baseline[1])).not.toContain('private');
  expect(logs.at(-1)?.fields).toMatchObject({
    rrweb_sequence: '1',
    rrweb_baseline: '1',
  });
});

it('carries a large styled snapshot in one browser log at the default budget', () => {
  document.body.innerHTML = Array.from(
    { length: 3000 },
    () => '<p id="item-' + randomBytes(32).toString('hex') + '">masked</p>',
  ).join('');
  begin();
  expect(logs).toHaveLength(1);
  expect(logs[0].fields.rrweb.length).toBeGreaterThan(64 * 1024);
  expect(logs[0].fields.rrweb_parts).toBe('1');
  expect(JSON.stringify(decode()).match(/"tagName":"p"/g)).toHaveLength(3000);
});

it('keeps descendant edits and private stylesheet rules out of replay', async () => {
  document.body.innerHTML =
    '<section><span class="visible">Example</span></section>' +
    '<style data-redacted>.ordinary{color:red}</style>' +
    '<style>.public{color:red}</style>';
  begin();

  const region = document.querySelector('section')!;
  region.setAttribute('data-redacted', '');
  region.querySelector('span')!.className = 'private-descendant';
  const [privateStyle, publicStyle] = document.querySelectorAll('style');
  for (const style of [privateStyle, publicStyle]) {
    Object.defineProperty(style.sheet!, 'ownerNode', { value: style });
  }
  privateStyle.sheet!.insertRule('.private-rule{color:blue}', 0);
  publicStyle.sheet!.insertRule('.public-update{color:blue}', 0);

  await new Promise((resolve) => setTimeout(resolve, 10));
  replay.flush();
  const updates = JSON.stringify(decode().slice(2));
  expect(updates).not.toMatch(/private-descendant|private-rule/);
  expect(updates).toContain('public-update');
});

it('prunes former stylesheet adopters while keeping updates blocked for current private adopters', () => {
  const sheet = {} as CSSStyleSheet;
  const replacement = {} as CSSStyleSheet;
  const owners = [document.createElement('div'), document.createElement('div')];
  document.body.append(...owners);
  owners[1].setAttribute('data-redacted', '');
  const roots = owners.map((owner) => {
    const root = owner.attachShadow({ mode: 'open' });
    Object.defineProperty(root, 'adoptedStyleSheets', {
      value: [sheet],
      writable: true,
    });
    return root;
  });
  const nodes = jest
    .spyOn(record.mirror, 'getNode')
    .mockImplementation((id) => owners[id - 1] ?? null);
  try {
    const { sanitize } = createReplaySanitizer(true, jest.fn());
    const adopt = (id: number, styleIds: number[]) =>
      sanitize({
        type: EventType.IncrementalSnapshot,
        timestamp: 1,
        data: { source: IncrementalSource.AdoptedStyleSheet, id, styleIds },
      });
    const update = () =>
      sanitize({
        type: EventType.IncrementalSnapshot,
        timestamp: 2,
        data: {
          source: IncrementalSource.StyleSheetRule,
          styleId: 10,
          adds: [{ rule: '.public{color:blue}', index: 0 }],
        },
      });
    expect(adopt(1, [10])).toBeDefined();
    expect(adopt(2, [10])).toBeUndefined();
    expect(update()).toBeUndefined();

    roots[1].adoptedStyleSheets = [replacement];
    adopt(2, [11]);
    expect(update()).toBeDefined();
    roots[1].adoptedStyleSheets = [sheet];
    adopt(2, [10]);
    expect(update()).toBeUndefined();

    // The installed rrweb version does not emit an event for an empty list.
    roots[1].adoptedStyleSheets = [];
    expect(update()).toBeDefined();
    roots[1].adoptedStyleSheets = [sheet];
    adopt(2, [10]);
    owners[1].remove();
    expect(update()).toBeDefined();
  } finally {
    nodes.mockRestore();
  }
});
