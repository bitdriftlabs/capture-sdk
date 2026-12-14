# Deferred loading for the browser SDK

Start recording telemetry early with a small bootstrap. Download the full SDK after page load, then let it evaluate workflows and upload the recorded events. Aim for **5–7 kB gzip** on the initial CDN request, including durable recording, session attribution, and the handoff to the core.

## Delivery

- **CDN script.** Keep the classic script tag and `window.BitdriftCapture.initialize(options)`. Place the bootstrap before the app code whose startup events it should record. Resolve the ESM core and any optional chunks relative to the bootstrap's versioned CDN URL so a page uses assets from a single release.
- **npm package.** Ship module-preserving ESM and TypeScript declarations so the app's bundler can split the same core. Expose optional features through separate entry points so apps can omit them entirely. An app that wants deferred startup can import the recorder early and load the core dynamically.
- **Optional features.** Put the Issues encoder and FlatBuffers bindings behind a dynamic import. Keep lightweight, opt-in error listeners in the recorder so the first error can be captured before the encoder arrives. Replay can load when enabled. The current recorder is small, so prioritize Issues for size savings.

## Recording and handoff

1. **Record at call time.** Extend the existing `logBeforeInitialize()` staging path into the bootstrap. Snapshot log fields and opted-in errors, assign stable event IDs and timestamps, and retain the order of field, entity, and feature-flag changes. Reuse the SDK's tab session and installation ID rules. The core should adopt that session so startup emits a single session start.
2. **Persist early events.** Keep a bounded memory queue while IndexedDB opens, then write events incrementally to a bounded, app-scoped queue. Report storage failures and queue overflow with dropped counts. Use memory as a fallback when IndexedDB is unavailable. Keep stored events subject to the SDK's collection and filtering rules when the core processes them.
3. **Start the core after page load.** Handle calls both before and after `window.load`. Start the core download when the page is loaded, then schedule initialization in an idle slot with a timeout and a timer fallback. Keep recording throughout the download and initialization. A failed load should leave committed events available for retry or a subsequent visit.
4. **Transfer ownership after a durable commit.** Import queued entries in order, using their original event IDs, timestamps, and session attribution. Let normal configuration and workflow processing handle them. Remove a bootstrap entry after the core has durably accepted it. An interruption between acceptance and removal must allow an idempotent retry under the same ID.

Restart recovery applies to events that successfully committed to browser storage. Abrupt termination before a write completes, denied or cleared storage, and queue overflow can still cause loss. Live tail and workflow evaluation begin once the core is running.

## Size evidence

The following builds used esbuild 0.19.12 at SDK revision `dc6ea88b8`. Sizes are in bytes. The bootstrap figures are prototype measurements, and the production budget allows for integrating and testing handoff and retry behavior.

| Initial script                                       | Minified | gzip -9 | Brotli -11 |
| ---------------------------------------------------- | -------: | ------: | ---------: |
| Current full SDK                                     |  352,259 |  93,961 |     80,474 |
| Bootstrap with memory queue                          |    3,950 |   1,965 |      1,733 |
| Bootstrap with IndexedDB queue                       |    5,584 |   2,694 |      2,385 |
| Bootstrap with IndexedDB and SDK session attribution |   11,292 |   4,527 |      4,059 |

An IndexedDB emulator smoke check persisted an early log, a feature-flag change, and an error with the original session attribution while the core was pending. The prototype measured recording and persistence. The full SDK adoption path and browser timing remain to be verified.

An earlier Issues split moved about 7.2 kB gzip into a chunk downloaded on demand. A separate Protobuf trim saved about 3.0 kB gzip on the full SDK and matched the baseline bytes across 29 client API envelope branches and 37 native workflow payloads. Either optimization can ship independently of bootstrap delivery.

## Acceptance checks

- **Startup cost.** Measure bootstrap gzip size and time spent on the main thread. Verify that the core fetch starts after page load and that a disabled feature causes no request for its chunk.
- **Early telemetry.** Delay the core response, record logs and an error, and change an exposure during the delay. Confirm that the core processes events in order with their original timestamps and context. Repeat for events arriving during handoff.
- **Restart and retry.** Reload or close the browser after an early event commits and before the core starts. Reopen the same profile and verify that the event appears once under the original session. Repeat with an interruption after core acceptance and before bootstrap removal.
- **Failure behavior.** Exercise a failed core download, blocked IndexedDB, and queue overflow. Verify that committed entries remain available for retry, memory use stays bounded, and diagnostics identify losses.
- **Consumer builds.** Test the classic CDN script and a bundled npm app. Verify that core-only npm builds omit optional features and that opted-in features load and process their first event. Run the startup and recovery checks in Chromium, Firefox, and Safari.

See the [browser SDK README](../platform/es/packages/browser/README.md) for current behavior and the [Web v1 release plan](browser-sdk-v1.md) for release criteria.
