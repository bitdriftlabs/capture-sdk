import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium, firefox, webkit } from '@playwright/test';

const execFileAsync = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), 'capture-browser-tls-'));
const certPath = join(directory, 'cert.pem');
const keyPath = join(directory, 'key.pem');
let server;

async function waitForServer(child) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(
      () => reject(new Error('TLS simulator did not start')),
      15_000,
    );
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      const match = output.match(
        /Browser Capture demo: (https:\/\/127\.0\.0\.1:\d+)/,
      );
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`TLS simulator exited before startup: ${code}`));
    });
  });
}

async function receivedLogs(request, origin) {
  const response = await request.get(`${origin}/__received`);
  if (!response.ok())
    throw new Error(`Simulator returned ${response.status()}`);
  const body = await response.json();
  return body.logs;
}

try {
  await execFileAsync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ]);
  server = spawn(process.execPath, ['tests/browser/server.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: '0',
      BROWSER_TLS_CERT_PATH: certPath,
      BROWSER_TLS_KEY_PATH: keyPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const origin = await waitForServer(server);
  const results = [];
  for (const [name, engine] of [
    ['chromium', chromium],
    ['firefox', firefox],
    ['webkit', webkit],
  ]) {
    process.stdout.write(`TLS smoke: ${name}\n`);
    const browser = await engine.launch({ headless: true });
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const browserErrors = [];
      page.on('console', (message) => {
        if (message.type() === 'error') browserErrors.push(message.text());
      });
      page.on('pageerror', (error) => browserErrors.push(String(error)));
      await context.request.post(`${origin}/__reset`);
      const configuration = await context.request
        .get(`${origin}/__sdk-config`)
        .then((response) => response.json());
      if (
        !configuration.endpoint.startsWith('https://') ||
        !configuration.webSocketUrl.startsWith('wss://')
      )
        throw new Error('TLS simulator did not advertise HTTPS and WSS');
      await page.goto(origin);
      let connected = false;
      const connectionDeadline = Date.now() + 20_000;
      while (Date.now() < connectionDeadline) {
        const state = await context.request
          .get(`${origin}/__received`)
          .then((response) => response.json());
        if (state.activeConnections === 1) {
          connected = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!connected)
        throw new Error(
          `${name} did not connect through WSS; browser errors: ${JSON.stringify(browserErrors)}`,
        );
      await page.locator('#refresh').click();
      await page.waitForFunction(() => {
        try {
          return (
            JSON.parse(document.querySelector('#status')?.textContent ?? '')
              .sdkStatus?.connection === 'connected'
          );
        } catch {
          return false;
        }
      });
      const status = JSON.parse(await page.locator('#status').textContent());
      if (status.sdkStatus?.connection !== 'connected')
        throw new Error(
          `${name} server socket is open but SDK status is ${status.sdkStatus?.connection}`,
        );
      await page.locator('#log').click();
      await page.locator('#trigger').click();
      let logs = [];
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        logs = await receivedLogs(context.request, origin);
        if (
          logs.some((log) => log.message === 'retained') &&
          logs.some((log) => log.message === 'trigger')
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (
        !logs.some((log) => log.message === 'retained') ||
        !logs.some((log) => log.message === 'trigger')
      )
        throw new Error(`${name} did not upload both logs through WSS`);
      results.push({
        engine: name,
        connected: true,
        uploaded: ['retained', 'trigger'],
      });
      await context.close();
    } finally {
      await browser.close();
    }
  }
  process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
} finally {
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM');
    await new Promise((resolve) => server.once('exit', resolve));
  }
  await rm(directory, { recursive: true, force: true });
}
