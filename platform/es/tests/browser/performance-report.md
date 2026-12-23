# Browser SDK performance baseline

Download fresh `performance.json` results from the [browser evidence artifact](README.md#ci-evidence-and-git-baselines). The reference 1,000-log and 10,000-log combined runs remain in Git. CI runs the 1,000-log workload and records measurements without applying a latency threshold.

## Combined workload reference

Rechecked 2026-10-31 at `capture-es` `445f56d` with `BROWSER_BENCHMARK_WORKFLOW=1 BROWSER_BENCHMARK_FILTER=1 node scripts/browser-performance.mjs`. Fresh contexts in Chromium 128, Firefox 128, and WebKit 18 each logged 1,000 sequential events through the configured field filter and generic workflow/counter. The benchmark bundle is 283,597 B, including 471 B of setup beyond the 283,126 B distributable. [Raw results](evidence/performance-current-combined-1k.json) preserve exact browser versions and values.

| Engine       | Startup | Filter config | Logs/s | Main-thread delay P99 / max | IndexedDB writes | Log put bytes | Storage estimate after |
| ------------ | ------: | ------------: | -----: | --------------------------: | ---------------: | ------------: | ---------------------: |
| Chromium 128 |  4.9 ms |        1.7 ms |  1,107 |                0.8 / 0.8 ms |            1,002 |     292,890 B |            1,301,725 B |
| Firefox 128  |   71 ms |         27 ms |    705 |                    6 / 7 ms |            1,002 |     292,890 B |           20,150,656 B |
| WebKit 18    |    7 ms |          4 ms |  1,669 |                    2 / 2 ms |            1,002 |     292,890 B |            1,802,430 B |

Chromium's sampled whole-page JavaScript heap peaked at 7,968,488 B and ended at 6,911,348 B after shutdown; this excludes browser-process and native IndexedDB memory and may miss peaks between 100 ms samples. Write counts and bytes are IndexedDB API calls, not physical writes. The benchmark has no WebSocket and uses sequential `await log()` calls, so it does not establish idle-connection CPU cost, concurrent throughput, or a sustained tail-latency bound. The installed desktop Safari and physical iOS Safari remain separate release checks.

Measured 2026-10-30 with `node scripts/browser-performance.mjs` and `BROWSER_BENCHMARK_WORKFLOW=1 node scripts/browser-performance.mjs` on local Playwright Chromium 128, Firefox 128, and WebKit 18. Each run used a fresh browser context, 1,000 sequential awaited `log()` calls with a 64-character field, IndexedDB persistence, and no WebSocket. The workflow mode evaluated a generic message matcher and committed one counter output per log. [Raw logging results](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-logging.json) and [raw workflow results](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-workflow.json) preserve the measurements. The [bundle-size report](size-report.md) covers minified, gzip, Brotli, and subsystem attribution for the same SDK source.

| Engine       | Mode               | Startup | Logs/s | Main-thread delay P99 / max | IndexedDB writes | Log put bytes | Storage estimate after |
| ------------ | ------------------ | ------: | -----: | --------------------------: | ---------------: | ------------: | ---------------------: |
| Chromium 128 | logging            |  3.9 ms |    250 |                3.2 / 7.8 ms |            1,000 |     347,890 B |              646,755 B |
| Chromium 128 | workflow + counter |  3.8 ms |    147 |                3.7 / 7.8 ms |            1,000 |     347,890 B |              747,705 B |
| Firefox 128  | logging            |   35 ms |    370 |                  11 / 12 ms |            1,000 |     347,890 B |           17,460,208 B |
| Firefox 128  | workflow + counter |   36 ms |    194 |                  11 / 14 ms |            1,000 |     347,890 B |           20,435,212 B |
| WebKit 18    | logging            |    5 ms |    770 |                    1 / 1 ms |            1,000 |     347,890 B |              529,172 B |
| WebKit 18    | workflow + counter |    6 ms |    391 |                    1 / 2 ms |            1,000 |     347,890 B |            1,710,172 B |

The write count and byte total are calls to IndexedDB `readwrite` transactions and encoded `logs.put()` arguments. They are not physical disk-write measurements; workflow outputs and checkpoints also contribute to disk use. `navigator.storage.estimate()` includes browser allocation and rounding, explaining Firefox's much larger figure for the same logical logs. Chromium exposed only a rounded 10 MB `performance.memory` value before and after each run; Firefox and WebKit did not expose JS heap size. This does not establish peak SDK memory or CPU use. Startup measures `initialize()` after the bundle is already loaded, so parse/download costs are represented by the size report, not the startup number. The workflow used a preview configuration, not backend delivery, and the measurements are a baseline rather than a long-running stress or mobile Safari result.

## Current-source filter measurements

After configured field filters were added, the benchmark was repeated with the same 1,000 sequential logs and a full-export bundle of 257,077 B, including 471 B of benchmark setup beyond the [distributable size](size-report.md). The filter mode removes the 64-character `payload` field. [Raw logging](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-logging-current.json), [workflow](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-workflow-current.json), [filter](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-filter.json), and [filter plus workflow](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-filter-workflow.json) results are saved separately.

| Engine       | Mode               | Startup | Filter config | Logs/s | Main-thread delay P99 / max | IndexedDB writes | Log put bytes | Storage estimate after |
| ------------ | ------------------ | ------: | ------------: | -----: | --------------------------: | ---------------: | ------------: | ---------------------: |
| Chromium 128 | logging            |  4.2 ms |             — |    245 |                3.9 / 7.6 ms |            1,000 |     347,890 B |              654,056 B |
| Chromium 128 | filter             |  4.0 ms |        1.7 ms |    213 |               3.5 / 10.4 ms |            1,001 |     292,890 B |              968,208 B |
| Chromium 128 | workflow + counter |  4.6 ms |             — |    139 |                4.6 / 8.5 ms |            1,000 |     369,890 B |              726,795 B |
| Chromium 128 | filter + workflow  |  4.3 ms |        1.9 ms |    146 |                3.3 / 6.1 ms |            1,001 |     292,890 B |              734,594 B |
| Firefox 128  | logging            |   48 ms |             — |    345 |                  10 / 15 ms |            1,000 |     347,890 B |           18,156,488 B |
| Firefox 128  | filter             |   48 ms |         23 ms |    280 |                  15 / 38 ms |            1,001 |     292,890 B |            9,212,440 B |
| Firefox 128  | workflow + counter |   48 ms |             — |    175 |                  10 / 11 ms |            1,000 |     369,890 B |           22,037,835 B |
| Firefox 128  | filter + workflow  |   47 ms |         23 ms |    184 |                  11 / 13 ms |            1,001 |     292,890 B |           19,779,988 B |
| WebKit 18    | logging            |    3 ms |             — |    736 |                    1 / 2 ms |            1,000 |     347,890 B |              548,195 B |
| WebKit 18    | filter             |    5 ms |          5 ms |    628 |                    1 / 1 ms |            1,001 |     292,890 B |              936,401 B |
| WebKit 18    | workflow + counter |    5 ms |             — |    361 |                    2 / 2 ms |            1,000 |     369,890 B |            1,781,195 B |
| WebKit 18    | filter + workflow  |    6 ms |          4 ms |    374 |                    1 / 4 ms |            1,001 |     292,890 B |            1,701,401 B |

Filter mode stores smaller logs, so throughput differences do not isolate filter CPU cost. Config time includes compiling and persisting the filter and adds one readwrite transaction. An earlier filter run saw a 295 ms maximum event-loop delay in Firefox while later runs measured 41 and 38 ms; these single-run numbers do not establish a tail-latency bound. Write bytes are API-level measurements, and peak memory, CPU, long-running stress, and mobile Safari remain unmeasured.

## 10,000-log storage-scaling run

On 2026-10-31, the combined filter plus generic workflow/counter workload was run for 10,000 sequential awaited logs per engine with `BROWSER_BENCHMARK_LOGS=10000 BROWSER_BENCHMARK_WORKFLOW=1 BROWSER_BENCHMARK_FILTER=1 node scripts/browser-performance.mjs`. An initial run using the prior IndexedDB implementation was stopped after several minutes without a completed result. Inspection showed that every workflow commit read all retained logs plus all pending generated, metric, and Sankey outputs. The store now maintains retained-log bytes in the same transaction, peeks at the oldest timestamp, and scans only when retention or the byte bound requires pruning. Output stores use counts and scan only when their entry limit is exceeded. [Raw results](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-stress-10k.json) preserve the measurements after this change.

| Engine       | 10,000 logs | Logs/s | Main-thread delay P99 / max | IndexedDB writes | Log put bytes | Storage estimate after |
| ------------ | ----------: | -----: | --------------------------: | ---------------: | ------------: | ---------------------: |
| Chromium 128 |      51.7 s |    194 |                 1.6 / 10 ms |           10,001 |   2,938,890 B |           17,437,894 B |
| Firefox 128  |      23.3 s |    429 |                 10 / 526 ms |           10,001 |   2,938,890 B |           14,663,764 B |
| WebKit 18    |      14.5 s |    691 |                    1 / 1 ms |           10,001 |   2,938,890 B |           17,800,401 B |

The 10 MiB retained-log budget was not exceeded by the encoded logs; the storage estimate also includes IndexedDB overhead and 10,000 pending counter outputs because this stress run raised `maxPendingMetrics` to the log count. The normal default is 1,000 pending metrics. The Firefox 526 ms maximum delay warrants repeated tail-latency investigation. These are one-pass desktop engine measurements without WebSocket uploads; they do not establish peak memory, CPU, physical write volume, sustained long-running behavior, or mobile Safari performance.

## Checkpoint-retention startup check

After adding independent 128-row age/count limits for tab state and workflow checkpoints, two fresh-context 1,000-log runs measured the current SDK source. [Logging evidence](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-checkpoint-retention.json) and [workflow evidence](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-checkpoint-retention-workflow.json) include browser versions, startup, latency, storage estimates, and API write volumes. The 272,486 B benchmark bundle included the benchmark entry point at that revision; see the [current distributable size](size-report.md).

| Engine       | Mode               | Startup | Logs/s | Main-thread delay P99 / max | IndexedDB writes | Log put bytes |
| ------------ | ------------------ | ------: | -----: | --------------------------: | ---------------: | ------------: |
| Chromium 128 | logging            |  4.6 ms |  3,292 |                0.4 / 0.4 ms |            1,001 |     347,890 B |
| Chromium 128 | workflow + counter |  4.7 ms |  1,109 |                0.6 / 0.6 ms |            1,001 |     369,890 B |
| Firefox 128  | logging            |   62 ms |    930 |                  11 / 11 ms |            1,001 |     347,890 B |
| Firefox 128  | workflow + counter |   63 ms |    765 |                    6 / 6 ms |            1,001 |     369,890 B |
| WebKit 18    | logging            |    6 ms |  2,688 |                    1 / 1 ms |            1,001 |     347,890 B |
| WebKit 18    | workflow + counter |    6 ms |  1,621 |                    1 / 1 ms |            1,001 |     369,890 B |

The extra IndexedDB write transaction is the open-time pruning pass. Each measurement used a fresh profile with no old checkpoints, so it establishes startup overhead for an empty store, not pruning cost for a full one. Throughput and delay are one-run observations and should not be interpreted as an improvement over earlier runs on a different source state. Chromium's `performance.memory` returned the same rounded 10 MB before and after; Firefox and WebKit did not expose it. Peak memory, CPU, and sustained-load bounds remain unmeasured.

## Current-source buffer-limit baseline

After adding per-buffer byte limits at capture selection, fresh-context 1,000-log runs measured the current SDK source in all three desktop engines. The benchmark bundle was 272,956 B including its entry point; the distributable is [272,486 B minified](size-report.md). [Raw logging](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-buffer-limit-logging.json) and [workflow](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-buffer-limit-workflow.json) results include browser versions, heap availability, and storage estimates.

| Engine       | Mode               | Startup | Logs/s | Main-thread delay P99 / max | IndexedDB writes | Log put bytes |
| ------------ | ------------------ | ------: | -----: | --------------------------: | ---------------: | ------------: |
| Chromium 128 | logging            |  4.5 ms |  3,174 |                0.7 / 0.7 ms |            1,001 |     347,890 B |
| Chromium 128 | workflow + counter |  4.7 ms |  1,099 |                0.8 / 0.8 ms |            1,001 |     369,890 B |
| Firefox 128  | logging            |   63 ms |  1,000 |                    6 / 6 ms |            1,001 |     347,890 B |
| Firefox 128  | workflow + counter |   63 ms |    762 |                    5 / 6 ms |            1,001 |     369,890 B |
| WebKit 18    | logging            |    6 ms |  2,604 |                    2 / 2 ms |            1,001 |     347,890 B |
| WebKit 18    | workflow + counter |    8 ms |  1,217 |                    1 / 1 ms |            1,001 |     369,890 B |

These runs exercised logging and a generic workflow without a configured buffer or WebSocket, so they measure source-size/startup and steady logging overhead, not the cost of a large historical capture. The write and heap caveats above still apply; neither physical disk writes nor sustained peak CPU/memory are established.

## 10,000-log tail-latency repeat

On 2026-10-30 (New York time), the current source was measured again with 10,000 sequential logs in fresh contexts. The [workflow repeat](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-repeat-10k.json) and [logging-only run](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-logging-10k.json) preserve exact browser versions, startup, throughput, storage estimates, and API-level write counts. The benchmark bundle was 272,956 B including its entry point; no SDK source changed between these two runs.

| Engine       | Mode               | Logs/s | Main-thread delay P99 / max | IndexedDB writes | Log put bytes |
| ------------ | ------------------ | -----: | --------------------------: | ---------------: | ------------: |
| Chromium 128 | workflow + counter |    193 |                1.6 / 3.5 ms |           10,001 |   3,708,890 B |
| Firefox 128  | workflow + counter |    411 |                 11 / 509 ms |           10,001 |   3,708,890 B |
| WebKit 18    | workflow + counter |    691 |                    1 / 1 ms |           10,001 |   3,708,890 B |
| Chromium 128 | logging only       |  2,035 |                 0.5 / 17 ms |           10,001 |   3,488,890 B |
| Firefox 128  | logging only       |    734 |                 53 / 732 ms |           10,001 |   3,488,890 B |
| WebKit 18    | logging only       |  2,388 |                    1 / 1 ms |           10,001 |   3,488,890 B |

Firefox's long delay reproduced and also occurred without a workflow, so workflow evaluation is not required to trigger it. The benchmark records timer intervals in a headless browser; it does not attribute a pause to SDK JavaScript, IndexedDB, garbage collection, or browser scheduling. Sustained foreground Firefox profiling and a release-browser run are still needed before claiming a main-thread latency bound. CPU, peak heap, and physical disk writes remain unmeasured.

The subsequent startup-option validation and configuration-nonce changes increased the distributable bundle by 1,787 B; they did not change the logging, workflow, or per-log storage hot paths. The current [size report](size-report.md) supersedes the bundle size above; the raw throughput and delay measurements remain a baseline for those unchanged paths.

## Current-source network-tick measurement

On 2026-10-31, after adding idle network-availability checks, [the raw three-engine run](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-network-tick-1k.json) measured 1,000 sequential logs with a configured field filter and generic counter workflow in fresh browser contexts. The benchmark bundle was 277,683 B, including 470 B of benchmark entry code beyond the then-measured 277,213 B distributable (the [current size report](size-report.md) is updated separately). No WebSocket was configured, so this measures logging/storage/workflow cost and startup after module load, not the connection tick's CPU cost while idle.

| Engine       | Startup | Logs/s | Main-thread delay P99 / max | IndexedDB writes | Log put bytes | Storage estimate after |
| ------------ | ------: | -----: | --------------------------: | ---------------: | ------------: | ---------------------: |
| Chromium 128 |  4.8 ms |  1,136 |                0.8 / 0.8 ms |            1,002 |     292,890 B |            1,331,609 B |
| Firefox 128  |   69 ms |    794 |                    6 / 6 ms |            1,002 |     292,890 B |           20,059,968 B |
| WebKit 18    |    6 ms |  1,757 |                    2 / 2 ms |            1,002 |     292,890 B |            1,802,401 B |

The write counts and encoded log-put bytes are IndexedDB API calls, not physical writes. The benchmark did not expose a useful peak heap figure in any engine. It remains a short headless run; the prior 10,000-log Firefox timer spike and sustained foreground/physical-device latency and memory gaps are unresolved.

## Current-source Chromium heap sampling

On 2026-10-31, the same combined filter plus generic workflow/counter workload was run for 10,000 sequential logs in Chromium 128 with 100 ms DevTools page-heap sampling. Set `BROWSER_BENCHMARK_ENGINE=chromium BROWSER_BENCHMARK_LOGS=10000 BROWSER_BENCHMARK_WORKFLOW=1 BROWSER_BENCHMARK_FILTER=1` when running `browser-demo:performance` to repeat it. [Raw evidence](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-memory-10k-chromium.json) records 513 samples, 0.79 MiB used before loading the SDK, a 15.1 MiB sampled peak, and 7.0 MiB after shutdown. The run took 51.8 s (193 logs/s), with a 1.6 ms P99 and 7.5 ms maximum timer delay, 10,002 IndexedDB write transactions, and 2.94 MB of encoded log puts. The browser's storage estimate after the run was 20.9 MB.

These DevTools values measure the entire page's JavaScript heap, including the SDK and benchmark code. They may miss peaks between samples and exclude native IndexedDB buffers and other browser-process memory. The workload also raised the pending-metric limit to 10,000, above the SDK default of 1,000, so the result is a stress observation rather than a normal-use memory bound. Firefox and WebKit heap peaks, physical-device Safari, foreground CPU, and physical disk writes still need separate measurement.

## iOS Safari Simulator workflow measurement

An iPhone 16 Pro Simulator running iOS 18.3.1 opened the local [mobile performance probe](mobile-performance.html) in Safari on 2026-10-31. The page initialized the current browser bundle with IndexedDB, then awaited 1,000 logs through a generic message workflow that emitted one counter action per log. It used no WebSocket. [Raw evidence](evidence/performance-ios-safari-simulator.json) records the Safari user agent, all measurements, 1,000 metric callbacks, and no SDK diagnostics.

| Device                              | Startup after module load | Logs/s | Timer delay P99 / max | IndexedDB readwrite transactions | Encoded log puts |
| ----------------------------------- | ------------------------: | -----: | --------------------: | -------------------------------: | ---------------: |
| iPhone 16 Pro Simulator, iOS 18.3.1 |                     34 ms |  1,151 |              1 / 1 ms |                            1,001 |        369,890 B |

The storage estimate rose from 2.11 MB to 3.99 MB, but this is origin-wide and includes a prior probe run. The transaction and byte counts observe IndexedDB API calls, not physical writes. The timer samples do not establish a latency bound on a foreground physical phone, and the probe does not measure CPU, peak memory, bundle parse time, an idle WebSocket, or sustained use. A separate 100-log headless Chromium sanity run verified the probe before the simulator run. The task-owned server and simulator were stopped afterward.

After bounding application-log staging, the 2026-10-31 fresh-context 1,000-log benchmark measured the current SDK in Chromium, Firefox, and WebKit. [Raw logging](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-staging-limit-logging.json) completed at 3,324, 887, and 2,703 logs/s, respectively; [generic workflow logging](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/performance-staging-limit-workflow.json) completed at 1,115, 781, and 1,661 logs/s. Startup after module load was 4.6/69/5 ms for raw logging and 4.8/67/7 ms for the workflow run. Sampled P99 timer delay was 0.1/11/1 ms and 0.8/6/1 ms. Both runs recorded 1,001 IndexedDB readwrite transactions; encoded log-put volume was 347,890 B raw and 369,890 B with the workflow. Chromium's sampled JS heap peak was 6,465,304 B raw and 8,154,036 B with the workflow; equivalent Firefox/WebKit heap measurements were unavailable. These sequential runs measure steady log cost, not a saturated backlog; `staging-limit.spec.ts` injects a blocked write to verify the separate 1,000-log/1 MiB admission limit and loss diagnostic. Timer samples and throughput vary between runs, and physical disk writes, sustained peak CPU, and physical-device memory remain unmeasured.

## Current-source 10,000-log repeat

On 2026-10-31, [the current-source run](evidence/performance-current-combined-10k.json) repeated 10,000 sequential awaited logs with a configured field filter and generic counter workflow in fresh Chromium 128, Firefox 128, and WebKit 18 contexts. It includes the bounded inbound WebSocket code even though no socket was configured. The benchmark bundle was 283,597 B, including its entry code; the [size report](size-report.md) measures the distributable separately.

| Engine       | Startup after import | Logs/s | Timer delay P99 / max | IndexedDB write transactions | Encoded log-put bytes |
| ------------ | -------------------: | -----: | --------------------: | ---------------------------: | --------------------: |
| Chromium 128 |               4.7 ms |    188 |          1.6 / 6.8 ms |                       10,002 |           2,938,890 B |
| Firefox 128  |                72 ms |    420 |            9 / 504 ms |                       10,002 |           2,938,890 B |
| WebKit 18    |                 4 ms |    618 |              1 / 2 ms |                       10,002 |           2,938,890 B |

Chromium's sampled whole-page JavaScript heap peaked at 15,700,544 B and was 3,365,948 B after shutdown; the samples exclude native IndexedDB and browser-process memory. The Firefox half-second timer gap reproduced on current source and also appeared in the earlier logging-only run. These headless samples cannot attribute the gap to SDK code, IndexedDB, garbage collection, or browser scheduling. Foreground Firefox profiling, sustained CPU and process-memory measurements, physical disk-write volume, and physical Safari-device performance are still release gaps. The benchmark raised the pending-metric limit to 10,000, so its memory measurement is a stress observation rather than a default-setting bound.
