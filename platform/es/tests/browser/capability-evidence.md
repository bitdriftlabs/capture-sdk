# Capture Web capability evidence

This document records evidence by [SDK capability ID](../../../../docs/sdk-coverage.md#capability-matrix). See the [Web v1 release plan](../../../../docs/browser-sdk-v1.md) for release criteria and the [local verification notes](verification.md) for reproduction details. Each result applies to the revisions and environments recorded with it. A gap identifies verification still needed.

## Recorded baselines

The initial browser source audit on 2026-10-30 used `capture-es` `ed7c8b9` and `shared-core` `ad9c962f` as the workflow reference. The frontend baseline used `bdfe` `1d3d492e8` with Web proto generation from local `monorepo` `8fc308bd6`. That Loop API revision had a default-off WebSocket route, distinct Web platform targeting, explicit workflow delivery, and a validated local Envoy upgrade.

Browser host-impact regression coverage lives in `platform/es/packages/browser/test/host-impact.spec.ts` and `platform/es/tests/browser/host-impact.integration.spec.ts`. The tests cover IndexedDB writes at capacity, capture admission and lifetime under storage pressure, native regex worker deadlines, scoped failure, and same-origin worker packaging under CSP, generated-log fan-out, bounded provider snapshots and structured-field routing, session activity writes, upload claim recovery, worker-backed shutdown, fallback memory, and replay traversal.

The 2026-11-20 Android-targeted browser PoC on `monorepo` `e8b7caa12` verified that `/v1/mux/ws` delivered the expected capture action, captured two IndexedDB-backed sessions with original attribution in Timeline, and produced the expected count and approximate histogram in workflow charts. This records local evidence for [BUF-06](#buf-06), [OUT-01](#out-01), and [NET-04](#net-04). The earlier dedicated Web backend evidence remains scoped to its recorded revisions. See [the upstream MUX evidence record](evidence/backend-upstream-mux-local.json).

Web SDK automated evidence includes 410/410 Jest tests at `capture-es` `828baa2`, a focused 6/6 two-tab and multi-buffer Chromium–Firefox–WebKit run on that source (PoC evidence committed at `capture-es` `aae437b`, `platform/es/tests/browser/evidence/local-poc-validation.json`), and the preceding complete 115 passing/5 skipped simulator matrix (`multi-buffer-browser-matrix.json`), all on 2026-10-31. An earlier 129 passing/3 skipped Chromium–Firefox–WebKit–Edge run is recorded in `platform/es/tests/browser/evidence/edge-browser-matrix.json`. Frontend checks were run at `bdfe` `bd2dcad6f`; backend and native evidence may be source audit or the specific recorded tests/queries cited in a row.

Frontend verification for [INT-01](#int-01) and [INT-02](#int-02) at `bdfe` `1d3d492e8`, `bd2dcad6f`, `b94925641`, `b1d1d98f8`, and `70ea0db67`: `ui-base:test` (190 tests), `workflows-catalog:test` (10 tests), `workflows-feature-shell:test` (66 tests), all 59 `workflows-api` Jest tests, all 363 `explorations-feature-shell` Jest tests, relevant library lint targets, `explorations:tsc`, and the full `explorations:build:production` (including the MCP app) passed. Rendered UI tests cover app selection, Web chart/query filters, proto round-trip, and the Web-only rule menu; the workflow DTO test covers Web target and generic matcher save/reopen conversion. Authenticated editor, backend chart, and session-view journeys remain separate release gaps.

## Compatibility audit against SDK 0.53.0

This source audit compared Capture SDK main at `c8a82dd60`, its native shared-core pin `d9a9fec5`, the pinned browser schema, and the Loop API source at `fd362fc81`.

- [ID-04](#id-04), [ID-05](#id-05), and [WF-04](#wf-04) share a schema boundary. The current native protocol reserves the former `GLOBAL_STATE` value. Web retains it in the pinned schema for tab-local application state and legacy configurations. Cross-platform workflows should use supported feature-flag predicates or log fields.
- [LOG-07](#log-07) uses the legacy filter configuration. Loop API sends scrub rules through that configuration to clients below version 52. Web advertises version 41 by default or 49 with [direct commands](#cmd-01) enabled.
- [CMD-01](#cmd-01) uses the older command failure context, which Loop API still reads when a dedicated failure message is absent. The new iOS stack profiler is a native capability under [CMD-04](#cmd-04).
- [ERR-04](#err-04) still sends whole-file reports. Loop API retains that ingestion path alongside the chunked upload path used by current native SDKs.

## Evidence by capability

### INIT-01

[Capability definition](../../../../docs/sdk-coverage.md#init-01)

Browser `index.ts` explicit idempotent initialization and a document-wide connection slot across app/endpoint namespaces and package copies, `session-api.spec.ts` verifies repeated start returns the same live instance, a different live namespace is rejected, and shutdown permits fresh initialization, and `workflow-recovery.spec.ts` verifies reload. `browser.integration.spec.ts` checks a repeated initialization in Chromium, Firefox, and WebKit retains the same SDK/tab/session and one simulator WebSocket (3/3)

Web Jest: session-api.spec.ts, workflow-recovery.spec.ts; 3-engine Playwright: browser.integration.spec.ts

### INIT-02

[Capability definition](../../../../docs/sdk-coverage.md#init-02)

Browser `logBeforeInitialize()` accepts calls before initialization, bounds document-memory staging to 1,000 logs/1 MiB, and drains into the first successful initialization; `browser.spec.ts` covers its limits and order.

Web Jest: browser.spec.ts

### INIT-03

[Capability definition](../../../../docs/sdk-coverage.md#init-03)

Browser `BrowserOptions` configures endpoint, app version, storage bounds, retention, inactivity, callbacks, and transport; `session-api.spec.ts` now rejects zero/negative, fractional, NaN, and infinite startup limits before claiming the document SDK slot, then successfully starts with valid zero-length pending-output queues (browser 351/351). Option-by-option behavioral acceptance gaps remain; `session-api.spec.ts` also rejects invalid `maxStagedLogs`/`maxStagedBytes` before initialization (399/399 browser Jest tests); `session-api.spec.ts` also rejects invalid state-staging count/byte limits before reserving the SDK slot (401/401 browser Jest tests)

Web Jest: session-api.spec.ts

### INIT-04

[Capability definition](../../../../docs/sdk-coverage.md#init-04)

Browser `setSleepMode()` pauses transport and uploader, persists logs/capture while asleep, and resumes after wake; `browser.integration.spec.ts` verifies no upload while asleep, pagehide/pageshow cannot bypass sleep, and recovery in Chromium, Firefox, and WebKit. Sleep is document-local

3-engine Playwright: browser.integration.spec.ts

### INIT-05

[Capability definition](../../../../docs/sdk-coverage.md#init-05)

Browser `BROWSER_SDK_VERSION` and `getStatus()` report connection, persistence, and sleep; `browser.integration.spec.ts` checks version, sleep/connected states, and IndexedDB/memory backend in three engines. Browser preview version is independent of native numbering

3-engine Playwright: browser.integration.spec.ts

### INIT-06

[Capability definition](../../../../docs/sdk-coverage.md#init-06)

Browser `shutdown()` closes session, transport, uploader, storage, and listeners; `sdk-transport.spec.ts` verifies observed cleanup and `browser.integration.spec.ts` verifies no reconnection after shutdown in Chromium, Firefox, and WebKit.

Web Jest: sdk-transport.spec.ts; 3-engine Playwright: browser.integration.spec.ts

### LOG-01

[Capability definition](../../../../docs/sdk-coverage.md#log-01)

Browser `wire.spec.ts` verifies all six public levels map to canonical native payload values, and `workflow-recovery.spec.ts` verifies generated DEBUG level. `platform/es/tests/browser/evidence/log-levels-local.json` records a real WebSocket upload repeated with one stable ID and a hydrated Timeline query showing exactly one log at each of `TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR`, and `CRITICAL`

Web Jest: wire.spec.ts, workflow-recovery.spec.ts; Recorded probe: log-levels-local.json

### LOG-02

[Capability definition](../../../../docs/sdk-coverage.md#log-02)

Browser `workflow-json-path.spec.ts` and `workflow-recovery.spec.ts` verify nested local storage, and `wire.spec.ts` verifies canonical nested protobuf encoding, per-log session attribution, and JSON fallback for null-containing fields. `monorepo` `ff8c12475` fixes Loop API dropping map/array fields and Valve Timeline ignoring them; Loop API and Valve tests pass, and `platform/es/tests/browser/evidence/structured-fields-local.json` compares the real backend result before/after the fix and verifies the null fallback. A nested map/array with null survives as JSON text in Timeline, while numeric/boolean fields use the existing string query representation. The protobuf has no null variant, so top-level null becomes the string `null` on upload; typed Timeline values remain a gap

Web Jest: workflow-json-path.spec.ts, workflow-recovery.spec.ts, wire.spec.ts; Recorded probe: structured-fields-local.json

### LOG-03

[Capability definition](../../../../docs/sdk-coverage.md#log-03)

Browser `workflow-recovery.spec.ts` verifies immutable persistent values and provider precedence. `session-api.spec.ts` (LOG-03) verifies that later `addField()` replaces the value, per-log fields take precedence, `removeField()` excludes it from subsequent logs, and the resulting capture protobuf preserves all three outcomes. Browser persistent fields live for the document instance, as native fields live for the logger instance

Web Jest: workflow-recovery.spec.ts, session-api.spec.ts

### LOG-04

[Capability definition](../../../../docs/sdk-coverage.md#log-04)

Browser `addFieldProvider()` invokes each provider at log-call time, uses first-provider priority then persistent/per-log overrides, snapshots values, isolates failures, and returns an unregister function; `workflow-recovery.spec.ts` verifies change-on-next-log, precedence, snapshot, and failure diagnostic. Browser provider-count limit is 32

Web Jest: workflow-recovery.spec.ts

### LOG-05

[Capability definition](../../../../docs/sdk-coverage.md#log-05)

browser handshake sends Web/app/app-version/device/SDK/config metadata; `monorepo` `e43bf92fb` recognizes Web in metadata, app discovery, workflow targeting, connection analytics, and stats attribution; local chart and timeline queries verified in `platform/es/tests/browser/verification.md`; browser `sdk-transport.spec.ts` decodes the sent protobuf handshake and checks `app_id`, `app_version`, `platform`, `os`, `sdk_version`, `config_version`, `device_id`, nonempty document owner, and current session ID against the initialized SDK

Web Jest: sdk-transport.spec.ts (LOG-05) at `capture-es` `d11f424`; manual local chart and Timeline queries: platform/es/tests/browser/verification.md

### LOG-06

[Capability definition](../../../../docs/sdk-coverage.md#log-06)

Browser `buffer-config.ts` and `buffer-config.spec.ts` cover level/message/tag/boolean routing, bounded regex-lite matching, logical membership, and configured nonvolatile byte limits for trigger-buffer history across tabs. The three-engine simulator also verifies a server-delivered 2 KiB limit (BUF-02); full Web regex syntax and continuous-buffer size semantics remain gaps

Web Jest: buffer-config.spec.ts

### LOG-07

[Capability definition](../../../../docs/sdk-coverage.md#log-07)

Browser `filter-config.ts` supports `CaptureField`, `SetField` (captured or matching-only), `RemoveField`, and `RegexMatchAndSubstituteField` on a named field, message, or global fields/message with exclusions. `capture-es` `2775143` extends bounded replacement parsing to 32 groups and native-style bare/braced multi-digit references; The prior `regex-lite.spec.ts` exercised Rust `regex-lite` 0.1.9-generated `replace_all` fixtures (alternatives, greedy/lazy repetition, nested and optional and named captures, zero-width matches, Unicode, numeric and named references), while `filter-config.spec.ts` covers both field sets, global/message targets, unsupported syntax, ordered effects, backlog application, and cached recovery. `sdk-transport.spec.ts` confirms server-delivered remove plus regex substitution reaches wire upload, omits a matching-only field, and NACKs invalid JavaScript syntax. `browser-regex.spec.ts` verifies shared replacement references with JavaScript patterns. The prior full `browser.integration.spec.ts` matrix passed 71/72, and both the two-group and newer named-group scrubs passed targeted 3/3 runs across Chromium, Firefox, and WebKit with `public` uploaded as `<removed> visible` and `secret` absent; the unrelated WebKit persistent-profile restart launcher case remains skipped. `platform/es/tests/browser/evidence/backend-filter-local.json` records a queryable Loop API Timeline log with `secret` absent, original event ID preserved, and `public` redacted after a local SDK filter override. `monorepo` `f5de92186` adds a focused backend test that selects Web version 1 and Apple filter groups from platform metadata, assembles each state-of-world response, and verifies only that platform's redaction filter is included; the focused Bazel test and Clippy pass. The backend configuration in that probe contained no filter, so real-backend filter delivery remains unverified. JavaScript pattern syntax differs from Rust; replacement is limited to 32 capture groups. The Rust oracle output matches the checked-in fixture, the browser suite passes 381/381, and the package builds. Pre-configuration logs are retained raw until filtering and can be explicitly captured before config arrives; use an application-side policy when that interval matters

Web Jest: browser-regex.spec.ts, filter-config.spec.ts, sdk-transport.spec.ts; 3-engine Playwright: browser.integration.spec.ts; Recorded probe: backend-filter-local.json

### LOG-08

[Capability definition](../../../../docs/sdk-coverage.md#log-08)

browser application and generated logs default to 64 KiB encoded and 128 top-level fields with configurable `maxLogBytes`/`maxFieldsPerLog`; `workflow-recovery.spec.ts` verifies application bounds, and `generated-log-chaining.spec.ts` verifies oversized generated messages/field sets are rejected before output commit, post-filter expansion discards a pending output, and diagnostics identify both cases. Pre-initialization queue is bounded to 1,000 logs/1 MiB with `preinit_log_evicted`, and metric/generated-log queues have separate bounds. `capture-es` `35f0831` / `staging-limit.spec.ts` now stalls an IndexedDB append and verifies a separate configurable 1,000-log/1 MiB application-log staging bound, count/byte loss diagnostics, preserved accepted order, and recovery after draining. All 399 browser Jest tests and six focused Chromium/Firefox/WebKit capture/metric checks pass. State/feature-flag changes now have separate configurable 128-operation/64 KiB staging bounds with `state_staging_limit`. Remote runtime, flush, and configuration responses are processed serially by `WebSocketTransport`, which retains the active frame in a bounded inbound queue (default 128 frames/2 MiB), closes on overflow, and rejects a frame over the configured 1 MiB maximum; `transport.spec.ts` verifies ordered async handling, byte/count overflow, and queue discard. This bounds queued remote/configuration work without promising delivery of discarded frames. Individual field-value size and sustained inbound flood CPU/heap remain gaps

Web Jest: workflow-recovery.spec.ts, generated-log-chaining.spec.ts, transport.spec.ts; staging-limit.spec.ts stalled-write/count/byte cases (2026-10-31)

### ID-01

[Capability definition](../../../../docs/sdk-coverage.md#id-01)

The browser SDK stores its installation ID in IndexedDB with a localStorage fallback and sends it in the handshake; `browser.integration.spec.ts` (ID-01) verifies the same installation ID across reload and independent tabs in Chromium, Firefox, WebKit, and installed Edge, plus a persistent-profile browser restart in Chromium, Firefox, and Edge. The new tab still receives a distinct tab and session ID. Browser eviction and cross-site storage restrictions remain

Four-engine Playwright: ID-01 reload/tab check (4/4); persistent-profile restart (Chromium/Firefox/Edge 3/3, Playwright WebKit launcher skipped) at `capture-es` `15c1ce2`; Web Jest: session-api.spec.ts verifies equivalent endpoint URLs, migration from localStorage, and ID reuse with either storage API blocked; physical Safari/browser-storage eviction not verified

### ID-02

[Capability definition](../../../../docs/sdk-coverage.md#id-02)

Browser `setEntityId`/`clearEntityId` hold the raw value in memory only, matching the native no-persistence contract; `sdk-transport.spec.ts` checks live state updates, clear, and absent value after reload. Backend entity query and multi-browser verification remain gaps

Automated/recorded: sdk-transport.spec.ts

### ID-03

[Capability definition](../../../../docs/sdk-coverage.md#id-03)

Browser `setFeatureFlagExposure`/`clearFeatureFlagExposure` and `state-match.spec.ts` verify boolean/string values affect log-driven workflow counters. Public exposure writes now save a bounded tab-scoped IndexedDB snapshot before configuration as well as after configured workflow commits. `session-api.spec.ts` verifies recovery on proven same-tab reload and isolation from a new tab with copied session storage; `browser.spec.ts` verifies database reopen, per-value bounds, and pruning to the newest 128 snapshots within retention without touching workflow checkpoints. The `ID-03/ID-04` blank-page simulator case passed in Chromium, Firefox, and WebKit (3/3): proven Chromium reload recovered state and emitted a counter; conservative Firefox/WebKit reloads split identity, and copied-storage tabs inherited no state. `sdk-transport.spec.ts` now sets `preconfig_flag` before the server handshake, requires that flag alongside server-pushed state in the delivered workflow, and verifies the resulting capture and durable checkpoint. `browser-demo:backend-preconfig-state` deployed a temporary Web-only state-gated workflow to the local Loop API, saved the exposure before configuration arrived, and hydrated the matching captured log in Timeline; `backend-preconfig-state-local.json` records the query and workflow cleanup (2026-10-31). Broader state-value/backend-query cases remain gaps `capture-es` `be246d8` / `staging-limit.spec.ts` stalls pre-configuration IndexedDB state persistence and verifies ordered accepted updates, count/byte admission limits, and loss diagnostics; the full browser Jest suite passes 401/401 and six focused Chromium/Firefox/WebKit state/workflow checks pass.

Automated/recorded: state-match.spec.ts, session-api.spec.ts, browser.spec.ts, sdk-transport.spec.ts, backend-preconfig-state-local.json; staging-limit.spec.ts state count/byte cases (2026-10-31)

### ID-04

[Capability definition](../../../../docs/sdk-coverage.md#id-04)

Browser `setApplicationState`/`clearApplicationState` and `state-match.spec.ts` verify GLOBAL_STATE log predicates, including strict int parsing; state-change transitions, no-op suppression, and durable metric/capture effects are exercised in `state-match.spec.ts`. Bounded tab-scoped snapshots now persist public values before configuration, with same-tab recovery/new-tab isolation in `session-api.spec.ts`; `browser.spec.ts` verifies count and age pruning. The `ID-03/ID-04` blank-page simulator case passed in Chromium, Firefox, and WebKit (3/3), confirming the same continuity/isolation behavior for GLOBAL_STATE; backend query and backend-delivered configuration after a pre-configuration write remain gaps `capture-es` `be246d8` / `staging-limit.spec.ts` stalls pre-configuration IndexedDB state persistence and verifies ordered accepted updates, count/byte admission limits, and loss diagnostics; the full browser Jest suite passes 401/401 and six focused Chromium/Firefox/WebKit state/workflow checks pass.

Automated/recorded: state-match.spec.ts, session-api.spec.ts, browser.spec.ts; staging-limit.spec.ts state count/byte cases (2026-10-31)

### ID-05

[Capability definition](../../../../docs/sdk-coverage.md#id-05)

Browser `server-state.ts` parses bounded scalar updates, rejects unsupported scopes/compound values, and checkpoints changes without a synthetic state-change event. `sdk-transport.spec.ts` verifies handshake feature and configuration system state, a state-gated log capture, and the saved checkpoint; `workflow-recovery.spec.ts` verifies same-tab state restoration. The simulator `ID-05/WF-04` case emits a state-gated counter after a retained log in Chromium, Firefox, and WebKit (3/3). Clear parsing and SDK configuration clear are tested; `sdk-transport.spec.ts` now proves a server clear remains absent after a confirmed same-tab reload while a locally set exposure remains present. Real-backend delivery of server state and typed compound values remain gaps

Automated/recorded: sdk-transport.spec.ts, workflow-recovery.spec.ts

### SESS-01

[Capability definition](../../../../docs/sdk-coverage.md#sess-01)

browser exposes `sessionId` and `sessionUrl`; `session-api.spec.ts` verifies native-style timeline URL derivation and a custom `timelineUrl` override. Unknown custom API hosts yield no URL; local timeline lookup verified in `platform/es/tests/browser/verification.md`

Web Jest: session-api.spec.ts

### SESS-02

[Capability definition](../../../../docs/sdk-coverage.md#sess-02)

Browser `startNewSession(optionalId)` accepts a non-empty caller ID or generates a UUID; `session-api.spec.ts` verifies callback invocation even for a repeated caller ID and attribution of later logs

Web Jest: session-api.spec.ts

### SESS-03

[Capability definition](../../../../docs/sdk-coverage.md#sess-03)

Browser `TabSession` defaults to 30 minutes and checks before logging. `session-api.spec.ts` verifies configurable boundary rotation, one callback per transition, original log attribution, background logs not refreshing activity, and proven navigation/foreground activity, including Navigation API, `popstate`, and `hashchange` listeners with shutdown removal. `browser.integration.spec.ts` verifies interaction at the default boundary with captured attribution, foreground-return and same-document hash-navigation activity, and same-tab reload/navigation continuity in Chromium, Firefox, and WebKit (3/3 each). The foreground test now dispatches synthetic events and advances its logical clock in one browser task; it passed 25 serial Firefox repetitions and the 81-pass/three-skip full simulator rerun after checkpoint pruning. Unsupported Navigation API continuity is tracked separately under SESS-06

Web Jest: session-api.spec.ts; 3-engine Playwright: browser.integration.spec.ts

### SESS-04

[Capability definition](../../../../docs/sdk-coverage.md#sess-04)

`session-api.spec.ts` checks initial log attribution, no rotation after inactivity, same-tab recovery, and explicit reset

Web Jest: session-api.spec.ts

### SESS-05

[Capability definition](../../../../docs/sdk-coverage.md#sess-05)

Browser `onSessionChanged` callback in `TabSession`; `session-api.spec.ts` checks initial and inactivity-rotation callbacks with exact old/new IDs, including a throwing callback that cannot interrupt later log attribution and emits `session_callback_failed`

Web Jest: session-api.spec.ts

### SESS-06

[Capability definition](../../../../docs/sdk-coverage.md#sess-06)

Browser `session.ts`, `browser.spec.ts`, and `workflow-recovery.spec.ts`: a `pagehide` handoff plus overlapping Navigation API history permits reload recovery; copied storage without handoff splits. `browser.integration.spec.ts` passes in Chromium 128, Firefox 128, and WebKit 18 for target-blank/scripted/modifier-opened tabs and explicit `window.open(..., "noopener")`, copied storage, reload/full navigation, source closure, and back/forward navigation. `capture-es` `561d084` strengthens the three-engine history case: when Navigation API history is available, both directions retain the original tab/session IDs; the focused run passed 3/3. A direct `pageshow.persisted` probe was false in all three engines, even with the WebSocket suspended, so this remains full-navigation evidence rather than BFCache evidence. Persistent-profile restart passes in Chromium, Firefox, and installed Edge 156.0.4314.50 (`platform/es/tests/browser/evidence/edge-browser-matrix.json`, 33/33 Edge cases); Playwright's WebKit persistent launcher crashes before page creation on this host. An October 31 local Playwright back-navigation probe did not restore the original document in Chromium, Firefox, or WebKit; a bare `/blank` page without the SDK also failed to enter back/forward cache in headless Chromium, so actual cache restoration remains unverified in this harness. Native tab duplication, context-menu opening, and Safari/iOS Safari session-continuity smoke remain gaps; iOS 18.3 Simulator initialization and upload smokes are recorded separately in `platform/es/tests/browser/evidence/ios-safari-smoke.json` and the current-source `ios-safari-current.json` (`capture-es` `e50e575`)

Web Jest: browser.spec.ts, workflow-recovery.spec.ts; 4-engine Playwright: browser.integration.spec.ts; Recorded probes: ios-safari-smoke.json, ios-safari-current.json

### SESS-07

[Capability definition](../../../../docs/sdk-coverage.md#sess-07)

Browser `session.ts`, `browser.spec.ts`, and `wire.spec.ts`: same-origin opener handshake, explicit successor after rotation, immutable log attribution and canonical upload fields. `browser.integration.spec.ts` verifies opener parentage and absent parent for target-blank and explicit `window.open(..., "noopener")` tabs in three engines. Other opening paths may lack a provable parent; backend query and timeline navigation remain gaps

Web Jest: browser.spec.ts, wire.spec.ts; 3-engine Playwright: browser.integration.spec.ts

### BUF-01

[Capability definition](../../../../docs/sdk-coverage.md#buf-01)

Browser `browser.spec.ts` verifies IndexedDB v1-to-v6, v4-to-v6, and v5-to-v6 upgrades, retained pre-configuration backlog, stable same-millisecond event ordering, and transactional byte accounting across tabs and same-ID rewrites. `session-api.spec.ts` verifies an app/endpoint namespace retains history across SDK-key rotation and isolates another endpoint. `browser.integration.spec.ts` verifies both injected IndexedDB failure and a held-open v5 upgrade fall back to bounded memory without hanging in Chromium, Firefox, and WebKit (3/3 blocked-upgrade cases), while a persistent-profile restart retains a log in Chromium and Firefox. `browser.spec.ts` verifies a late successful upgrade connection is closed after the fallback and that a later capture prunes expired unclaimed logs in memory and IndexedDB while preserving pending captures (367 browser tests). WebKit's Playwright launcher crashes before the persistent-profile restart test; legacy preview database-name migration remains unimplemented. Memory fallback loses durable cross-tab history, and browser eviction remains possible `capture-es` `9c652ae` constructs a v6 IndexedDB database with a retained log and workflow checkpoint, upgrades to v7, and verifies both survive while the transactional command outbox accepts a row (396/396 Jest).

Web Jest: browser.spec.ts, session-api.spec.ts; 3-engine Playwright: browser.integration.spec.ts

### BUF-02

[Capability definition](../../../../docs/sdk-coverage.md#buf-02)

Browser `buffer-config.spec.ts` tests protobuf filters, regex routing, and selected committed membership in memory/IndexedDB; `remote-flush.spec.ts` verifies cached buffer routing survives reload; backend default buffer matcher accepted in `platform/es/tests/browser/verification.md`. Configured nonvolatile buffer byte limits now bound each selected trigger buffer’s newest committed history in memory and IndexedDB, including cross-tab selection and pending-manifest preservation (`buffer-config.spec.ts`, 346 browser unit tests). A 2 KiB server-delivered limit bounded a 20-log historical capture in Chromium, Firefox, and WebKit (3/3 targeted simulator cases); the existing three-engine matrix passed 81 cases with 3 documented skips. The config-only local Loop API WebSocket smoke compiled both real sized buffers and both Web workflows with browser validators after delivery; no new backend log query was run. `capture-es` `636d59e` verifies a two-trigger-buffer workflow selects the union of committed logs once, keeps one action intent with the native-compatible first buffer ID, and matches intent count/bytes to the uploaded logs; the full browser Jest suite passes 405/405. `capture-es` `7d0598c` adds a two-tab, two-trigger-buffer simulator case: one action intent counts three unique logs and one upload preserves both session IDs in Chromium, Firefox, and WebKit; the clean full browser matrix passed 115 tests with five existing skips (`platform/es/tests/browser/evidence/multi-buffer-browser-matrix.json`). Full native ring-buffer retention equivalence, continuous-buffer size semantics, and full regex syntax remain Web gaps

Web Jest: buffer-config.spec.ts, remote-flush.spec.ts; 3-engine Playwright: browser.integration.spec.ts multi-buffer case (full matrix 115 passed, 5 skipped)

### BUF-03

[Capability definition](../../../../docs/sdk-coverage.md#buf-03)

Browser `buffer-config.spec.ts`, `sdk-transport.spec.ts`, local Loop API query in `platform/es/tests/browser/verification.md`, and an iOS 18.3 Safari Simulator smoke where one workflow trigger uploaded its retained predecessor and trigger with original event IDs (`ios-safari-smoke.json`); current-source iOS 18.3 Safari Simulator evidence in `ios-safari-current.json` (`capture-es` `e50e575`) shows a trigger selecting its own retained predecessor and two earlier retained logs with original session attribution; `capture-es` `0cf04fc` verifies a headless Chromium page using the existing local Web workflow and IndexedDB captured 40 large predecessor logs plus one trigger; Timeline hydrated all 41 with distinct event IDs (`platform/es/tests/browser/evidence/backend-browser-bulk-workflow-local.json`). A 2026-11-04 local Loop API check found that the prior browser upload omitted protobuf `Log.action_ids`: workflow-intent quota and metrics rose and Timeline logs were queryable, but `workflow captured-sessions Hmgr` returned zero rows. `platform/es/packages/browser/src/wire.ts` now places the workflow flush action ID on every uploaded log, `wire.spec.ts` checks both original sessions and excludes this ID for explicit capture, and `browser-demo:backend-two-tab` with `BROWSER_CAPTURE_WORKFLOW_ID=Hmgr` returned two captured-session rows (2 logs in the trigger session, 1 in the other). Full SDK Jest passed 411/411; authenticated UI refresh remains unverified. Broader buffer combinations remain gaps

Web Jest: buffer-config.spec.ts, sdk-transport.spec.ts, wire.spec.ts; Local Loop API: browser-demo:backend-two-tab with captured-session query (2026-11-04); Recorded probes: ios-safari-smoke.json, ios-safari-current.json, backend-browser-bulk-workflow-local.json

### BUF-04

[Capability definition](../../../../docs/sdk-coverage.md#buf-04)

Browser `workflow-actions.spec.ts` tests count, source-trigger filtering, destination routing through checkpoint recovery, session rotation, and native-compatible rejection of a zero-log streaming limit without replacing the active workflow. `buffer-config.spec.ts` verifies the SDK reroutes only matching trigger logs into continuous-buffer membership and does not count unrelated logs; `browser.spec.ts` verifies shared history followed by a triggering-tab-only durable stream manifest. `remote-flush.spec.ts` verifies selected historical capture, later source-trigger filtering, destination membership, bounded stream termination, and recovery after a proven same-tab reload. `browser.integration.spec.ts` verifies WebSocket-delivered remote flush, no intent negotiation, and the two-log stream boundary in Chromium, Firefox, and WebKit (27/27 suite). The `browser-demo:backend-stream` target exercised the existing server-delivered Web workflow on the local Loop API; `backend-stream-local.json` records a retained log, trigger, and two later streamed logs hydrated in Timeline with distinct event IDs and one tab ID (2026-10-31). The deployed 100,000-log limit was not exhausted; finite-count termination is simulator-tested. Per-buffer resource limits and Rust differential fixtures remain gaps

Web Jest: workflow-actions.spec.ts, buffer-config.spec.ts, browser.spec.ts (+1); 3-engine Playwright: browser.integration.spec.ts; local backend: backend-stream-local.json

### BUF-05

[Capability definition](../../../../docs/sdk-coverage.md#buf-05)

Browser `upload.spec.ts` lost-ACK lease retry and `sdk-transport.spec.ts` ACK-driven removal; local Loop API duplicate-upload probe in `platform/es/tests/browser/verification.md` returned one queryable log after two ACKs; Web-only Redis completion marker and focused Loop API Kafka-once test cover sequential retries. `monorepo` `88ba5150a` adds an atomic Redis `SET NX EX` pending claim before Kafka: a real-Redis test verifies one winner for two concurrent claims, and Loop API tests verify completed retries ACK, pending retries stay retryable, and initial Redis claim failure does not ingest. `platform/es/tests/browser/backend-concurrent-upload.mjs` and `evidence/concurrent-log-upload-local.json` prove the local backend returns one ACK, one in-progress response, then an ACK on stable-ID retry, with exactly one queryable log. `browser.integration.spec.ts` verifies a trigger committed during synthetic pagehide/offline suspension is absent from the server until pageshow reconnection, then retains its session attribution in Chromium, Firefox, and WebKit. A second tab also reclaims a pending upload after the first tab closes and its lease expires (advanced test clock), with the same upload ID and one simulator log in all three engines (3/3 targeted). `browser.spec.ts` now verifies that memory and IndexedDB preserve selected logs for a pending capture after age-based retention, and IndexedDB drops the oldest pending capture only when protected logs exceed the byte limit (browser 371 tests); ACK and resource-limit behavior remain distinct. `capture-es` `9099dfe` splits retained captures into protobuf frames no larger than the 1 MiB WebSocket limit, with stable per-chunk IDs and per-chunk intent negotiation. `upload.spec.ts` verifies full 40-log delivery, lease progress, cross-tab retry after a lost ACK, and identical chunk reconstruction from an IndexedDB manifest after document recovery. `capture-es` `80de35c` adds a reproducible local Loop API probe: 40 logs were sent in seven chunks, the first server ACK was withheld from the uploader, and a second connection retried that stable chunk ID. Timeline hydrated exactly 40 matching logs with 40 distinct event IDs; see `platform/es/tests/browser/evidence/backend-chunked-capture-local.json`. `capture-es` `0dac844` adds a three-engine browser regression: Chromium, Firefox, and WebKit each uploaded 40 unique retained messages plus the trigger through multiple upload IDs under the original session. `capture-es` `2d33d73` repeats the local probe with ACKs for chunks 0–2 and a lost ACK for chunk 3; Timeline still contains exactly 40 distinct events. `capture-es` `0cf04fc` also verifies the actual browser workflow-intent path: a 40-log historical capture and trigger produced 41 queryable Timeline logs from one Chromium session. Prolonged lease expiry remains a gap. A `context.setOffline` trigger test now proves that upload remains queued while offline and resumes once in Chromium, Firefox, and WebKit; Firefox required checking `navigator.onLine` at log enqueue and during offline polling because its emulated offline mode emitted no `offline` event. Marker-write failure after Kafka, claim expiry during prolonged ingestion, and physical network-loss behavior remain gaps `capture-es` `0d57903` deliberately sent identical Web log bytes under two distinct acknowledged upload IDs; local Timeline hydration returned one matching log with the original event ID, and app discovery found Web `browser-demo` 1.0.0 (`platform/es/tests/browser/evidence/backend-forced-duplicate-log-local.json`). This tests queryable-log deduplication after duplicate delivery, but not persistent Redis marker failure or Kafka-once production. `platform/es/tests/browser/evidence/backend-forced-duplicate-metric-local.json` deliberately sends the same count payload with two distinct acknowledged upload IDs: a Web-only `browser-demo` chart that was empty before the probe reports value 2 in its minute afterward, without query error or cardinality overflow. Thus the metrics merger does not deduplicate that downstream effect; carrying a stable effect ID through ingestion and merge remains a release gap.

Web Jest: upload.spec.ts, sdk-transport.spec.ts, browser.spec.ts; 3-engine Playwright: browser.integration.spec.ts; Recorded probe: concurrent-log-upload-local.json, backend-chunked-capture-local.json; recorded local duplicate-delivery probes: backend-forced-duplicate-log-local.json and backend-forced-duplicate-metric-local.json

### BUF-06

[Capability definition](../../../../docs/sdk-coverage.md#buf-06)

Browser-specific contract; IndexedDB emulator, `wire.spec.ts` cross-session encoding, simulator and local Loop API query evidence in `platform/es/tests/browser/verification.md`; `browser.integration.spec.ts` verifies two-tab historical capture with original session attribution and concurrent triggers yielding two distinct acknowledged upload IDs with both triggering sessions represented, in Chromium, Firefox, and WebKit (3/3 targeted concurrent cases). `browser.spec.ts` verifies that a new memory or IndexedDB capture excludes history past its configured retention even when no newer log caused pruning, while an earlier pending capture keeps its selected event even after a newer log triggers pruning. A persistent-profile browser-restart test passes in Chromium, Firefox, and installed Edge 156.0.4314.50: the new process captures retained logs from the prior session without reusing its tab/session IDs (`platform/es/tests/browser/evidence/edge-browser-matrix.json`, 33/33 Edge cases). Playwright 1.46's WebKit persistent-context launcher segfaults before page creation on this host, so WebKit restart and Safari/iOS Safari release smoke remain unverified. The repeatable `capture-es` `5ba6213` `browser-demo:backend-two-tab` target passed against the local Loop API on 2026-10-31: two distinct tab/session IDs under one installation, IndexedDB retention, one trigger, and Timeline-hydrated logs in both original sessions with distinct event IDs and correct tab attribution (`platform/es/tests/browser/evidence/backend-two-tab-target-local.json`). The `capture-es` `aae437b` local PoC reran the queryable two-tab backend probe and six focused simulator cases across Chromium, Firefox, and WebKit (`platform/es/tests/browser/POC.md`, `evidence/local-poc-backend-two-tab.json`, and `evidence/local-poc-validation.json`); all passed. The 2026-11-04 local `BROWSER_CAPTURE_WORKFLOW_ID=Hmgr browser-demo:backend-two-tab` run also verified that both original tab sessions appear in the workflow captured-session index after adding action IDs to uploaded logs; earlier Timeline-only evidence did not establish this. Physical offline and quota recovery remain gaps

Web Jest: wire.spec.ts, browser.spec.ts; 4-engine Playwright: browser.integration.spec.ts; local backend: browser-demo:backend-two-tab with captured-session assertion and backend-two-tab-target-local.json

### WF-00

[Capability definition](../../../../docs/sdk-coverage.md#wf-00)

`platform/es/api` submodule and browser `workflow-proto.spec.ts`; legacy absent/empty execution mode defaults to exclusive as in `shared-core/bd-workflows/src/config.rs`, verified through canonical protobuf decoding and action dispatch (`capture-es` `fe4b634`); Web subset only

Web Jest: workflow-proto.spec.ts

### WF-01

[Capability definition](../../../../docs/sdk-coverage.md#wf-01)

Browser `sdk-transport.spec.ts` workflow update with server-pushed system state, ACK, and unsupported-config NACK; `workflow-recovery.spec.ts` verifies pre-configuration logs are processed on first configuration and a failed configuration save leaves them unprocessed; `workflow-clock.spec.ts` verifies old backlog event timestamps survive while timeout deadlines use the current processing clock. `browser.spec.ts` verifies memory/IndexedDB nonce persistence and clearing on configuration replacement. `sdk-transport.spec.ts` verifies the server nonce is durable before ACK, advertised on same-document reconnect and reload, cleared by local preview configuration, that back-to-back server updates apply, persist their nonces, and ACK in order even when the first nonce write is delayed, that invalid graphs or duplicate workflow IDs NACK without replacing the last valid cached configuration/nonce, and that shutdown drains an active update while skipping a queued one; the browser suite passes 353/353. The `browser-demo:backend-config-resume` Nx target connected twice to the local Loop API, receiving the real versioned Web configuration once and no redundant update after a matching-nonce handshake (`platform/es/tests/browser/evidence/backend-config-resume-local.json`). The complete browser simulator matrix then passed 84 cases across Chromium, Firefox, and WebKit with three documented skips. Broader workflow semantics remain tracked under their individual IDs

Web Jest: sdk-transport.spec.ts, workflow-recovery.spec.ts, workflow-clock.spec.ts (+1); Recorded probe: backend-config-resume-local.json

### WF-02

[Capability definition](../../../../docs/sdk-coverage.md#wf-02)

Browser `workflow-actions.spec.ts` message/field/composition cases and `workflow-proto.spec.ts` regex-triggered capture. `shared-core` `3d86f46e` exports `native-generated-boolean-log.json`; `capture-es` `baa8cd6` executes identical Rust protobuf, event fields, clocks, actions, run states, and checkpoint recovery after every log. AND/OR/NOT composition agrees for missing `user`, accepted message, admin-field, blocked-field, and nonmatching cases (native `bd-workflows` 185/185, browser 382/382, Clippy and build pass). Broader matcher/operator differential coverage remains a gap

Web Jest: workflow-actions.spec.ts, workflow-proto.spec.ts

### WF-03

[Capability definition](../../../../docs/sdk-coverage.md#wf-03)

Browser `workflow-proto.spec.ts` numeric, version, sampled, message regex, and `workflow-json-path.spec.ts` structured-field regex action cases; `scripts/regex-lite-reference` generates `native-regex-lite-reference.json` from Rust regex-lite 0.1.9, historically exercised by the removed Web compatibility engine; the 360-test browser suite covers bounded hex escapes, ASCII POSIX classes, scoped/inline `i`/`m`/`s` flags, named group matching, and single-group extraction. `native-generated-sampled.json` now compares Rust protobuf/configuration, exact per-event rolls, threshold actions, run states, and checkpoint recovery against the TypeScript engine. `native-generated-numeric-field.json` additionally compares Rust double conversion for decimal, exponent, leading whitespace, hex-looking text, NaN, and missing fields against browser actions and recovered run states. Rust `shared-core` `b20bc10a` exports `native-generated-int-zero.json` and `native-generated-int-max.json`; browser `capture-es` `a921e3a` compares truncation, NaN-to-zero, saturation, invalid and missing values against native actions and checkpoint-restored run states (native `bd-workflows` 181/181, browser 373/373, build and Clippy pass). `shared-core` `9c6241a9` and `capture-es` `c48df78` add saved int/double Rust workflow fixtures: invalid saved values, candidate truncation, NaN, infinity, and one-ULP inequality produce the same actions and run states after every checkpoint restore (native 183/183, browser 375/375, build and Clippy pass). `native-generated-version-field.json` compares the native custom mixed numeric/text ordering with browser actions and checkpoint-restored run states. `native-generated-json-path.json` compares nested array traversal, missing paths, duplicate keys, Rust actions, run states, and checkpoint recovery (`shared-core` `068f84d0`). The `native-regex` fixture records Rust case-insensitive matching. Web verifies rejection of the Rust-only inline flag. The directory exporter also provides `portable-regex` for comparing the same inputs using syntax supported on both platforms. `native-generated-default-string-value.json` exposed and fixed a browser rejection of the native legacy empty-string default for an absent value oneof (`shared-core` `0c7a8497`; full browser suite 339/339 and native `bd-workflows` suite 173/173). `shared-core` `baddb29d` exports `native-generated-special-log-tags.json` from the native workflow engine; `capture-es` `228d1be` compares `log_level` and `log_type` special-tag actions, run states, and checkpoint recovery after every event. Browser protobuf compilation now applies native integer `log_level` comparison and direct `log_type` equality (including an ignored operator and legacy absent-value default), while double matchers on those names still read ordinary fields. Direct browser tests reject negative or saved-field `log_type` values and prevent a spoofed ordinary field from replacing the special tag. Native `bd-workflows` 193/193, browser 409/409, browser build, and Rust Clippy pass. `capture-es` `828baa2` adds an SDK-level generated-SPAN-log chain: a canonical `log_type = 8` rule emits one downstream metric while a normal log with a spoofed `log_type` field does not (full browser suite 410/410). Web tests cover JavaScript lookahead, backreferences, Unicode classes, Rust-only syntax rejection, and workflow actions. Browser RegExp runs synchronously without an SDK execution timeout

Web Jest: workflow-proto.spec.ts, workflow-conformance.spec.ts, generated-log-chaining.spec.ts, workflow-json-path.spec.ts, browser-regex.spec.ts; RTL: FilterCondition.spec.tsx

### WF-04

[Capability definition](../../../../docs/sdk-coverage.md#wf-04)

Browser `state-match.spec.ts` verifies scoped feature/global-state predicates on incoming logs, previous/new scoped-value state-change rules, no-op changes, strict int32 parsing, durable state-change metric/capture outputs, no synthetic log retention, and confirmed same-tab checkpoint recovery. `state-match.spec.ts` also checks a persistent-field metadata predicate, extraction, and dynamic metric tag on state-change triggers without retaining a synthetic log. `server-state.spec.ts` and `sdk-transport.spec.ts` cover scalar server-pushed state, system-scope matching, checkpoint persistence, and action gating; a three-engine simulator case observes the metric output. `workflow-conformance.spec.ts` compares native `native-generated-state-change.json` from `shared-core` `2308f55b`: feature-flag insert/update/removal after an ordinary log yields the same metric actions, run states, and checkpoint recovery (browser 347/347; native `bd-workflows` 177/177). `backend-preconfig-state-local.json` also verifies a server-delivered feature-state predicate produced a queryable capture after a pre-configuration exposure. Built-in global metadata parity, compound state values, broader backend state-change queries, and additional Rust differential fixtures remain gaps

Web Jest: state-match.spec.ts, server-state.spec.ts, sdk-transport.spec.ts (+1)

### WF-04A

[Capability definition](../../../../docs/sdk-coverage.md#wf-04a)

Browser `workflow-actions.spec.ts` verifies canonical `on_new_session`, first-log action ordering, once-per-session behavior, payload extraction, checkpoint recovery, and rejection of a false rule. `workflow-conformance.spec.ts` now compares `native-generated-new-session.json` from `shared-core` `6b4c7b7f`: native session-start and ordinary-log metric actions fire in order on the first log, do not repeat in the same session, reset on a new session ID, and match checkpoint-restored browser runs (browser 340/340; native `bd-workflows` 174/174). `workflow-session-recovery.spec.ts` verifies the durable SDK checkpoint fires the metric only on the first log, not after a proven same-tab reload, and again after explicit session reset (361 browser tests); broader Rust extraction differential coverage remains a gap

Web Jest: workflow-actions.spec.ts, workflow-conformance.spec.ts, workflow-session-recovery.spec.ts

### WF-05

[Capability definition](../../../../docs/sdk-coverage.md#wf-05)

Browser `workflow-actions.spec.ts` run/branch cases; `workflow-conformance.spec.ts` compares Rust-generated parallel, branch/loop, exclusive-reset, and saved-run-signature protobuf fixtures, event/action/run states, saved fields, and checkpoint recovery (`shared-core` `a7095c7f`). The branch/loop fixture exposed and fixed an exclusive-run error: when an active run looped back to the initial state, the browser processed the same next log through both it and the dormant initial run. Full branching combinations and saved-value loop differential coverage remain gaps `shared-core` `dc2b04ea` exports a fixed 128-event branch/loop oracle with native action-to-message invariants; `capture-es` `e751769` compares every action and run state after each log and after each Web checkpoint restore (`native-generated-long-branch-loop.json`). Native `bd-workflows` 186/186, browser 383/383, and modified-crate Clippy passed. `shared-core` `7f6df703` generates a fixed 128-event parallel/count oracle (three active runs maximum, two-hit transition) and asserts metric-to-message and multiplicity invariants. `capture-es` `91fb55e` compares all native actions/run states across every log and Web checkpoint restore; 187/187 Rust and 384/384 Web tests passed, with Rust Clippy clean.

Web Jest: workflow-actions.spec.ts, workflow-conformance.spec.ts; 128-event Rust/Web differential oracle: native-generated-long-branch-loop.json; 128-event parallel/count differential oracle: native-generated-long-parallel-count.json

### WF-05A

[Capability definition](../../../../docs/sdk-coverage.md#wf-05a)

Browser `workflow-actions.spec.ts` threshold, checkpoint, run-limit, timeout, and zero-count cases; `workflow-conformance.spec.ts` executes Rust-generated counted-rule protobuf, event, action, and run-state fixture with checkpoint recovery; broader differential coverage remains a gap `shared-core` `7f6df703` generates a fixed 128-event parallel/count oracle (three active runs maximum, two-hit transition) and asserts metric-to-message and multiplicity invariants. `capture-es` `91fb55e` compares all native actions/run states across every log and Web checkpoint restore; 187/187 Rust and 384/384 Web tests passed, with Rust Clippy clean.

Web Jest: workflow-actions.spec.ts, workflow-conformance.spec.ts; 128-event parallel/count differential oracle: native-generated-long-parallel-count.json

### WF-06

[Capability definition](../../../../docs/sdk-coverage.md#wf-06)

Browser `workflow-actions.spec.ts` count/duration and timeout boundary, action, validation, initial-state, and checkpoint-recovery cases, including independent processing/event clocks and zero-millisecond timeout acceptance/action timing, cross-checked with `shared-core/bd-workflows/src/workflow_test.rs::zero_state_timeout_fires_on_next_log` (`a6ac8423`, 188/188 native tests) and `capture-es` `fe4b634` (387/387 browser tests). `shared-core` `589ae2f9` exports `native-generated-zero-timeout.json`: five logs cover immediate transition on the next log, no duplicate firing, and a second run (189/189 native tests). `capture-es` `7f19343` compares the canonical protobuf, action sequence, run states, and checkpoint recovery after every event (388/388 browser tests). `workflow-clock.spec.ts` verifies SDK backlog processing and later timeout without changing historical event timestamps; `workflow-conformance.spec.ts` compares Rust-generated timeout and separate-clock protobuf fixtures from `shared-core` `6d47f933`, plus `native-generated-duration-limit.json` from `shared-core` `14d7c6fe`: exact-limit completion, expiry just beyond the limit, and a subsequent run agree in continuous and checkpoint-restored execution; `native-generated-matched-log-limit.json` from `shared-core` `49f6099e` also confirms the native engine suppresses the action on a match exceeding the run limit (browser 342/342; native `bd-workflows` 176/176). `capture-es` `b3d6983` adds an opt-in server-delivered timeout workflow and a three-engine browser case: after synthetic `pagehide`, a 300 ms elapsed deadline, and `pageshow`, the next log emits exactly one timeout metric in the same tab session; no metric appears before the log. The full Chromium/Firefox/WebKit matrix passed 100 runnable cases with five existing skips. Real OS page freezing/BFCache restoration and broader Rust-generated differential fixtures remain gaps

Web Jest: workflow-actions.spec.ts, workflow-clock.spec.ts, workflow-conformance.spec.ts; Rust/Web differential: native-generated-zero-timeout.json; 3-engine Playwright: browser.integration.spec.ts (WF-06)

### WF-07

[Capability definition](../../../../docs/sdk-coverage.md#wf-07)

Browser `workflow-saved-values.spec.ts` covers exact field/timestamp extraction, saved-field predicates, strict saved integer conversion, single-group regex capture from message/field values, and checkpoint recovery; `generated-log.spec.ts` covers same-transition saved references. `browser-regex.spec.ts` uses common-syntax capture cases from `native-regex-lite-reference.json`, including lazy repetition; `workflow-saved-values.spec.ts` verifies a lazy saved capture selects the later metric action after checkpoint recovery; `native-generated-saved-signature.json` compares Rust saved-field extraction, parallel run replacement order, effects, and checkpoint restoration after each event (`shared-core` `a7095c7f`, `capture-es` `94b99c8`). `native-generated-saved-value-match.json` compares Rust regex extraction, a later saved-value message predicate, metric action, and recovery (`shared-core` `4286835f`, `capture-es` `dbab549`). `native-generated-saved-int.json` and `native-generated-saved-double.json` compare native numeric saved-field parsing, subsequent metric actions, run states, and per-event checkpoint recovery (`shared-core` `9c6241a9`, `capture-es` `c48df78`). Unsupported syntax and multiple groups for saved-value extraction reject configuration; `workflow-proto.spec.ts` now verifies canonical protobuf configurations with one saved timestamp compile and two are rejected like Rust; the backend still validates saved-field regex using Rust syntax; broader differential fixtures and backend query remain gaps. Parallel-run signature replacement at capacity is tested

Web Jest: workflow-saved-values.spec.ts, generated-log.spec.ts

### WF-08

[Capability definition](../../../../docs/sdk-coverage.md#wf-08)

Browser `generated-log.spec.ts` covers matching-log action selection, fixed/current-log/UUID/arithmetic fields, missing/invalid values, and saved field/timestamp references. `generated-log-chaining.spec.ts` verifies canonical protobuf configuration, `_generate_log_id` matching-only attribution to a second workflow, omission from wire fields, and eight-generation recursion bound. `workflow-recovery.spec.ts` verifies protobuf action, field/type and generated action-ID persistence, canonical upload encoding, and interrupted-page recovery; `browser.spec.ts` verifies atomic consumption and bounded queue. `workflow-conformance.spec.ts` compares `native-generated-generated-log.json` from `shared-core` `03fb0e89`: saved/current fields, timestamp subtraction, missing-field omission, message/type/ID, run states, and per-event checkpoint recovery agree (browser 348/348; native `bd-workflows` 178/178). `native-generated-log-chain.json` from `shared-core` `f8ff63ce` and `capture-es` `7d4d9a3` verifies two native reinjection hops, generated-only matcher identity, downstream metric actions, ordinary-log exclusion, run states, and checkpoint recovery (native 184/184; browser 376/376; Clippy and build pass). The same Rust-exported protobuf fixture is now delivered by the WebSocket simulator with a final capture action: Chromium, Firefox, and WebKit each verified two generated-log reinjection hops, one downstream metric, three originally attributed uploaded logs, and matching-only field exclusion; the full browser matrix passed 109 tests with five known platform skips (`platform/es/tests/browser/evidence/native-generated-chain-browser-matrix.json`, 2026-10-31). `capture-es` `e71b151` adds a repeatable local browser/Loop API probe: the exact native workflow emits `trigger` → `derived` → `derived-again`, one `chained:1` action, and a real Timeline query returns all three logs with distinct event IDs, one tab ID, and no public `_generate_log_id` (`platform/es/tests/browser/evidence/backend-generated-chain-local.json`). The recursive probe uses a local SDK workflow override. A second temporary Web-only workflow delivered by the local Loop API generated a 145 ms SPAN log from start/end matches; without explicit capture, Timeline hydrated all three logs with distinct event IDs and one tab ID, and its measured-time histogram appeared in the Web/app-filtered chart (`platform/es/tests/browser/evidence/backend-measure-time-local.json`, 2026-10-31). The temporary workflow was removed. A second server-delivered two-flow workflow consumed its generated SPAN log in a generic match, emitted exactly one downstream counter action, and captured the three queryable logs without explicit capture; its Web/app-filtered chart returned count `1` and a measured-time histogram (`platform/es/tests/browser/evidence/backend-generated-reinjection-local.json`, 2026-10-31). This verifies one server-delivered reinjection hop. A temporary three-flow Web-only workflow delivered by the local Loop API then verified two generated SPAN reinjection hops, one downstream count action, and workflow capture without explicit capture; Timeline hydrated five ordered logs with original session/tab attribution, and the Web/app-filtered chart returned one count per probe run (`platform/es/tests/browser/evidence/backend-two-hop-local.json`, 2026-10-31). The temporary workflow was removed. A second server-delivered two-hop probe interrupted Chromium after the first generated output and workflow checkpoint committed to IndexedDB, then reloaded the same tab; the recovered output kept its event ID, completed the second hop, produced one downstream count action and capture, and appeared with all five logs in Timeline and a single recovery-minute chart point (`platform/es/tests/browser/evidence/backend-two-hop-recovery-local.json`, 2026-10-31). `capture-es` `828baa2` verifies that a generated SPAN log carries canonical type 8 into a second workflow while an ordinary field named `log_type` cannot spoof it (410/410 browser Jest). Ambiguous tab identity and other interruption boundaries remain gaps

Web Jest: generated-log.spec.ts, generated-log-chaining.spec.ts, workflow-recovery.spec.ts (+2); Recorded probes: native-generated-chain-browser-matrix.json, backend-generated-chain-local.json, backend-measure-time-local.json, backend-generated-reinjection-local.json, backend-two-hop-local.json, backend-two-hop-recovery-local.json

### WF-09

[Capability definition](../../../../docs/sdk-coverage.md#wf-09)

Browser `workflow-actions.spec.ts` unchanged/changed workflow and counted-run cases, including reordered checkpoint recovery; `workflow-conformance.spec.ts` executes the Rust-generated `native-generated-config-replacement.json` fixture (`shared-core` `5315ed27`, `capture-es` `eaebf07`) and matches unchanged delivery, counted progress, changed-protobuf reset, removal, and re-addition after both continuous and checkpoint-restored execution. `workflow-actions.spec.ts` also verifies a changed workflow resets while an unchanged sibling keeps its run and later metric action through checkpoint recovery (362 browser tests). `workflow-conformance.spec.ts` now compares a second Rust-generated fixture from `shared-core` `fdde86a1`: changed workflow A resets while unchanged sibling B keeps its partial count and completes after replacement, with checkpoint restoration after every step (368 browser tests; 180 native workflow tests). Debug-mode differences remain a gap

Web Jest: workflow-actions.spec.ts, workflow-conformance.spec.ts

### WF-10

[Capability definition](../../../../docs/sdk-coverage.md#wf-10)

Browser `browser.spec.ts` atomic log/capture/checkpoint/metric/Sankey output, processed-event markers, same-tab backlog isolation, atomic stream manifests and count checkpoints, rollback, leasing, and v1-to-v5 schema-upgrade tests; `workflow-recovery.spec.ts` SDK-level reload and metric claim; basic generated-log output durability and saved-value checkpoint recovery verified. `browser.spec.ts` now verifies independent 128-row/retention limits for tab snapshots and workflow checkpoints, preserves a recent checkpoint, and migrates untimestamped preview rows before aging them out; schema v7 adds a transactional pending-command outbox for action-only commands. `browser.spec.ts` verifies reopen, tab isolation, and retirement with the outcome log; `command.spec.ts` verifies a proven same-tab reload emits one attributed cancellation and does not reinvoke the handler (`capture-es` `ab0fdc3`, 395/395 Jest, 96 passing/3 skipped three-engine browser matrix). A Chromium simulator reload at `capture-es` `d71a65e` verifies action-only command cancellation under the original session and no handler reinvocation; the full three-engine matrix passed 97 runnable cases with five platform-specific skips. A server-delivered two-hop Chromium/Loop API probe interrupted after the generated-log output and workflow checkpoint transaction committed, then reloaded the same tab; cached configuration recovered the pending output and completed one downstream metric/capture with five queryable Timeline logs (`platform/es/tests/browser/evidence/backend-two-hop-recovery-local.json`, 2026-10-31). Recovery across ambiguous tab identity, other interruption points, and other action types remain gaps; external command side effects cannot be guaranteed exactly once. `shared-core` `dc2b04ea` exports a fixed 128-event branch/loop oracle with native action-to-message invariants; `capture-es` `e751769` compares every action and run state after each log and after each Web checkpoint restore (`native-generated-long-branch-loop.json`). Native `bd-workflows` 186/186, browser 383/383, and modified-crate Clippy passed. `shared-core` `7f6df703` generates a fixed 128-event parallel/count oracle (three active runs maximum, two-hit transition) and asserts metric-to-message and multiplicity invariants. `capture-es` `91fb55e` compares all native actions/run states across every log and Web checkpoint restore; 187/187 Rust and 384/384 Web tests passed, with Rust Clippy clean. `capture-es` `9c652ae` verifies v6-to-v7 migration preserves retained logs and checkpoint state before writing a pending command token (396/396 Jest); in-flight pre-v7 commands cannot be recovered retroactively.

Web Jest: browser.spec.ts, workflow-recovery.spec.ts; Chromium Playwright: browser.integration.spec.ts; 128-event Rust/Web differential oracle: native-generated-long-branch-loop.json; 128-event parallel/count differential oracle: native-generated-long-parallel-count.json

### WF-11

[Capability definition](../../../../docs/sdk-coverage.md#wf-11)

Browser `browser-regex.spec.ts` rejects unsupported syntax and `workflow-proto.spec.ts` rejects unsupported actions and duplicate saved-timestamp extensions, matching `shared-core/bd-workflows/src/config.rs::Transition::new` (`capture-es` `fe4b634`); `sdk-transport.spec.ts` verifies server-delivered invalid graphs and duplicate workflow IDs NACK before replacing the last valid cached configuration/nonce; remaining cases unverified

Web Jest: browser-regex.spec.ts, workflow-proto.spec.ts, sdk-transport.spec.ts

### WF-12

[Capability definition](../../../../docs/sdk-coverage.md#wf-12)

`platform/es/packages/browser/src/index.ts` (NACKs `debugWorkflows`) and `wire.ts` (no workflow-debug emission); `monorepo` `7e66a3882` adds source-keyed ClickHouse rows and query views; local manually constructed WebSocket replay yielded one row/count of 3 (`platform/es/tests/browser/evidence/backend-web-debug-dedup-local.json`); `monorepo` `51057cb86` adds a real-ClickHouse authenticated transition-count API integration test for a Web-targeted workflow: duplicate source rows count once, another source adds, and an unrelated app is excluded

Web SDK emission and authenticated UI unverified; authenticated rule-count API integration test passes with inserted Web source rows; backend cache/query tests and local source replay pass

### OUT-01

[Capability definition](../../../../docs/sdk-coverage.md#out-01)

Browser `workflow-actions.spec.ts` fixed counters, tagged histogram, exact-field/JSON-path value extraction, dynamic field/JSON-path/log-body/state tags, filtered multi-tag expansion, and first-workflow parallel metric action counting matching `shared-core/bd-workflows/src/engine_test.rs`; `metric-value.spec.ts` verifies action structural equality across tag ordering, `browser.spec.ts`/`workflow-recovery.spec.ts` durable outbox and extracted-value recovery, `upload.spec.ts` stable counter/histogram protobuf stats upload; local Loop API Web/app-filtered count and P50 histogram charts verified in `platform/es/tests/browser/verification.md` and `platform/es/tests/browser/evidence/histogram-chart.json` (P50 uses approximate buckets). A two-WebSocket concurrent counter upload returned one ACK and one retryable pending response; after stable-ID retry, the Web/app-filtered chart contained one count (`platform/es/tests/browser/evidence/concurrent-metric-upload-local.json`). The browser encoder sends one snapshot per stable metric ID (`upload.spec.ts`), and Loop API now rejects empty or multi-snapshot Web stats uploads before Redis or Kafka (`ingest_test.rs`), avoiding partial multi-snapshot retry duplication. `shared-core` `89eb1619` exports a native histogram workflow protobuf and asserts a field-extracted 2.5 sample with `source=web` (192/192 native workflow tests); `capture-es` `f4771ca` resolves the same browser action into that value and tag (391/391 browser Jest tests). A forced duplicate-delivery local probe with two distinct upload IDs produced chart value 2 from the same count payload (`platform/es/tests/browser/evidence/backend-forced-duplicate-metric-local.json`), so durable downstream metrics idempotence is unimplemented. `capture-es` `6654a88` / `platform/es/packages/browser/test/metric-multi-tag-limit.spec.ts` exercises the canonical workflow through the SDK with 129 feature states and verifies exactly 128 durable outputs, deterministic retained tags, an empty remainder, and one `metric_multi_tag_limit` diagnostic (397/397 browser tests and package build pass). `capture-es` `2b290bb` / `browser.integration.spec.ts` now withholds one workflow-counter stats ACK and verifies the browser retries the same upload UUID after the lease while the simulator applies one effect in Chromium, Firefox, and WebKit (3/3 focused; full suite 103 passed, 5 existing skips). A second simulator case withholds the first histogram stats ACK and verifies that Chromium, Firefox, and WebKit retry the same UUID while applying one inline sample of 42 (3/3 focused, 2026-10-31). A real local Loop API check sent one 42.5 histogram upload concurrently on two WebSockets; one in-progress response was retried with the same UUID, the Web/app-filtered chart gained one approximate P50 point, and the decoded ClickHouse DDSketch contained exactly one sample (`platform/es/tests/browser/evidence/backend-concurrent-histogram-upload-local.json`). Persistent Redis completion-marker failure after Kafka acceptance and later retry remains a downstream idempotence gap. A temporary server-delivered measure-time workflow emitted a 145 ms browser histogram action, received one stats ACK, and produced an approximate 145.54 ms P10 point in the Web/app-filtered local chart after rollup (`platform/es/tests/browser/evidence/backend-measure-time-local.json`, 2026-10-31). The canonical workflow proto has no separate time-metric action; timing values can be extracted into histograms

Web Jest: workflow-actions.spec.ts, metric-value.spec.ts, metric-multi-tag-limit.spec.ts, workflow-conformance.spec.ts, browser.spec.ts (+2); Rust/Web differential: native-generated-histogram.json; Rust test source: engine_test.rs, ingest_test.rs; Recorded probes: concurrent-metric-upload-local.json, backend-concurrent-histogram-upload-local.json, backend-forced-duplicate-metric-local.json, backend-measure-time-local.json, and backend-generated-reinjection-local.json; browser.integration.spec.ts OUT-01 lost-counter-ACK and lost-histogram-ACK retries (2026-10-31)

### OUT-02

[Capability definition](../../../../docs/sdk-coverage.md#out-02)

Browser `sankey.spec.ts` verifies canonical extraction/action compilation, Rust SHA-256 path ID, per-run FIFO trimming and checkpoint recovery, atomic IndexedDB path/counter output, bounded queue, stable intent retry, server drop, and SDK processing. The full `browser.integration.spec.ts` matrix passes 42/42 across Chromium, Firefox, and WebKit, including uploaded `start,done` nodes, `_path_id` counter tag, and lost-ACK retry with the same upload ID and one server path. `platform/es/tests/browser/evidence/sankey-chart.json` verifies a queryable local Loop API `start → done` path (value 2) after Web-only workflow `e5Tq` was delivered to the browser. The backend `monorepo` `2da1e784c` Web-targeted funnel conversion test uses two generic log steps and verifies each emits a distinct synthetic counter action (focused Bazel test, formatter, and Clippy pass). `capture-es` `8d46f21` and `platform/es/tests/browser/evidence/backend-funnel-local.json` verify a temporary deployed Web-only funnel: exact server-generated metric IDs arrived in browser configuration, unique start/done messages emitted and acknowledged one count each, and the Web/app-filtered local chart reported 1 → 1 after stats rollup. The task-owned workflow was stopped/deleted and NotFound confirmed. `shared-core` `fa657979` exports the native Sankey workflow protobuf and output after fixed, looped, and field-extracted steps (191/191 native workflow tests). `capture-es` `5d78943` feeds the same steps through the browser engine and compares the extracted nodes and SHA-256 path ID, including checkpoint recovery midway (390/390 browser Jest tests). Longer funnel paths, authenticated UI rendering, and additional native/browser Sankey cases remain gaps

Web Jest: sankey.spec.ts, workflow-conformance.spec.ts; Rust/Web differential: native-generated-sankey.json; 3-engine Playwright: browser.integration.spec.ts; Recorded probe: backend-funnel-local.json

### OUT-03

[Capability definition](../../../../docs/sdk-coverage.md#out-03)

Browser `workflow-actions.spec.ts` verifies canonical `ActionStartTracing` parsing, overlapping workflow trace leases, run completion, checkpoint recovery, session rotation, configuration removal, and streaming carryover. `workflow-conformance.spec.ts` compares `native-generated-tracing.json` from `shared-core` `d833da38`: start action, active-trace status, run completion, later restart, and checkpoint recovery agree (browser 349/349; native `bd-workflows` 179/179). `BrowserCapture.isTracingActive()` exposes workflow trace state. `span.spec.ts` verifies manual start/end logs with native `SPAN` type, parent ID, result, duration, once-only end, persistence, and canonical upload encoding. `capture-es` `5058e2c` adds `browser-demo:backend-span` and `platform/es/tests/browser/evidence/backend-span-local.json`: the real local Loop API acknowledged four browser span logs, and Timeline hydration returned parent/child start/end records in order with original event IDs, shared session/tab attribution, child parent ID, and success results. Automatic trace context propagation, unended-span cleanup, and dedicated backend trace visualization remain gaps `capture-es` `ca38cfd` (evidence commit `1a850d4`) / `backend-transport-serial-local.json` verifies current-source Chromium configuration delivery and explicit span capture through the real local Loop API, then four queryable ordered `SPAN` logs with original event IDs and parent/child attribution (2026-10-31).

Web Jest: workflow-actions.spec.ts, workflow-conformance.spec.ts, span.spec.ts; Recorded probe: backend-span-local.json; real local Loop API Timeline hydration: backend-transport-serial-local.json

### NET-01

[Capability definition](../../../../docs/sdk-coverage.md#net-01)

Browser `sdk-transport.spec.ts` verifies bounded snapshot application, reads, cached recovery, handshake nonce, ACK after storage, and NACK without mutation; local backend delivery of a dynamic runtime snapshot remains unverified Inbound WebSocket responses now await the prior handler before applying the next configuration/runtime update; the 404-test SDK suite and focused cross-browser configuration check pass. `capture-es` `ca38cfd` (evidence commit `1a850d4`) / `backend-transport-serial-local.json` verifies current-source Chromium configuration delivery and explicit span capture through the real local Loop API, then four queryable ordered `SPAN` logs with original event IDs and parent/child attribution (2026-10-31).

Web Jest: sdk-transport.spec.ts; gap: live backend runtime delivery; real local Loop API Timeline hydration: backend-transport-serial-local.json

### NET-01A

[Capability definition](../../../../docs/sdk-coverage.md#net-01a)

`capture-es` `f0a514a` applies the key to established WebSocket reconnect timing, with a focused delay-change test; other Web operational runtime keys remain unimplemented

Web Jest: transport.spec.ts and sdk-transport.spec.ts (392 unit tests and build pass); gap: live backend key update

### NET-01B

[Capability definition](../../../../docs/sdk-coverage.md#net-01b)

Browser `remote-flush.spec.ts` verifies remote selection, no-intent capture, invalid-buffer rejection, and streaming recovery; `browser.integration.spec.ts` verifies binary WebSocket delivery and direct upload in all three test engines; backend remote-command query remains a gap

Web Jest: remote-flush.spec.ts; 3-engine Playwright: browser.integration.spec.ts

### NET-02

[Capability definition](../../../../docs/sdk-coverage.md#net-02)

Browser `transport.spec.ts`, `upload.spec.ts`, `sdk-transport.spec.ts`; Loop API validates SDK keys; local `backend-smoke` verifies duplicate stats and log acknowledgements, and Timeline query verifies one log from two sequential uploads. Atomic pending claims in `monorepo` `88ba5150a` (logs) and `f973e739b` (stats) exclude simultaneous Web ingesters while Redis is healthy; both paths fail closed when the initial claim fails, with real-Redis concurrent-claim tests. `monorepo` `94dd45dd7` preserves mandatory Web stats deduplication when the native rollout flag is zero and tests that Redis claim failure does not ingest. Local two-WebSocket probes in `platform/es/tests/browser/evidence/concurrent-log-upload-local.json` and `concurrent-metric-upload-local.json` each got one pending response followed by a stable-ID retry ACK; Timeline returned exactly one log and the count chart reported one metric. Loop API rejects Web stats uploads unless they contain exactly one snapshot before any dedup claim or ingestion, matching the browser uploader; `ingest_test.rs` and `upload.spec.ts` verify both sides. `monorepo` `b7908aa6e` rejects empty Web log and stats upload IDs before Redis or Kafka/metrics ingestion, closing a dedup bypass for logs and a shared empty Redis key for stats; the focused Bazel tests each ran one case, and modified-crate Clippy passed. Native uploads retain their existing ID handling. `capture-es` `9099dfe` bounds each capture upload to the WebSocket frame limit and reuses stable chunk IDs after IndexedDB recovery; `upload.spec.ts` covers this client behavior, and `capture-es` `80de35c` verifies local backend deduplication of the first chunk after a lost ACK: seven chunks produced exactly 40 queryable logs and 40 distinct event IDs. `capture-es` `2d33d73` verifies a lost ACK for chunk 3 with exact queryable deduplication of all 40 events. `monorepo` `54e1210b1` gives each Web log upload a unique Redis claim token and renews its 120-second lease every 30 seconds only while that token still owns the key. The atomic compare-and-expire primitive passed a real-Redis test for matching, wrong, and missing claims; Loop API tests cover continued renewal, lost ownership, and the Web log upload path. This prevents ordinary long-running log ingestion from letting the claim expire while Redis remains available. `monorepo` `9b7d64cdf` applies the same token-owned 30-second lease renewal to Web metrics uploads; seven focused Nextest cases pass, including an in-flight claim-token check against real Redis and paused-clock renewal/ownership tests, and modified-crate Clippy passes. `monorepo` `24b7d001f` retries transient Web metrics completion-marker failures up to three times while holding the claim; a focused ingestion test confirms a stable-ID retry does not resubmit metrics after the second marker attempt succeeds, and modified-crate Clippy passes. Metrics and log claims can still expire during a Redis outage longer than the 120-second TTL. A `context.setOffline` trigger/reconnection test passes in Chromium, Firefox, and WebKit without synthetic pagehide/pageshow, retaining the original session and exactly one uploaded trigger. A second three-engine check changes network availability while the tab is idle, verifies the existing socket closes within the uploader tick, then reconnects without rotating its session; Firefox again emits no offline event under Playwright emulation. The complete browser matrix passed 96/99 cases at `capture-es` `fe4b634` (three existing skips; recorded at `0b722df`). `capture-es` `c6c174b` verifies HTTPS/WSS configuration delivery and retained-plus-trigger upload in Chromium, Firefox, and WebKit with a temporary local certificate (`browser-demo:tls-smoke`); the default plain-localhost route also passes a three-engine configuration check. `monorepo` `699fda3f8` retries a transient Redis completion-marker write failure after Kafka up to three times before ACK; a focused test proves a later stable-ID retry does not produce a second Kafka message when the second marker attempt succeeds, and the Web log upload test group plus modified-crate Clippy pass. Production certificate/deployment verification, persistent completion-marker failure after Kafka, renewal failure lasting past the claim TTL, and physical network-loss behavior remain gaps `capture-es` `0d57903` deliberately sent identical Web log bytes under two distinct acknowledged upload IDs; local Timeline hydration returned one matching log with the original event ID, and app discovery found Web `browser-demo` 1.0.0 (`platform/es/tests/browser/evidence/backend-forced-duplicate-log-local.json`). This tests queryable-log deduplication after duplicate delivery, but not persistent Redis marker failure or Kafka-once production. `platform/es/tests/browser/evidence/backend-forced-duplicate-metric-local.json` deliberately sends the same count payload with two distinct acknowledged upload IDs: a Web-only `browser-demo` chart that was empty before the probe reports value 2 in its minute afterward, without query error or cardinality overflow. `monorepo` `4ff4c3350` now assigns each accepted Web metric a source ID derived from its stable upload UUID and original metric position, and each Web workflow-debug payload a stable source ID. Web batches bypass the ingress mini-merger so those IDs survive into queued Kafka protobufs; native batches keep their existing aggregation path. The full `loop-api-insights` and `loop-api-insights-traits` tests, package Clippy, `just protos`, and `just check-protos` pass. `monorepo` `5ee0dd0d0` and `499871985` add source-keyed Web counter/histogram tables, deduplicated query views, and merge-worker routing that preserves native aggregation. Merge-cache, real-ClickHouse, insight-query, and modified-crate Clippy checks pass. Local WebSocket counter and histogram uploads replayed after deletion of only their own Redis completion markers returned one `FINAL` row per source, a count-chart value of one, and a decoded histogram bucket count of one (`platform/es/tests/browser/evidence/backend-web-source-dedup-local.json`). `monorepo` `7e66a3882` adds source-keyed Web workflow-debug rows and a native-plus-Web `FINAL` query view; ClickHouse, insight query, and merge-cache tests pass. A real local WebSocket replay after deleting only its Redis marker returned one workflow-debug source row and a scoped transition count of 3 in the query view (`platform/es/tests/browser/evidence/backend-web-debug-dedup-local.json`). This verifies queryable metric and workflow-debug deduplication for the tested sources. `monorepo` `51057cb86` tests the authenticated transition-count API against real ClickHouse Web rows, including duplicate sources and Web app filtering; authenticated UI rendering, prolonged claim expiry, mixed backend-version rollout, and broader failure recovery remain gaps.

Web Jest: transport.spec.ts, upload.spec.ts, sdk-transport.spec.ts; 3-engine Playwright: browser.integration.spec.ts including idle offline socket suspension/reconnection; recorded local dedup probes in Evidence; local HTTPS/WSS: browser-demo:tls-smoke; recorded local duplicate-delivery probes: backend-forced-duplicate-log-local.json and backend-forced-duplicate-metric-local.json; Redis lease integration: crates/bd-redis:redis-test; Loop API log upload tests: loop-api/loop-api:test; metrics upload tests: loop-api/loop-api-insights:test (seven Web lease cases and marker-retry case); modified-crate Clippy; authenticated Web workflow-debug API integration: loop-api/loop-api:test (focused test and package Clippy)

### NET-03

[Capability definition](../../../../docs/sdk-coverage.md#net-03)

Browser `upload.spec.ts` covers intent-before-upload, explicit drop, stable-ID retry and bounded transport rejection; `sdk-transport.spec.ts` covers workflow-action intent; local Loop API Timeline query in `platform/es/tests/browser/verification.md` confirms accepted intent produced queryable logs. Post-trigger streaming bypasses intent by protocol. `capture-es` `636d59e` verifies unit-level multi-buffer intent count/bytes, unique upload membership, and ACK cleanup against canonical protobuf frames (405/405 browser Jest). `capture-es` `7d0598c` verifies the server-delivered two-buffer intent and cross-tab upload in Chromium, Firefox, and WebKit (115 passed, five existing skips in the full simulator matrix). The `capture-es` `aae437b` local PoC reran the multi-buffer and two-tab simulator cases in all three engines (6/6; `platform/es/tests/browser/evidence/local-poc-validation.json`). Real-backend multi-buffer accounting and physical network-loss behavior remain gaps; synthetic pagehide/pageshow and browser-emulated network-offline upload recovery pass the three-engine `browser.integration.spec.ts`; `transport.spec.ts` verifies `ErrorShutdown` retry-after and unauthenticated-key retry suppression Browser transport now bounds outbound queue count as well as bytes (256 frames/2 MiB by default), and inbound work to 128 frames/2 MiB; `transport.spec.ts` verifies saturation diagnostics and inbound socket closure.

Web Jest: upload.spec.ts, sdk-transport.spec.ts, transport.spec.ts, buffer-config.spec.ts (multi-buffer intent); 3-engine Playwright: browser.integration.spec.ts including multi-buffer case (full matrix 115 passed, 5 skipped); transport.spec.ts inbound/outbound queue count/byte cases (2026-10-31)

### NET-04

[Capability definition](../../../../docs/sdk-coverage.md#net-04)

The recorded PoC used Android workflow targeting, capability version 41, and browser-detected OS metadata.

The current SDK sends `platform=web` over Loop API's framed MUX with zlib response decoding. Loop API requires an origin-bound Web SDK key for the Web handshake. Browser-specific contract; canonical bindings, `client-proto.spec.ts`, `transport.spec.ts`, and `sdk-transport.spec.ts` cover bounded framing/queue, authentication, reconnection, and SDK wiring. `browser.integration.spec.ts` verifies two-tab capture and repeated same-document initialization with exactly one live simulator socket in Chromium, Firefox, WebKit, and installed Edge 156.0.4314.50 (4/4 focused; 129/129 runnable cases across four engines); `session-api.spec.ts` verifies a second namespace is rejected while one SDK is live and allowed after shutdown; `platform/es/tests/browser/verification.md` records simulator and local Loop API two-tab runs. `monorepo` `e43bf92fb` includes default-off WebSocket mux, Web targeting, Envoy HTTP/1 upgrade smoke, bounded auth/framing tests, Clippy, and affected Loop API suites. `capture-es` `0dac844` verifies a capture above the 1 MiB single-message limit produces multiple uploads with all 40 retained logs in Chromium, Firefox, and WebKit (3/3). `capture-es` `c6c174b` adds `browser-demo:tls-smoke`: temporary HTTPS/WSS simulator delivery and capture upload pass in Chromium, Firefox, and WebKit; this does not validate a production certificate. An iOS 18.3 Safari Simulator capture/upload smoke is recorded in `ios-safari-current.json`, while physical-device and desktop Safari WSS checks remain gaps `capture-es` `ca38cfd` / `transport.spec.ts` verifies ordered async inbound response handling, bounded frame count and bytes, and closure/discard on overload. The full 403-test SDK and 103-passed/5-skipped three-engine simulator suites passed after serializing responses; a final count-bound change passed 404 SDK tests, six focused cross-browser configuration/command cases, and a repeated three-engine HTTPS/WSS smoke. Sustained inbound flood behavior remains a gap. `capture-es` `ca38cfd` (evidence commit `1a850d4`) / `backend-transport-serial-local.json` verifies current-source Chromium configuration delivery and explicit span capture through the real local Loop API, then four queryable ordered `SPAN` logs with original event IDs and parent/child attribution (2026-10-31).

Web Jest: client-proto.spec.ts, transport.spec.ts, sdk-transport.spec.ts (+1); 4-engine Playwright: browser.integration.spec.ts; local HTTPS/WSS: browser-demo:tls-smoke; transport.spec.ts ordered/inbound-overflow cases and focused three-engine browser verification (2026-10-31); real local Loop API Timeline hydration: backend-transport-serial-local.json

### CMD-01

[Capability definition](../../../../docs/sdk-coverage.md#cmd-01)

Browser `command.spec.ts` verifies canonical `ActionRunCommand` and `MatchRunCommand` parsing, typed arguments, bounded one-per-key execution with a five-second deadline, missing/throwing handlers, abort on shutdown, protected native-shaped span outcome logs, and no recursive invocation from those logs. `platform/es/scripts/browser-consumer-smoke.mjs` checks exported handler typing. `direct-command.spec.ts` verifies in-document server command ID deduplication, an Applied Accepted ACK before handler invocation, and stable sequence-2 terminal/no-attachment updates. `monorepo` `8fc308bd6` gates command targeting, BDTail delivery, and update acceptance on Web capability version 1 without raising native version floors; focused Rust tests and Clippy pass. One local Loop API result query returned `echo: hello-web` for a live Web registration (`platform/es/tests/browser/evidence/direct-command-local.json`); `direct-command.spec.ts` covers Retryable and Retired dispositions, same-owner terminal update recovery after document handoff, and a failed terminal update for an interrupted handler without duplicate execution. A bounded `sessionStorage` outbox and a command owner preserved only by proven same-tab navigation support this behavior; the Chromium simulator reload test confirms a lost terminal ACK is retried on a second connection with the original owner. A local Loop API probe withheld all terminal ACKs on the first connection; after reload, the original owner retried the same Completed update on a second connection and `bd command status` returned a queryable `echo: backend-reload` result (`platform/es/tests/browser/evidence/backend-command-reload-local.json`). Firefox and WebKit split conservatively on full navigation where continuity cannot be proven. Browser restart, ambiguous tab duplication, physical network interruption, and broader backend outcomes remain gaps

Web Jest: command.spec.ts, direct-command.spec.ts; Recorded probe: direct-command-local.json, backend-command-reload-local.json

### CMD-02

[Capability definition](../../../../docs/sdk-coverage.md#cmd-02)

Browser `command.spec.ts` verifies a matcher waits for its own trusted outcome token, ignores a forged completion log, applies an outcome predicate and persisted cooldown, and abandons a pending traversal with a cancellation log on confirmed same-tab reload. Live session rotation aborts handlers and attributes cancellation to the original session. `capture-es` `d3b2172` adds a command-result → later log → metric action chain: a log before trusted completion has no effect, a later log emits one metric, and a proven same-tab reload after completion restores the next state without replaying the command or metric (focused command suite 11/11, TypeScript check and format pass). `shared-core` `bf1f8a24` exports a canonical protobuf command-chain fixture with native run states and output actions through trusted completion and a later log (190/190 native workflow tests). `capture-es` `83a4a71` compares each step against the browser engine, including restored checkpoint execution (389/389 browser Jest tests). `shared-core` `c17bdab2` extends the fixture through a cooldown-blocked attempt, a second command after cooldown, cancellation, and another blocked attempt; `capture-es` `c96943e` matches native actions and run states in continuous and checkpoint-restored execution. The comparison exposed and fixed a parked-traversal bug on browser cancellation (190/190 native workflow tests, 389/389 browser Jest tests, browser build and Rust Clippy pass). Action-only command triggers now persist a pending token with workflow progress; a proven reload records an attributed cancellation and retires the token atomically without rerunning the handler (`capture-es` `ab0fdc3`, `browser.spec.ts`, `command.spec.ts`, 395/395 Jest, 96 passing/3 skipped three-engine browser matrix). A Chromium simulator reload at `capture-es` `d71a65e` verifies one `sdk_restart` cancellation under the original session and one JavaScript handler invocation; the full three-engine matrix passed 97 runnable cases with five platform-specific skips. External side effects are not exactly-once; broader backend outcome/query checks remain gaps

Web Jest: command.spec.ts, workflow-conformance.spec.ts; Chromium Playwright: browser.integration.spec.ts; Rust/Web differential: native-generated-command-chain.json

### CMD-04

[Capability definition](../../../../docs/sdk-coverage.md#cmd-04)

`bdfe/libs/workflows/feature-shell/src/rules/RuleRunCommand/commandsForWorkflow.ts` filters native well-known commands and non-Web registrations from Web-targeted workflow authoring, retaining registered commands that cover every selected platform and app (or explicitly target any app); focused command-selection tests and a React Testing Library picker interaction pass in the 64-test workflow feature-shell suite. Web lacks native profiler APIs

### ERR-02

[Capability definition](../../../../docs/sdk-coverage.md#err-02)

The recorded setup used staging credentials.

`platform/es/packages/browser/src/issue-report.ts`

Test-shop staging Issues grouped two handled reports; SDK Jest verifies stack frames, metadata, and session attribution

### ERR-04

[Capability definition](../../../../docs/sdk-coverage.md#err-04)

`platform/es/packages/browser/src/upload.ts`

SDK Jest verifies intent, ACK, and retry across reload; test-shop staging Issues grouped handled errors, uncaught exceptions, and unhandled rejections

### REPLAY-01

[Capability definition](../../../../docs/sdk-coverage.md#replay-01)

[SDK scheduling and replay logging](../../packages/browser/src/index.ts)

[sdk-transport.spec.ts](../../packages/browser/test/sdk-transport.spec.ts) verifies registration, exact binary output, runtime cadence, page suspension and event-driven recording. [host-impact.spec.ts](../../packages/browser/test/host-impact.spec.ts) checks idle scheduling, cancellation and backoff.

### REPLAY-02

[Capability definition](../../../../docs/sdk-coverage.md#replay-02)

[Example wireframe recorder](../../examples/browser/wireframe.ts)

[sdk-transport.spec.ts](../../packages/browser/test/sdk-transport.spec.ts) checks that the example omits blocked elements. Other recorders must implement their own masking.

### REPLAY-04

[Capability definition](../../../../docs/sdk-coverage.md#replay-04)

[Example wireframe recorder](../../examples/browser/wireframe.ts)

[sdk-transport.spec.ts](../../packages/browser/test/sdk-transport.spec.ts) verifies viewport and control encoding for the example recorder.

### DEV-01

[Capability definition](../../../../docs/sdk-coverage.md#dev-01)

`platform/es/packages/browser/src/index.ts`, `platform/es/packages/browser/src/workflow-debug.ts`

SDK Jest covers code requests, temporary workflow configuration, counts, and detach; staging attached to test-shop and displayed one match on each checkout step

### DEV-02

[Capability definition](../../../../docs/sdk-coverage.md#dev-02)

Browser `onDiagnostic` reports storage, transport, upload, and config losses. `diagnostic-callback.spec.ts` verifies a throwing host callback cannot interrupt IndexedDB fallback or later logging and `getStatus().diagnosticCounts` records losses even without a callback. Injected IndexedDB failure and blocked-upgrade browser tests verify the diagnostic count, memory fallback, and continued capture/upload in Chromium, Firefox, and WebKit (3/3 for each case). Status also exposes connection, persistence, and sleep state. Counts are document-local and capped; persistent, per-category loss totals and broader diagnostic acceptance remain gaps

Web Jest: diagnostic-callback.spec.ts

### DEV-03

[Capability definition](../../../../docs/sdk-coverage.md#dev-03)

`platform/es/packages/browser/src/index.ts`, `platform/es/packages/browser/src/wire.ts`

Web Jest: sdk-transport.spec.ts verifies stream matching, filtered fields, backpressure, and subscription refresh/removal; live Loop API and CLI run pending

### DIST-01

[Capability definition](../../../../docs/sdk-coverage.md#dist-01)

Browser `platform/es/scripts/browser-consumer-smoke.mjs` and Nx `@bitdrift/browser:consumer-smoke` verify an isolated offline tarball install, Node/SSR-safe import, public workflow typings, package license, and production-file selection. The tarball now exports exactly one minified ESM JavaScript bundle (`dist/browser.js`) alongside TypeScript declarations; the isolated consumer import and compile pass. Rechecked at `capture-es` `c148e9b` after the cancellation fix and four-engine simulator run: package build and isolated SSR import/TypeScript compile passed (43 package files, 142,144 compressed bytes). Browser package is still a private `0.0.0` preview; iOS 18.3 Safari Simulator initialization/configuration/capture/upload smokes passed, including the current SDK bundle (`platform/es/tests/browser/evidence/ios-safari-current.json`, `e50e575`), but registry publication, versioning, physical-device/desktop Safari release smoke, and downstream application install remain gaps

Offline consumer tarball/SSR smoke: @bitdrift/browser:consumer-smoke; iOS 18.3 Simulator probes: ios-safari-smoke.json, ios-safari-current.json; Gap: registry and desktop Safari/physical-device release smoke

### DIST-02

[Capability definition](../../../../docs/sdk-coverage.md#dist-02)

The recorded Web baseline does not specify a hard bundle-size ceiling.

Browser `platform/es/scripts/browser-size.mjs` / Nx `browser-demo:size` and `platform/es/tests/browser/size-report.md`: 277,212 B minified, 76,397 B gzip, 66,280 B Brotli (`capture-es` `f4771ca`) with configured filters, the same-tab direct-command outbox, server-pushed state, numeric startup-limit validation, durable configuration version nonces, serial server configuration application, graph validation before cache replacement, shutdown draining of configuration updates, and lazy regex capture/substitution, plus approximate subsystem attribution. `platform/es/scripts/browser-performance.mjs` / Nx `browser-demo:performance` and `platform/es/tests/browser/performance-report.md` record startup, sequential throughput, main-thread delay, IndexedDB API write counts/bytes, and storage estimates in Chromium 128, Firefox 128, and WebKit 18 for logging, filtering, generic workflow, and their combination (1,000 logs each; raw JSON saved). A 10,000-log combined filter/workflow run completed in 51.7 s Chromium, 23.3 s Firefox, and 14.5 s WebKit after replacing per-log full-store scans with transactional retained-byte accounting and overflow-only output scans (`performance-stress-10k.json`); `browser.spec.ts` verifies the hot path avoids those scans. A current-source 10,000-log repeat in `performance-repeat-10k.json` reproduced a Firefox maximum timer delay of 509 ms with workflow/counter output; `performance-logging-10k.json` measured 732 ms without workflow evaluation, so the workflow is not required for the pause. The headless timer cannot attribute the pause to SDK code, IndexedDB, GC, or browser scheduling; foreground profiling and a latency bound remain gaps. Fresh-context current-source logging/workflow runs after per-buffer limits are recorded in `performance-buffer-limit-logging.json` and `performance-buffer-limit-workflow.json` (1,000 logs per engine, with startup, throughput, main-thread delay, and API write volume). An opt-in current-source Chromium 128 run sampled the whole page JavaScript heap every 100 ms through DevTools during 10,000 combined filter/workflow logs: 15.1 MiB sampled peak, 7.0 MiB after shutdown, 193 logs/s, 1.6/7.5 ms P99/max timer delay, and 10,002 IndexedDB write transactions (`performance-memory-10k-chromium.json`). This is not an SDK-only or browser-process peak. Physical writes, CPU, sustained long-running stress, cross-engine/physical-device memory, and physical-device Safari performance remain gaps. A current-source 1,000-log combined filter/workflow benchmark after idle network reconciliation is recorded in `performance-network-tick-1k.json`: startup 4.8/69/6 ms and 1,136/794/1,757 logs/s in Chromium/Firefox/WebKit, with 1,002 IndexedDB write transactions per engine; this does not measure idle WebSocket CPU cost. `capture-es` `f08bd53` adds an iOS 18.3.1 Safari Simulator probe with 1,000 sequential logs and 1,000 generic-workflow counter actions: 34 ms startup after module load, 1,151 logs/s, 1/1 ms sampled P99/max timer delay, 1,001 IndexedDB write transactions, 369,890 encoded log-put bytes, and no SDK diagnostics (`performance-ios-safari-simulator.json`). The origin-wide storage estimate includes a prior probe; this does not establish physical-device latency, CPU, peak memory, or physical writes. The updated simulator passed 96/99 Chromium/Firefox/WebKit integration cases (three existing skips). The bounded-staging source measures 280,935 B minified, 77,171 B gzip, and 66,802 B Brotli. Fresh 1,000-log raw/workflow benchmarks in `performance-staging-limit-logging.json` and `performance-staging-limit-workflow.json` record startup, throughput, timer delay, sampled Chromium heap, and IndexedDB writes in all three engines; the sequential benchmark does not saturate staging. Bounded state-change staging raises the current bundle to 281,717 B minified, 77,304 B gzip, and 66,941 B Brotli; state-overload behavior is tested with an injected stalled write rather than a throughput benchmark. Ordered bounded inbound WebSocket handling and outbound frame-count limits raise the bundle to 283,126 B minified, 77,589 B gzip, and 67,333 B Brotli; `browser-demo:size` at `capture-es` `445f56d` reproduced those exact numbers and subsystem attribution (`evidence/size-current.json`). The special-tag workflow matcher at `capture-es` `228d1be` measures 283,529 B minified, 77,633 B gzip, and 67,217 B Brotli with updated subsystem attribution in that same size file; the 1,000/10,000-log performance figures below predate this 403 B change. A fresh 1,000-log combined filter/workflow run on that source measured startup 4.9/71/7 ms, throughput 1,107/705/1,669 logs/s, P99/max timer delay 0.8/0.8, 6/7, and 2/2 ms in Chromium/Firefox/WebKit, 1,002 IndexedDB write transactions per engine, and 7.60 MiB sampled Chromium whole-page heap peak (`evidence/performance-current-combined-1k.json`, 2026-10-31). A current-source 10,000-log combined filter/workflow repeat (`capture-es` `b6069ea`, `platform/es/tests/browser/evidence/performance-current-combined-10k.json`, 2026-10-31) measured 188/420/618 logs/s and 10,002 IndexedDB write transactions each in Chromium/Firefox/WebKit, with sampled Chromium whole-page heap peaking at 15,700,544 B. Firefox showed a 504 ms maximum timer gap; the earlier logging-only run showed a similar spike, so the cause is unassigned. Sustained CPU, process memory, physical writes, and foreground Firefox profiling remain unmeasured.

Size: browser-demo:size, size-report.md, size-current.json; performance: browser-demo:performance, performance-current-combined-1k.json, performance-network-tick-1k.json, performance-memory-10k-chromium.json, performance-ios-safari-simulator.json; gap: process peak memory, idle-connection CPU, foreground latency, sustained stress; performance-staging-limit-logging.json and performance-staging-limit-workflow.json (2026-10-31)

### INT-01

[Capability definition](../../../../docs/sdk-coverage.md#int-01)

`bdfe/libs/proto/src/platform/{constants,fromDTO,toDTO,types}.ts`, generated `platform_pb`, `PlatformSelector.spec.tsx`, `PlatformIcon.spec.tsx`, `PlatformLabel.spec.tsx`, and `RuleFlushOutput.spec.tsx` (INT-01). React Testing Library verifies a Web app target round-trip, readable Web label/browser icon, and a captured Web session row linking to its timeline with workflow attribution. `bdfe` `b94925641` and `b1d1d98f8` add `workflow-web.spec.ts`, which opens, saves, and reopens a complete workflow DTO and preserves its Web app target and generic message matcher; all 59 `workflows-api` Jest tests, lint, and `explorations:tsc` pass. `bdfe` `70ea0db67` adds React Testing Library coverage for Web-targeted workflow chart filters and saved Web issue-query filters, including native-only links after Web apps become known; all 363 `explorations-feature-shell` tests, lint, and `explorations:tsc` pass. The `ui-base` suite passes 190 tests; local backend app discovery is verified in `platform/es/tests/browser/verification.md`. An authenticated full workflow/chart/session UI journey remains a gap because the local Explorations app redirects to login

UI RTL: PlatformSelector.spec.tsx, PlatformIcon.spec.tsx, PlatformLabel.spec.tsx (+1), WorkflowCharts.spec.tsx, useIssueListSearch.spec.tsx; Web workflow DTO: workflow-web.spec.ts

### INT-02

[Capability definition](../../../../docs/sdk-coverage.md#int-02)

`bdfe/libs/workflows/catalog/src/events/{index,intersection,union}.ts`, `metadata.spec.ts` (INT-02) cover Web first, middle, and last in mixed-platform event intersection (10/10 tests). `bdfe` `bd2dcad6f` filters mobile-only Built-in Events, Issue / Crash, and Analytic Events from Web rule authoring while preserving Custom Log Match and Apple built-in events; `AddNodeMenu.spec.tsx` renders the editor menu in React Testing Library, selects Web, adds a generic `match` rule, and checks the Apple case. The feature-shell suite passes 66/66 tests; lint, `explorations:tsc`, and production build pass. Authenticated save/reopen and local workflow-editor journey remain gaps

Web Jest: metadata.spec.ts; UI RTL: AddNodeMenu.spec.tsx
