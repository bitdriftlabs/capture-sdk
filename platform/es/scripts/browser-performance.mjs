import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, firefox, webkit } from '@playwright/test';

const count = Number(process.env.BROWSER_BENCHMARK_LOGS ?? 1000);
const workflow = process.env.BROWSER_BENCHMARK_WORKFLOW === '1';
const filtering = process.env.BROWSER_BENCHMARK_FILTER === '1';
const selectedEngine = process.env.BROWSER_BENCHMARK_ENGINE ?? 'all';
if (!Number.isSafeInteger(count) || count < 1 || count > 100_000)
  throw new Error('BROWSER_BENCHMARK_LOGS must be an integer from 1 to 100000');
if (!['all', 'chromium', 'firefox', 'webkit'].includes(selectedEngine))
  throw new Error('BROWSER_BENCHMARK_ENGINE must be all or a browser engine');

const bundle = await build({
  entryPoints: ['scripts/browser-performance-entry.ts'],
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  write: false,
  logLevel: 'silent',
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`;
const server = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end('<!doctype html><title>Browser Capture benchmark</title>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const results = [];
try {
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
    if (selectedEngine !== 'all' && selectedEngine !== name) continue;
    const browser = await engine.launch({ headless: true });
    let heapTimer = null;
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${port}/`);
      const cdp =
        name === 'chromium' ? await context.newCDPSession(page) : null;
      let heapSampleCount = 0;
      let heapUsedBeforeBytes = null;
      let heapUsedAfterBytes = null;
      let heapUsedPeakSampledBytes = null;
      let heapInFlight;
      const sampleHeap = () => {
        if (!cdp) return Promise.resolve(null);
        if (heapInFlight) return heapInFlight;
        heapInFlight = cdp
          .send('Runtime.getHeapUsage')
          .then(({ usedSize }) => {
            heapSampleCount += 1;
            heapUsedPeakSampledBytes = Math.max(
              heapUsedPeakSampledBytes ?? 0,
              usedSize,
            );
            return usedSize;
          })
          .finally(() => {
            heapInFlight = undefined;
          });
        return heapInFlight;
      };
      heapUsedBeforeBytes = await sampleHeap();
      heapTimer = cdp
        ? setInterval(() => void sampleHeap().catch(() => undefined), 100)
        : null;
      const measurements = await page.evaluate(
        async ({ moduleUrl, count, workflow, filtering }) => {
          const { initialize, configureBenchmarkFilter } = await import(
            moduleUrl
          );
          const storageUsage = async () =>
            (await navigator.storage?.estimate?.())?.usage ?? null;
          const usageBefore = await storageUsage();
          const heapBefore = performance.memory?.usedJSHeapSize ?? null;
          let writeTransactions = 0;
          let logPuts = 0;
          let logPutBytes = 0;
          const originalTransaction = IDBDatabase.prototype.transaction;
          const originalPut = IDBObjectStore.prototype.put;
          IDBDatabase.prototype.transaction = function (...args) {
            if (args[1] === 'readwrite') writeTransactions += 1;
            return originalTransaction.apply(this, args);
          };
          IDBObjectStore.prototype.put = function (...args) {
            if (this.name === 'logs') {
              logPuts += 1;
              logPutBytes += new TextEncoder().encode(
                JSON.stringify(args[0]),
              ).byteLength;
            }
            return originalPut.apply(this, args);
          };
          try {
            const startupAt = performance.now();
            const sdk = await initialize({
              appId: 'browser-benchmark',
              endpoint: location.origin,
              webSocketUrl: null,
              apiKey: 'benchmark-key',
              maxStoredBytes: Math.max(10 * 1024 * 1024, count * 1024),
              maxPendingMetrics: count,
            });
            const startupMs = performance.now() - startupAt;
            const configureAt = performance.now();
            if (filtering) await configureBenchmarkFilter(sdk);
            const configureMs = filtering
              ? performance.now() - configureAt
              : null;
            if (workflow)
              sdk.configurePreviewWorkflows([
                {
                  id: 'benchmark-workflow',
                  execution: 'exclusive',
                  states: [
                    {
                      id: 'start',
                      transitions: [
                        {
                          to: 'end',
                          matcher: {
                            type: 'message',
                            predicate: { op: 'equals', value: 'benchmark' },
                          },
                          actions: [
                            {
                              type: 'metric',
                              kind: 'counter',
                              name: 'benchmark_count',
                              value: 1,
                            },
                          ],
                        },
                      ],
                    },
                    { id: 'end', transitions: [] },
                  ],
                },
              ]);
            const delays = [];
            let lastTick = performance.now();
            const timer = setInterval(() => {
              const now = performance.now();
              delays.push(Math.max(0, now - lastTick - 10));
              lastTick = now;
            }, 10);
            const loggingAt = performance.now();
            for (let index = 0; index < count; index += 1)
              await sdk.log('info', 'benchmark', {
                sequence: index,
                payload: 'x'.repeat(64),
              });
            const loggingMs = performance.now() - loggingAt;
            clearInterval(timer);
            delays.sort((left, right) => left - right);
            const usageAfter = await storageUsage();
            const heapAfter = performance.memory?.usedJSHeapSize ?? null;
            await sdk.shutdown();
            return {
              startupMs,
              configureMs,
              loggingMs,
              logsPerSecond: (count * 1000) / loggingMs,
              eventLoopDelayP99Ms:
                delays[
                  Math.min(delays.length - 1, Math.floor(delays.length * 0.99))
                ] ?? null,
              eventLoopDelayMaxMs: delays.at(-1) ?? null,
              heapBeforeBytes: heapBefore,
              heapAfterBytes: heapAfter,
              storageUsageBeforeBytes: usageBefore,
              storageUsageAfterBytes: usageAfter,
              indexedDbWriteTransactions: writeTransactions,
              indexedDbLogPuts: logPuts,
              indexedDbLogPutBytes: logPutBytes,
            };
          } finally {
            IDBDatabase.prototype.transaction = originalTransaction;
            IDBObjectStore.prototype.put = originalPut;
          }
        },
        { moduleUrl, count, workflow, filtering },
      );
      if (heapTimer) clearInterval(heapTimer);
      heapUsedAfterBytes = await sampleHeap();
      results.push({
        browser: name,
        version: browser.version(),
        ...measurements,
        chromiumJsHeapUsedBeforeBytes: heapUsedBeforeBytes,
        chromiumJsHeapUsedAfterBytes: heapUsedAfterBytes,
        chromiumJsHeapUsedPeakSampledBytes: heapUsedPeakSampledBytes,
        chromiumJsHeapSampleCount: heapSampleCount,
      });
      process.stderr.write(
        `${name}: ${count} logs in ${Math.round(measurements.loggingMs)} ms\n`,
      );
      await context.close();
    } finally {
      if (heapTimer) clearInterval(heapTimer);
      await browser.close();
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log(
  JSON.stringify(
    {
      measuredAt: new Date().toISOString(),
      count,
      workflow,
      filtering,
      bundleBytes: bundle.outputFiles[0].contents.byteLength,
      results,
      caveats: [
        'Sequential await log() throughput with a 64-character payload; not a high-concurrency stress result.',
        'IndexedDB write counts and bytes are API-level log put measurements, not physical disk writes.',
        'JS heap is reported only where the browser exposes performance.memory and is not a peak-memory measure.',
        'Chromium DevTools page-heap samples include the host page and loaded SDK; they exclude native IndexedDB and browser-process memory and may miss transient peaks between 100 ms samples.',
        'Storage estimate may be rounded or include browser-specific overhead.',
        'Filter mode removes the 64-character payload before storage; its write-byte count is therefore not directly comparable with unfiltered mode.',
      ],
    },
    null,
    2,
  ),
);
