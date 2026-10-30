# Capture SDK capability coverage

This is the canonical capability inventory for the Apple, Android, and browser Capture SDKs. Update a row and its evidence whenever implementation, availability, or verification changes. The browser plan lives in this table; `R` does **not** mean implemented. Capability IDs are stable references for tests and release notes.

## Baseline and interpretation

Inspected on 2026-10-30: `capture-sdk` `357ef71b` (latest local tag `v0.26.0`, with an Unreleased section), `shared-core` `ad9c962f`, and the browser baseline at `capture-es` `953709d`. The native `capture-sdk` pins `shared-core` revision `4959f6b546bad912838cffafb5f9498f10481841`; the adjacent `shared-core` checkout is newer and is a workflow design reference, not proof of the native release's exact behavior. The native SDK's shared Rust implementation is evidence of a possible capability, but a platform is marked supported only where the platform API or integration actually exposes it. Apple means the Swift/iOS SDK, not every Apple OS. Android means the Kotlin SDK. `S` = supported in the inspected source; `P` = partial, conditional, or experimental; `U` = unsupported or not found in that platform surface; `?` = not verified. A Web disposition of `R` = required in browser v1, `D` = deferred, `N` = not applicable. These are independent of implementation status.

Native availability: iOS 15+ (`bazel/config.bzl`) and Android API 23+ (`platform/jvm/capture/build.gradle.kts`). Optional native modules, OS restrictions, flags, and release availability must be checked on the linked source before claiming a release supports a row. Current source may be newer than the `v0.26.0` release; the matrix is a source baseline, **not** a release certification. Commands are described as experimental in the `v0.26.0` changelog. Web targets current Chrome/Edge, Firefox, and Safari, including mobile, subject to the documented storage and navigation fallbacks.

Evidence keys, all relative to the owning repository: `A` = `capture-sdk/platform/swift/source/Capture.swift`, `AL` = `capture-sdk/platform/swift/source/Logger.swift`, `AJ` = `capture-sdk/platform/jvm/capture/src/main/kotlin/io/bitdrift/capture/ILogger.kt`, `AC` = `capture-sdk/platform/jvm/capture/src/main/kotlin/io/bitdrift/capture/Capture.kt`, `W` = `shared-core/bd-workflows/src/`, `M` = `shared-core/bd-log-matcher/src/`, `P` = `shared-core/api/src/bitdrift_public/protobuf/`, `N` = native integration code beneath `capture-sdk/platform/swift/source` or `capture-sdk/platform/jvm/capture/src/main/kotlin/io/bitdrift/capture`. A row citing `W` or `P` alone stays `?` for native platform availability until a platform test or public route is confirmed. Native verification shown as `source` means inspected source, not an executed test. `web: gap` means no browser acceptance test yet.

## Capability matrix

The contract and acceptance columns state the minimum observable behavior required to claim support. Each `source` reference should be replaced or supplemented with a precise test reference when that platform is verified. `P` details and capability differences are explained immediately after each group.

| ID | Capability / observable contract | Apple | Android | Web status | Web disposition | Evidence / verification | Acceptance |
| --- | --- | :---: | :---: | :---: | :---: | --- | --- |
| INIT-01 | Start once with app credentials and endpoint; subsequent access returns usable logger | S | S | U | R | A, AC; source; web: gap | Repeated start neither loses nor duplicates logs |
| INIT-02 | Buffer logs made before initialization and deliver after start | ? | S | U | R | `PreInitInMemoryLogger.kt`; source; web: gap | Early log reaches configured buffer |
| INIT-03 | Configure SDK behavior at startup | S | S | U | R | A, AC, platform `Configuration`; source | Options affect observed behavior |
| INIT-04 | Sleep/disable network activity without losing eligible retained logs | S | S | U | R | A, AJ; source | Pause, resume, and recover queued logs |
| INIT-05 | Expose SDK version and operational status | S | P | U | R | A, AL, AC, AJ; source | Status/version reflect connection and SDK build |
| INIT-06 | Stop/tear down SDK explicitly and release connections | ? | ? | U | R | Native lifecycle audit pending; web: gap | No leaked connection or timer after shutdown |
| LOG-01 | Log at trace, debug, info, warning, error, and critical levels | S | S | P | R | A, AC; browser `wire.spec.ts` verifies native level mapping for warning and `workflow-recovery.spec.ts` generated DEBUG level; remaining levels and backend query gap | Each level and message queryable |
| LOG-02 | Attach structured fields to individual logs | S | S | P | R | A, AJ; browser `workflow-json-path.spec.ts` and `workflow-recovery.spec.ts` verify nested local storage, `wire.spec.ts` verifies canonical nested protobuf encoding and per-log session attribution; null has no wire encoding and backend upload remains a gap | Types/values survive upload |
| LOG-03 | Add/remove persistent fields and merge with log fields | S | S | P | R | A, AJ; browser `workflow-recovery.spec.ts` verifies immutable persistent values; removal/override and upload gaps | Override/removal obeys documented precedence |
| LOG-04 | Supply dynamic custom fields at log time | P | ? | U | R | `CustomFieldsProviderController.swift`; platform audit pending | Provider changes appear on next log |
| LOG-05 | Record app/device/SDK metadata for targeting and queries | S | S | U | R | N, `shared-core/bd-metadata`; source | Metadata available in workflow targeting |
| LOG-06 | Filter and route logs to configured buffers | ? | ? | U | R | P/config, native logger audit pending | Included/excluded logs follow active config |
| LOG-07 | Apply configured log transformations/redaction | ? | ? | U | R | P/config, native logger audit pending | Transformed value is uploaded; original is not |
| LOG-08 | Enforce field, log, and queue limits with loss diagnostics | ? | ? | U | R | P/logging, native limits audit pending | Oversize input bounded and observable |
| ID-01 | Use stable installation/device identity | S | S | U | R | A, AJ; source | Identity survives reload/restart where storage survives |
| ID-02 | Set/clear opaque entity identity | S | S | U | R | A, AJ; source | Change reflected in handshake/query scope |
| ID-03 | Set feature-flag exposures | S | S | U | R | A, AJ; source | Workflow can match exposure |
| ID-04 | Set scoped application state and emit state-change events | ? | ? | U | R | W, P/state; native public route audit pending | State transition workflow fires once |
| SESS-01 | Generate and expose current session ID and session URL | S | S | U | R | A, AJ; source | URL resolves to the matching session |
| SESS-02 | Start new session explicitly, optionally with caller ID | S | S | U | R | A, AJ; source | Subsequent logs use new ID |
| SESS-03 | Rotate on configurable inactivity timeout | S | S | U | R | `SessionConfiguration.swift`, JVM session providers; source | Logical-clock boundary rotates once |
| SESS-04 | Support fixed/no-timeout session strategy | S | S | U | D | Swift `SessionStrategy.swift`, JVM session providers; source | Session remains fixed until reset |
| SESS-05 | Notify application when session changes | S | S | U | R | Swift/JVM session configurations; source | Callback identifies old/new session |
| SESS-06 | Preserve session on same-tab reload/navigation and isolate new tabs | N | N | P | R | Browser-specific contract; browser identity unit test with mocked navigation | New tab differs; proven reload retains |
| SESS-07 | Record verified parent and same-tab successor relationships | N | N | U | R | Browser-specific contract; web: gap | Parent only when proven, successor on rotation |
| BUF-01 | Retain bounded local logs across process/page restarts | S | S | P | R | `shared-core/bd-buffer`, native bridge; browser package IndexedDB emulator test | Offline log capturable after restart |
| BUF-02 | Support separate logical buffers and configured routing | ? | ? | U | R | W/actions, P/config; native audit pending | Buffer selection controls capture |
| BUF-03 | Flush eligible history on workflow trigger | S | S | U | R | W/actions, P/workflow; source | Captured history visible in session view |
| BUF-04 | Stream new logs after trigger until configured termination | S | S | U | R | W/actions, P/workflow; source | Stops at count or session boundary |
| BUF-05 | Preserve upload/capture work across interruption | ? | ? | P | R | `shared-core/bd-api/src/upload.rs`; browser `upload.spec.ts` lost-ACK lease retry and `sdk-transport.spec.ts` ACK-driven removal; backend dedup/query verification gap | Retry does not duplicate queryable logs |
| BUF-06 | Capture retained history across browser tabs | N | N | P | R | Browser-specific contract; browser package IndexedDB emulator test, `wire.spec.ts` cross-session encoding, and Chrome local simulator evidence in `examples/browser/verification.md`; backend query gap | Trigger in A includes committed B logs |
| WF-00 | Decode and validate the canonical workflow protobuf schema | S | S | P | R | P/workflow; `capture-es/api` submodule and browser `workflow-proto.spec.ts`; Web subset only | Native-encoded configuration decodes; unsupported features reject |
| WF-01 | Receive/version/acknowledge workflow configuration | S | S | P | R | P/client, W/config; browser `sdk-transport.spec.ts` workflow-only update, ACK, and unsupported-config NACK; version persistence and real backend gap | Config activates once and survives reconnect |
| WF-02 | Match log message and field predicates, boolean composition | S | S | P | R | M, W, P/matcher; browser `workflow-actions.spec.ts` message/field/composition cases; regex and Rust/TS parity gaps | Rust/TS fixtures agree |
| WF-03 | Match numeric, version, regex, JSON-path, and sampled predicates | S | S | P | R | M, W, P/value_matcher; browser `workflow-proto.spec.ts` numeric, version, sampled, JSON-string-path, and structured-field action cases; regex and automated Rust differential fixtures remain gaps | Edge-case fixtures agree |
| WF-04 | Match state and state changes | S | S | U | R | W, P/workflow; source | Previous/new state evaluated correctly |
| WF-05 | Run exclusive/parallel workflows with branching and loops | S | S | P | R | W/workflow, W/engine; browser `workflow-actions.spec.ts` run/branch cases; `workflow-conformance.spec.ts` compares Rust-generated parallel protobuf and event/action/run-state fixture with checkpoint recovery; broader branching/loop differential coverage remains a gap | Run counts and paths agree with Rust |
| WF-05A | Count log matches independently for each transition and recover partial counts | S | S | P | R | W/workflow, P/workflow; browser `workflow-actions.spec.ts` threshold, checkpoint, run-limit, timeout, and zero-count cases; `workflow-conformance.spec.ts` executes Rust-generated counted-rule protobuf, event, action, and run-state fixture with checkpoint recovery; broader differential coverage remains a gap | Each transition fires only at its configured match count, including after recovery |
| WF-06 | Enforce matched-log count, run duration, and timeout transitions | S | S | P | R | W/engine, P/workflow; browser `workflow-actions.spec.ts` count/duration and timeout boundary, action, validation, initial-state, and checkpoint-recovery cases; `workflow-conformance.spec.ts` compares a Rust-generated timeout protobuf and event/action/run-state fixture; broader differential fixtures and suspended-page clock reconciliation remain gaps | Logical-clock boundaries agree |
| WF-07 | Save/extract fields and timestamps for later transitions | S | S | U | R | W, P/workflow; source | Later action uses extracted value |
| WF-08 | Generate logs and feed them back through workflow matching | S | S | P | R | W/generate_log; browser `workflow-recovery.spec.ts` protobuf action and interrupted-page recovery, `browser.spec.ts` atomic consumption and bounded queue; generated fields/type and Rust differential fixtures remain gaps | Recursion bounded; output deduplicated |
| WF-09 | Replace configuration while preserving valid progress | S | S | P | R | W/engine, W/config; browser `workflow-actions.spec.ts` unchanged/changed workflow and counted-run cases, including reordered checkpoint recovery; Rust differential fixture gap | Reconfiguration follows Rust state rules |
| WF-10 | Persist and recover workflow runs and pending actions | S | S | P | R | W/engine; browser `browser.spec.ts` atomic log/capture/checkpoint/metric, rollback, leasing, and v1-to-v2 schema-upgrade tests; `workflow-recovery.spec.ts` SDK-level reload and metric claim; basic generated-log output durability verified; recovery across ambiguous tab identity and other action types remain gaps | Restart neither drops nor duplicates effects |
| WF-11 | Reject unsupported workflow capabilities explicitly | ? | ? | P | R | P/workflow; browser regex rejection test; remaining cases unverified | No silent partial evaluation |
| OUT-01 | Emit workflow counter/histogram/time metrics | S | S | P | R | W/metrics, P/client; browser `workflow-actions.spec.ts` fixed-counter effects and `browser.spec.ts`/`workflow-recovery.spec.ts` durable bounded counter outbox; histogram/time semantics and backend upload remain gaps | Chart values match inputs |
| OUT-02 | Emit funnel/Sankey paths and extracted values | S | S | U | R | W/sankey_diagram, P/client; source | Path/group values queryable |
| OUT-03 | Expose tracing state and manual spans | S | S | U | R | A, AJ, W; source | Span/result and trace state queryable |
| NET-01 | Receive live runtime controls and remote flush requests | S | S | U | R | P/client, native network bridges; source | Control applied and acknowledged |
| NET-02 | Authenticate, reconnect, and retry uploads with stable IDs | S | S | P | R | `shared-core/bd-api`; browser `transport.spec.ts`, `upload.spec.ts`, and `sdk-transport.spec.ts` test auth frame, reconnect, stable capture UUID, and lost-ACK retry; backend auth/dedup gap | Lost ACK does not double ingest |
| NET-03 | Respect server upload-intent decisions and backpressure | S | S | U | R | P/client, `shared-core/bd-api`; source | Drop/delay honored; queue remains bounded |
| NET-04 | Transport over browser WebSocket with one connection per tab | N | N | P | R | Browser-specific contract; canonical bindings, `client-proto.spec.ts`, and `transport.spec.ts` verify bounded frames, queue, handshake ordering, backpressure, reconnect, and suspend/resume; opt-in SDK wiring verified by `sdk-transport.spec.ts`; `examples/browser/verification.md` records a two-tab Chrome simulator run; backend route and Firefox/WebKit verification remain gaps | Two tabs connect independently |
| CMD-01 | Register an application command and execute it remotely | P | P | U | R | Swift/JVM command registries, v0.26 changelog; source | Exactly one result for accepted request |
| CMD-02 | Match command outcome, cancellation, and cooldown in workflows | P | P | U | R | W, P/workflow_command; source | Result/cancellation advances correct run |
| CMD-03 | Upload command attachments/artifacts | P | P | U | D | P/workflow_command, platform registries; source | Attachment retrievable if enabled |
| CMD-04 | Run built-in native profiling/diagnostic commands | P | P | N | N | Native command implementations; source | Web lacks native profiler APIs |
| AUTO-01 | Emit app/page lifecycle events automatically | S | S | U | D | Swift `default/events`, JVM `events/lifecycle`; source | Event fields and ordering verified |
| AUTO-02 | Log launch timing and screen views via explicit API | S | S | U | D | A, AJ; source | Timings and screen names queryable |
| AUTO-03 | Instrument HTTP requests/responses automatically | P | P | U | D | Swift URLSession integration, JVM OkHttp modules; source | Requests/responses paired, sensitive fields excluded |
| AUTO-04 | Log HTTP request/response details manually | S | S | U | D | A, AJ; source | Method/status/duration queryable |
| AUTO-05 | Customize network event fields | P | P | U | D | Swift URLSession field providers, JVM network attributes; source | Custom field appears on matching event |
| AUTO-06 | Propagate network trace context | ? | P | U | D | JVM `CaptureOkHttpTracingInterceptor.kt`; source | Downstream trace shares ID |
| AUTO-07 | Capture CPU/memory/battery/disk/thread/resource signals | P | P | U | D | Swift `default/events/resource`, JVM `events/performance`; source | Signal appears only where OS permits |
| AUTO-08 | Observe native device/app state and app updates | P | P | U | D | Swift `default/events`, JVM `events/device`; source | Change event queryable |
| AUTO-09 | Instrument embedded WebView events | P | P | U | D | Swift `integrations/webview`, JVM `webview`; source | Page attribution and URL fields correct |
| ERR-01 | Collect fatal native/JVM crashes and previous-run diagnosis | P | P | N | N | Swift `reports/`, JVM `reports/`; source | Native report queryable after restart |
| ERR-02 | Record handled application errors | P | P | U | D | Swift/JVM error reporters; source | Explicit report queryable |
| ERR-03 | Detect hangs/ANRs/abnormal exits | P | P | U | D | Swift MetricKit/previous-run, JVM exit-info; source | Platform-specific report queryable |
| ERR-04 | Invoke report/issue callbacks and process artifacts | P | P | U | D | Swift/JVM issue reporter modules; source | Callback matches processed report |
| ERR-05 | Attach symbols/mappings for deobfuscation | P | P | N | N | Native report/debug-file pipeline; source | Resolved frames shown where supported |
| REPLAY-01 | Record screen/session replay frames | P | P | U | D | Swift `replay/`, JVM `replay/`; source | Captured session contains replay |
| REPLAY-02 | Mask/redact replay content and screenshots | P | P | U | D | Swift UIKit categorizer, JVM replay; source | Sensitive content absent in artifact |
| DEV-01 | Create temporary device code for debugging | S | S | U | D | A, AJ; source | Code resolves to current identity |
| DEV-02 | Inspect SDK status and diagnostics | P | P | U | R | A, native diagnostics; source | Connection/storage/loss visible |
| DIST-01 | Install/publish platform SDK with documented minimum runtime | S | S | U | R | Swift BUILD, JVM Gradle, capture-es package config; source | Clean consumer install/build |
| DIST-02 | Keep bounded CPU, memory, storage, and bundle size | ? | ? | U | R | Size/performance evidence required | Published size and stress report |

`P` means the feature's availability varies by OS, optional integration, configuration, or experimental state; it is **not** a claim of identical behavior. Apple MetricKit, UIKit replay, and crash facilities have narrower OS/framework requirements than the iOS 15 SDK floor. Android OkHttp/Apollo integrations and replay modules are separate packages. These restrictions need per-module release verification before being promoted to `S`. `?` native entries identify concrete audit work rather than invented equivalence. `N` for native browser-specific rows and Web native-only rows records an actual platform mismatch.

## Maintenance and release gate

For each capability change, update the row's platform status, availability note, source and test evidence, and acceptance wording. Add a new stable ID for a new independent capability; never recycle IDs. Web tests should include IDs in test names. Before Web v1 release, every `R` row must be `S` or an explicitly documented `P`, have an automated or manual test reference, and have its acceptance scenario demonstrated. The native `?` rows should be audited against platform APIs and tests as part of maintaining the full matrix; they must not be treated as Web release promises.
