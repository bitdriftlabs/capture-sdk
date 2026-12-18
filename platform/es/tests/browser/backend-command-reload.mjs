import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const monorepo = process.env.BROWSER_MONOREPO_DIR
  ? resolve(process.env.BROWSER_MONOREPO_DIR)
  : resolve(here, '../../../../../monorepo');
const demoUrl = process.env.BROWSER_DEMO_URL ?? 'http://127.0.0.1:4177';
const proxyStateUrl =
  process.env.BROWSER_COMMAND_PROXY_STATE_URL ?? 'http://127.0.0.1:4180/state';
const commandKey = 'browser-demo.echo';

function bd(...args) {
  const result = spawnSync('just', ['local-dev::bd', 'command', ...args], {
    cwd: monorepo,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.status !== 0)
    throw new Error(`local bd command failed: ${args[0]}: ${result.stderr}`);
  return result.stdout;
}

async function until(read, predicate, label, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${label}`);
}

const proxyState = () =>
  fetch(proxyStateUrl).then((response) => response.json());
const browser = await chromium.launch();
const page = await browser.newPage();
async function readStatus() {
  await page.locator('#refresh').click();
  try {
    return JSON.parse((await page.locator('#status').textContent()) ?? '{}');
  } catch {
    return {};
  }
}
let registered = false;
try {
  if (bd('list', '-ojson').includes(`"${commandKey}"`))
    throw new Error(
      `${commandKey} is already registered; leave its existing state unchanged`,
    );
  await page.goto(demoUrl);
  const first = await until(
    readStatus,
    (value) => value.sdkStatus?.connection === 'connected',
    'browser WebSocket connection',
  );
  bd(
    'register',
    commandKey,
    '--platform',
    'web',
    '--app-id',
    'browser-demo',
    '--argument-definition',
    '{"name":"message","description":"Echo text","type":"STRING","optional":true}',
  );
  registered = true;
  const invoked = JSON.parse(
    bd(
      'invoke',
      commandKey,
      '--device-id',
      first.installationId,
      '--argument',
      'message={"stringData":"backend-reload"}',
      '-ojson',
    ),
  );
  const commandId =
    invoked.device_command?.command_id ??
    invoked.command_id ??
    invoked.commandId;
  if (typeof commandId !== 'string')
    throw new Error(
      `invoke response omitted command ID: ${JSON.stringify(invoked)}`,
    );
  const beforeReload = await until(
    proxyState,
    (value) =>
      value.droppedTerminalAck &&
      value.terminalUpdates.some((update) => update.commandId === commandId),
    'withheld terminal ACK',
  );
  await page.reload();
  const second = await until(
    readStatus,
    (value) => value.sdkStatus?.connection === 'connected',
    'reloaded browser WebSocket connection',
  );
  if (first.tabId !== second.tabId || first.sessionId !== second.sessionId)
    throw new Error('Chromium did not establish same-tab session continuity');
  const afterReload = await until(
    proxyState,
    (value) =>
      new Set(
        value.terminalUpdates
          .filter((update) => update.commandId === commandId)
          .map((update) => update.connectionId),
      ).size >= 2 &&
      value.terminalAcks.filter((ack) => ack.commandId === commandId).length >=
        2,
    'terminal retry on the new connection',
  );
  const status = await until(
    () => Promise.resolve(JSON.parse(bd('status', commandId, '-ojson'))),
    (value) =>
      value.succeeded?.context?.fields?.echo?.string_data === 'backend-reload',
    'queryable backend command success',
  );
  const owners = afterReload.handshakes.map((handshake) => handshake.owner);
  if (new Set(owners).size !== 1 || afterReload.errors.length)
    throw new Error(
      `proxy owner/error mismatch: ${JSON.stringify(afterReload)}`,
    );
  const evidence = {
    commandId,
    installationId: first.installationId,
    sessionId: first.sessionId,
    handshakes: afterReload.handshakes,
    terminalUpdates: afterReload.terminalUpdates.filter(
      (update) => update.commandId === commandId,
    ),
    terminalAcks: afterReload.terminalAcks.filter(
      (ack) => ack.commandId === commandId,
    ),
    droppedTerminalAck: beforeReload.droppedTerminalAck,
    result: status.succeeded,
  };
  const output = resolve(
    here,
    '../../test-results/backend-command-reload-local.json',
  );
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `Real Loop API command reload retry succeeded. Report saved to ${output}`,
  );
} finally {
  if (registered) bd('unregister', commandKey);
  await page.close();
  await browser.close();
}
