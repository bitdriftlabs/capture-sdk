# Change Log

## [Unreleased]
[Unreleased]: https://github.com/bitdriftlabs/capture-sdk/compare/v0.53.1...HEAD

### Both

**Added**

- WebView: Opt into capturing all query parameters or an allow-list of parameter names in automatic URL fields.

**Changed**

- WebView: Omit query strings from automatically collected URLs by default.

**Fixed**

- WebView: Deduplicate relative network requests that finish after an SPA navigation changes the page URL.
- WebView: Track actual nesting depth and active ancestor stack in `safeStringify` so sibling objects and shared non-circular references are not replaced with `[MaxDepth]` or `[Circular]`.

### Android

**Added**

- Report native crash stacks for platform-signed and privileged apps on Android 12+ when the app holds the
  permissions to read tombstones from `DropBoxManager`.

**Changed**

- Native crash stacks show the library name for libraries loaded from inside an APK (`base.apk!libfoo.so`).

**Fixed**

- OkHttp requests canceled with `Call.cancel()`, including the ones canceled by a coroutine, are now
  reported with a `canceled` result instead of `failure`.

### iOS

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Nothing yet!

### Web

**Added**

- Opt in to WebView-equivalent browser auto-instrumentation and a separate rrweb replay add-on.
- Warn about WebSocket connection failures and report server-side log drops through diagnostics.
- Stream matching browser logs to `bd tail` using the installation ID.
- Send first-class JavaScript issue reports for handled errors, uncaught exceptions, and unhandled promise rejections.
- Session replay requires a registered recorder. The SDK schedules frame callbacks and
  logs replay events. The DOM wireframe recorder is available as a standalone example.
- Wait for queued workflow metric uploads with `flushMetrics()` before closing short-lived pages.
- Request temporary device codes and report live workflow debugger step counts.
- Configure an initial tab session ID and opt out of inactivity-based session rotation.
- Opt in to the upstream MUX configuration version required to test direct commands.

**Changed**

- Automatic instrumentation omits query strings from URL fields by default.
  Opt in to capture all query parameters or only those on an allow-list.
- Remove `setApplicationState` and `clearApplicationState` to align with the shared API.
  Feature flag exposures and persistent log fields remain supported.
- Derive the MUX WebSocket URL from the API endpoint. Set `webSocketUrl` to `null` for local-only logging.
- Report the Web platform and connect with origin-bound Web SDK keys.
- Apply runtime controls to registered replay recorders and prefer recent single-record
  rrweb events during size-based eviction.

**Fixed**

- Track actual nesting depth and active ancestor stack in `safeStringify` so sibling objects and shared non-circular references are not replaced with `[MaxDepth]` or `[Circular]`.
- Preserve video, image, and canvas dimensions in session replay so content stays aligned when scrolling.
- Retry failed metric uploads with the original upload ID, send signed histogram
  samples, and discard unencodable stored samples without blocking the upload queue.
- Report the full duration of backdated spans that end without an explicit timestamp.
- Match configured buffer log types exactly, including replay and span logs.
- Start one recorder when an idle session expires and keep queued frames in their original session.
- Preserve the device ID across equivalent endpoint URLs and when either browser storage API is unavailable.
- Request strict IndexedDB durability for captures and retry aborted capture writes once.
- Run configured regexes in a time-limited worker, bound log and capture queues, and reduce host-page work during input, idle upload, and replay.
- Isolate regex failures to the affected routing or workflow decision and support a same-origin worker under strict CSP. Bound capture writes before admission, preserve pending captures during pruning, and recover unsent claims after reconnect. Avoid repeated field snapshots and unnecessary replay layout reads.
- Recheck retained logs after filtering, keep backlog redaction moving past incompatible buffer tags, and avoid repeated IndexedDB scans when pending captures fill storage.
- Retire captures with unencodable records so later uploads can proceed, give hosted regex workers a separate startup deadline, and bound shutdown while detaching host activity listeners.

## [0.53.1]
[0.53.1]: https://github.com/bitdriftlabs/capture-sdk/compare/v0.53.0...v0.53.1

### Both

**Added**

- Custom commands can delegate to a built-in using a typed `BuiltinCommandRequest`.
  Dump Buffer is supported for direct commands only.

**Changed**

- Direct command handlers can start on dispatch without waiting for a separate server acknowledgement.

**Fixed**

- Issue reports are now published only after the write completes. Unreadable reports are removed
  when they can be safely identified as corrupt. On Android and React Native iOS, the SDK clears its
  staging files from interrupted writes at startup.

### Android

**Added**

- Nothing yet!

**Changed**

- `CommandResult` has a new experimental subtype, `CommandResult.Builtin`. When recompiling,
  Kotlin `when` expressions that only handle `Success` and `Error` need a `Builtin` or `else` branch.
- Session replay capture allocates fewer objects and avoids repeated text measurements.
- Removed the `FilteredCapture` typealias. `IReplayLogger.onScreenCaptured` now declares its screen
  parameter as `List<ReplayRect>`, which is the same type.

**Fixed**

- Fixed an `IllegalArgumentException` thrown when the SDK stops its platform event listeners on
  Android 10 and above. It left the thermal status listener registered.
- Session replay now captures a new frame when the keyboard is shown or hidden and nothing else
  on screen changes. The keyboard is also read on the main thread, with the rest of the screen.
- Session replay now captures a new frame when the screen changes size around a window that does not
  fill it, such as a small dialog-style activity.
- Session replay frames captured while the app's window is away from the screen's origin, as in
  freeform, desktop, split-screen and letterboxed windows, no longer show blank or cut off in the
  2D view.
- Session replay no longer hides the screen under a `ComposeView` that draws nothing itself, such as a
  full-screen toast host above the app's content.
- Session replay no longer treats a Compose container without a background as opaque because it has a
  test tag or other semantics. This needs Compose 1.10 or above.

### iOS

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Fixed a crash when the `take_screenshot` command captured a screen containing a MapKit map.

## [0.53.0]
[0.53.0]: https://github.com/bitdriftlabs/capture-sdk/compare/v0.52.1...v0.53.0

### Both

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Nothing yet!

### Android

**Added**

- Nothing yet!

**Changed**

- `BuiltinCommandType` is now a class of constants instead of an enum.
- The user settings commands now use the app's default SharedPreferences file when `file_name` is omitted, instead of failing with `invalid_arguments`.

**Fixed**

- Nothing yet!

### iOS

**Added**

- Added the built-in `stack_sampling_trace` command to capture stack sampling profiles.

**Changed**

- Nothing yet!

**Fixed**

- Nothing yet!

## [0.52.1]
[0.52.1]: https://github.com/bitdriftlabs/capture-sdk/compare/v0.52.1...HEAD

### Both

**Added**

- Apps can opt out of individual built-in commands, such as screenshots, when starting Capture.
  Custom commands and the core buffer dump command are unaffected.

**Changed**

- Crash reports and state snapshots now use resumable, chunked uploads.

**Fixed**

- Nothing yet!

### Android

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- ANR crash profiling no longer overwrites the app's Android process-state summary.
- ANR reports include the SDK version again. It had been missing since 0.18.9.

### iOS

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- UserDefaults commands no longer require the Android-only file_name argument.

## [0.52.0]
[0.52.0]: https://github.com/bitdriftlabs/capture-sdk/compare/v0.52.0...HEAD

### Both

**Added**

- Added built-in commands to read, update, remove and clear app settings (UserDefaults on iOS / SharedPreferences on iOS)
- Added built-in commands to list, size, clear and delete files in the app cache.
- Added optional deduplication of persistent log fields to reduce on-device buffer usage.

**Changed**

- Command attachments and Android crash profiles now support compressed, resumable uploads up to
  256 MiB per file.
- Command errors now use a single `message` parameter instead of `title` and `description`.
- Improved workflow matching performance.

**Fixed**

- Applied data scrubbing before log filters and workflows, and to crash-report metadata on upload.
- Fixed local command expiration being affected by system clock changes.

### Android

**Added**

- Added the built-in `heap_profile_trace`, `system_trace` and `memory_dump` commands on Android 15+.
- Added opt-in ANR (Android 16+) and Java OutOfMemoryError (Android 17+) profiles attached to fatal
  issue reports, with automatic collection and manual import support.

**Changed**

- Screenshot commands now include visible app windows, dialogs and popups in one JPEG.

**Fixed**

- Fixed capture-plugin debug-file uploads with custom base domains and updated the bundled bd CLI
  to 0.2.48.
- Fixed excessive JVM heap usage when capture-plugin downloads the bundled bd CLI.
- Screenshot commands now mask `FLAG_SECURE` windows with black rectangles.

### iOS

**Added**

- Added the built-in `memory_dump` command to capture memory counters, virtual memory regions and
  a heap inventory.

**Changed**

- Nothing yet!

**Fixed**

- Nothing yet!

## [0.51.0]
[0.51.0]: https://github.com/bitdriftlabs/capture-sdk/compare/v0.51.0...HEAD

### Both

**Added**

- Nothing yet!

**Changed**

- Restored the SDK license to PolyForm Shield 1.0.0.

**Fixed**

- Fixed a race condition that can cause a panic in metrics handling during concurrent updates.

### Android

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Fixed app exit events being attributed to the wrong sessions after a device reboot.

### iOS

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Nothing yet!

## [0.50.0]
[0.50.0]: https://github.com/bitdriftlabs/capture-sdk/compare/v0.50.0...HEAD

### Both

**Added**

- Nothing yet!

**Changed**

- Changed the SDK license to PolyForm Strict 1.0.0.

**Fixed**

- Nothing yet!

### Android

**Added**

- Built-in `stack_sampling_trace` remote command: records a Perfetto stack sampling trace of the
  app's process through `ProfilingManager` (Android 15+) and uploads it as the command attachment.

**Changed**

- Updated OkHttp to 4.12.1 to block compromised CA certificates and mitigate CVE-2026-111943.

**Fixed**

- Fixed screenshot capture failing when another activity or dialog is displayed.
- Fixed screenshot bitmap cleanup when capture fails.

### iOS

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Fixed background URLSession upload tasks and proxy delegates leaking when automatic network
  instrumentation is enabled.
- Fixed a potential crash when the SDK cannot create network streams.

## [0.26.0]
[0.26.0]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.26.0

### Both

**Added**

- Added experimental support for commands.
- WebView events are now associated with their originating Page View.
- WebView events now contain separated fields for URLs (host, path, query and path template).

**Changed**

- Web Vitals now use separate event names.
- Raised WebView page view, navigation, lifecycle, long task, and non-poor Web Vital events from
  debug to info.
- WebView error and promise-rejection events no longer include source-location details or stack
  traces.
- Reduced native SDK size by disabling automatic internal error backtraces and using a lighter regex
  implementation.

**Fixed**

- Prevented idle timeouts from closing the SDK connection while server responses are pending.

### Android

**Added**

- Added `_thread_count` reporting to resource utilization logs.

**Changed**

- Reduced R8-minified consumer app size (~145 KB of DEX, ~52 KB compressed) by allowing r8/proguard
  to strip unused code from the tombstone protos used for native crash parsing.
- Reduced native release size by compressing unwind metadata.

**Fixed**

- Nothing yet!

### iOS

**Added**

- Nothing yet!

**Changed**

- Reduced SDK binary size by linking the Rust core as a single LTO static library.

**Fixed**

- Fixed WebView events using inconsistent log types compared with Android.

## [0.26.0-rc.1]
[0.26.0-rc.1]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.26.0-rc.1

### Both

**Added**

- WebView events emitted during a Page View are now associated with that Page View span.
- Workflow metrics can now use JSON paths to extract group-by tags and numeric values from fields
  containing JSON strings.

**Changed**

- WebView error and promise-rejection events no longer report source-location details or stack
  traces.
- Reduced native release size by disabling automatic internal error backtraces.

**Fixed**

- Nothing yet!

### Android

**Added**

- Resource utilization logs now include a `_thread_count` field with the number of threads in the
  app process.

**Changed**

- Reduced native release size by compressing unwind metadata on ARM64, x86, and x86_64. Native stack
  collectors must support GNU MiniDebugInfo; in-process unwinders may produce shorter traces.

**Fixed**

- Nothing yet!

### iOS

**Added**

- Nothing yet!

**Changed**

- Reduced the iOS SDK binary size by linking the Rust core as a single LTO static library.

**Fixed**

- Fixed some WebView events appearing with log types that differed from Android in the timeline.

## [0.25.1]
[0.25.1]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.25.1

### Both

**Fixed**

- Attached WebView network request spans and Web Vital spans to their originating page view spans,
  including telemetry reported after navigation and spans created by custom iOS loggers.

### Android

**Fixed**

- Logs emitted while `Capture.Logger.start()` is still running are now buffered in memory and
  replayed once startup completes.
- Fixed ANR reports not being persisted on Android 11 and 12.

## [0.25.0]
[0.25.0]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.25.0

### Both

**Added**

- Added a `critical` log level, one step above `error`, with `logCritical` convenience methods on
  iOS and Android. The WebView custom-log bridge accepts `"critical"` as a level.
- Added an `x-bitdrift-initiated-trace: true` header alongside injected trace propagation headers.

### Android

**Added**

- Added `WebViewCapture.instrument(webView)` for explicitly instrumenting selected WebViews.
- Added the `webViewAutomaticInstrumentationScope` Gradle plugin property with `ALL` and
  `JS_ENABLED` scopes.

**Changed**

- The Timber integration now maps `Log.ASSERT` (`Log.wtf`) to `critical` instead of `debug`.
- Deprecated the `automaticWebViewInstrumentation` Gradle plugin property. Existing `true` values
  now instrument only WebViews where JavaScript is already enabled; use
  `automaticWebViewInstrumentationMode = FULL` to preserve the previous behavior that enables
  JavaScript when needed.
- Removed `WebViewConfiguration` and `Configuration.webViewConfiguration`. Instrumented WebViews now
  capture every WebView feature.
- The WebView JavaScript bridge now uses `WebViewCompat.addWebMessageListener` instead of
  `addJavascriptInterface`, removing the reflection-based JS-to-native bridge surface.

**Fixed**

- SDK was erronously reporting `_jvm_used_percent` in Resource Utilization logs using the device
  Locale.
- Fixed OkHttp logs including an invalid `_protocol` value when a request fails before receiving a
  response.
- Fixed a potential thread-safety issue in OkHttp request/response instrumentation.
- Prevent automatic OkHttp instrumentation from wrapping an `OkHttpClient` with a duplicate Capture
  event listener when the client is copied via `newBuilder()`.
- Fixed a potential crash when checking WebView features with older `androidx.webkit` versions.

### iOS

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- The Objective-C `logWarning` and `logError` entry points now log at warning and error level. They
  previously logged at info level.

## [0.24.2]
[0.24.2]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.24.2

### iOS

**Fixed**

- Fixed an issue that could cause linking issues in Xcode 26.

## [0.24.1]
[0.24.1]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.24.1

### iOS

**Fixed**

- Release packaging now includes the Xcode 27 `.xcframework` for iOS 27 MetricKit support.

## [0.24.0]
[0.24.0]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.24.0

### Both

**Added**

- Added workflow matching support for nested JSON fields.
- Added `SessionConfiguration` for setting the session ID at SDK start, configuring inactivity
  rotation, and receiving main-thread session-ID change callbacks. With an inactivity timeout,
  Capture reuses a persisted session until it expires; without one, it uses the configured initial
  ID at every SDK start.
- Added `initialFields` to seed custom global fields during Capture SDK startup.

**Changed**

- Reduced logging overhead when using the default system timestamp and no custom field providers.

- Deprecated `FieldProvider`; use `initialFields` to seed global fields at SDK startup and
  `addField` to update them.

- Out-of-the-box foreground, locale, and network fields now keep their values in the native state
  store instead of being evaluated for every log.

- Legacy fixed-session strategy generator callbacks have been removed. Use `SessionConfiguration` to
  provide an initial session ID.

- `startNewSession` accepts an optional app-provided session ID; omitted IDs are generated by the
  SDK.

**Fixed**

- Changing the configured Capture API endpoint clears an active persisted disabled state.
- Check available disk space and preallocate files for all mmap files to avoid runtime SIGBUS when
  out of disk space.

### Android

**Added**

- Added support for `BITDRIFT_API_KEY` in capture-plugin debug-file upload tasks. `API_KEY` remains
  supported for compatibility.

**Changed**

- Updated the `bd` CLI bundled with capture-plugin from version `0.1.37` to `0.2.23`. The plugin
  refreshes a cached CLI when its pinned version changes.
- Reduced overhead when logging multiple string fields by batching JNI local-reference cleanup.

**Fixed**

- Prevent duplicate JVM crash reports when fatal issue reporting initializes after app exit logging.

- Session Replay no longer renders an empty frame while a dialog, bottom sheet or popup is on
  screen, and no longer drops the contents of an `AndroidView` embedded in one.

### iOS

**Added**

- Crash, hangs, and (new) OOM diagnostics are now read through the iOS 27 `MetricManager` API when
  running on iOS 27 and compiling with Xcode 27; earlier OS versions continue to use
  `MXMetricManager`.

**Changed**

- Deprecated legacy `SessionStrategy` and `CAPSessionStrategy` factory APIs in favor of
  `SessionConfiguration` and `CAPSessionConfiguration`.

**Fixed**

- Invalid inactivity timeouts now disable activity-based session rotation instead of preventing SDK
  initialization.
- Fixed a link failure in apps that was caused by exceeding Apple's limit of personality routines
  for compact unwind.

## [0.23.12]
[0.23.12]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.23.12

### Both

**Changed**

- Many changes to metrics reporting reliability including: independent initial flush window after
  process start, disk flush debounce, and simplifying the events that cause flushes so that flushes
  are more predictable in response to lifecycle events and easier to reason about.

### Android

**Added**

- Flush the logger when the app's window loses focus to improve metrics reliability during forece
  quits.

**Fixed**

- Include pre-desugar AAR classes in published Android artifacts.
- Start ingesting ANR reports that don't have a full stacktrace available (e.g. Having a null
  traceInputStream from ApplicationExitInfo)

## [0.23.11]
[0.23.11]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.23.11

### Android

**Added**

- Added Datadog trace propagation support for automatic network tracing.

**Fixed**

- Improving performance of Capture.Logger.start call

### iOS

**Added**

- Provided manual and automatic experimental support for WebView instrumentation.

## [0.23.10]
[0.23.10]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.23.10

### Both

**Fixed**

- Reduced the size of persisted fatal issue reports.

### iOS

**Fixed**

- Improved NSException handling across all supported OS versions

## [0.23.9]
[0.23.9]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.23.9

### Both

**Fixed**

- Switching from the fixed session strategy to the activity session strategy now correctly resets
  stored state. In practice this is only an issue during onboarding / local development.

### iOS

**Changed**

- `previousRunInfo` now reports a richer `ExitReason` instead of just `hasFatallyTerminated`.
- `PreviousRunInfo.init(hasFatallyTerminated:)` was removed in favor of `init(terminationReason:)`.

## [0.23.8]
[0.23.8]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.23.8

### iOS

**Changed**

- Reduced the chances of SDK work delaying app termination when the app is closing

## [0.23.7]
[0.23.7]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/0.23.7

### Both

**Added**

- Added the device's region format (`region_format`) to app metrics to crash reports in [ISO_3166-1
  alpha-2](https://en.wikipedia.org/wiki/ISO_3166-1_alpha-2)
- Added public `clearEntityId` / `clearEntityID` APIs to unset the current entity identifier

**Fixed**

- Improved session strategy callback execution to avoid threading issues.

### iOS

**Added**

- Added whether low power mode (`low_power_mode_enabled`) was enabled to app metrics in crash
  reports
- Exposed `isTracingActive`

### Android

**Added**

- Added support for Google Play SDK verification in Android releases.

## [0.23.6]
[0.23.6]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/0.23.6

### Both

- Increased reliability of log uploads in the face of failures and SDK restarts.

## [0.23.5]
[0.23.5]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/0.23.5

### Android

**Fixed**

- Ensure the Gradle plugin adds the OkHttp tracing interceptor last during automatic
  instrumentation.
- Fix automatic WebView instrumentation for WebView subclasses.

## [0.23.4]
[0.23.4]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/0.23.4

### Both

**Added**

- Ability to scrub all fields and log message

## [0.23.3]

[0.23.3]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.23.3

### Android

**Fixed**

- Session replay: fix a rare `ConcurrentModificationException` on API < 29 when windows change while
  screen capture is in progress.

## [0.23.2]

[0.23.2]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.23.2

### Both

**Added**

- Add memory pressure level state to fatal issues

## [0.23.1]

[0.23.1]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.23.1

### iOS

**Fixed**

- Session Replay now correctly captures SwiftUI views on iOS 26.

### Android

**Fixed**

- Prevent SDK from entering failed state when customer throws in `startResult` callback.


## [0.23.0]

[0.23.0]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.23.0

### Both

**Added**

- Add optional `startResult` callback to `start` method that reports success with the logger
  instance or failure with error details.
- Add `getSdkStatus()` API that returns a point-in-time snapshot of the SDK's operational status,
  including initialization state (`NotStarted`, `Loaded`, `Running`, `Disabled`), last handshake
  time, and last config delivery time.

**Changed**

- Renamed `registerOpaqueEntityId` (Android) / `registerOpaqueEntityID` (iOS) to `setEntityId` /
  `setEntityID`. This API is no longer experimental.

**Fixed**

- Improved crash detection on initial app install and after clearing app cache.

### Android

**Added**

- Enabled OkHttp Happy Eyeballs (RFC 8305) fast fallback on the SDK's internal HTTP client for
  consumers using OkHttp 5.x pre-stable alphas (< 5.0.0) where it was not yet enabled by default.

**Fixed**

- Fixed incorrect foreground/background state on fatal issues and app termination logs.
- Fixed ANRs incorrectly classified as undetermined.
- Fixed battery level fields emitting invalid values when BatteryManager cannot determine capacity.

### iOS

**Fixed**

- Fixed `Span Name` for network request/responses.
- The mechanism used to name threads in crash reports has been improved.


## [0.22.16]

[0.22.16]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.16

### Android

**Changed**

- Handle `trace` console messages in WebView bridge.

**Fixed**

- Hardened WebView bridge SDK against native crashes: added size limits to all strings crossing the
  native bridge (stack traces, error messages, console args, serialized JSON), bounded DOM traversal
  depth for user interaction detection, capped deduplication map sizes to prevent unbounded memory
  growth, and skipped `data:`/`blob:` URLs in network interception to avoid serializing large
  payloads.
- Added an early exit in the event that injected JavaScript is present, but the native bridge is not
  properly set up (e.g. missing `window.bitdrift.sendMessage` function).
- Ensured that any console.log calls made within the injected JavaScript use the pristine
  un-instrumented console methods to avoid the potential for infinite recursion when the console
  capture is active.
- Added guards against potential `DataCloneError` exceptions when sending messages across the native
  bridge.

### iOS

**Fixed**

- Crash timestamps are now more precise, allowing them to be correctly ordered in the session
  timeline relative to other events.

## [0.22.15]

[0.22.15]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.15

### Both

**Added**

- `Capture.Logger.screenView` now captures an up-to-date wireframe for Session Replay at the time of
  the call.

### Android

**Added**

- `Capture.Logger.getPreviousRunInfo()` now reports JVM crash terminations on API levels below 30.

## [0.22.14]

[0.22.14]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.14

### Both

**Added**

- Added distributed tracing support for network instrumentation with W3C (`traceparent`), B3 Single
  (`b3`), and B3 Multi (`X-B3-*`) propagation formats.

### Android

**Added**

- Native crash reports are now generated on API level 30 when tombstone data is unavailable. These
  reports include signal information but no stack traces.

**Fixed**

- Fixed an issue where 3rd-party dependencies like `androidx` were included in the released Javadoc
  artifacts. Also updated the style of `capture-timber` and `capture-apollo` javadocs to match.

## [0.22.13]

[0.22.13]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.13

### Both

**Added**

- Added experimental API to get detailed previous run information
  (`Capture.Logger.getPreviousRunInfo()` on Android, `Capture.Logger.previousRunInfo` on iOS/Swift,
  `previousRunInfo()` in Objective-C).

### Android

**Added**

- Add `_manufacturer` OOTB field

## [0.22.12]

[0.22.12]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.12

### Both

**Added**

- Added experimental issue report callback support so apps can receive issue metadata before a
  report is sent (reportType, reason, details, sessionId, and fields)

## [0.22.11]

[0.22.11]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.11

### Android

**Added**

- Log internal sdk error if we fail to process and persist other issue reports (e.g. Native Crash,
  ANRs, etc)

## [0.22.10]

[0.22.10]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.10

### Android

**Fixed**

- Fix memory leak in JankStatsMonitor when activity is destroyed without `onPause` being called
- Fix inaccurate calculation at `Battery Level Change Per Min`

## [0.22.9]

[0.22.9]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.9

### Both

**Added**

- Battery drain rate monitoring on resource utilization logs

### Android

**Added**

- Added the `_page_url` field to WebVital events sent from the WebView bridge to provide more
  context about the page associated with the metric.

**Changed**

- Return all performance timing entries for WebVital events instead of just the first.

**Fixed**

- Fix OkHttp connection leak

### iOS

**Fixed**

- Fix potential EXC_BAD_ACCESS crash in React Native apps during app teardown by pumping the run
  loop during blocking flush operations (related to facebook/react-native#53774)

## [0.22.8]

[0.22.8]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.8

### Android

**Added**

- Log internal sdk error if we fail to process and persist a JVM report

**Changed**

- Bump `androidx.metrics:metrics-performance` dep to `1.0.0`
- io.bitdrift.capture-plugin: `automaticOkHttpInstrumentation` now defaults to `PROXY` mode instead
  of `OVERWRITE`, preserving any custom `EventListener.Factory` on the `OkHttpClient`.

### iOS

**Fixed**

- Emit `_is_memory_low` on iOS system memory pressure events (AppMemPressure from DispatchSource)
  when the threshold is configured; periodic resource utilization emission remains unchanged.

## [0.22.7]

[0.22.7]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.7

### Android

**Fixed**

- io.bitdrift.capture-plugin: Fix concurrent `bdUpload` task execution with certain CI scenarios
  causing `OverlappingFileLockException`.

## [0.22.6]

[0.22.6]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.6

### Android

**Added**

- io.bitdrift.capture-plugin: Further improvements on `bdUpload` task.

## [0.22.5]

[0.22.5]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.5

### Android

**Added**

- io.bitdrift.capture-plugin: Harden `bdUpload` task for CI scenarios.

## [0.22.4]

[0.22.4]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.4

### Both

**Fixed**

- Fixes an issue causing certain workflows to not work accross process restart.

### Android

**Added**

- Expose `baseDomain` Gradle plugin configuration for `bd` CLI uploads.

**Changed**

- Added support for honoring `data-redacted` attributes on elements included in WebView user
  interaction events.

**Fixed**

- Fixed session replay skipping views with stale text layouts
- Fixed `Untagged socket detected` Strict Mode Violation

## [0.22.3]

[0.22.3]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.3

### Android

**Fixed**

- Exclude `androidx.webkit:webkit` dependency from the generated pom.

## [0.22.2]

[0.22.2]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.2

### Android

**Added**

- Provide experimental support for WebView instrumentation.

**Changed**

- Update `./gradlew bdUpload` from `io.bitdrift.capture-plugin` to handle automatically upload of
  sourcemap files.

## [0.22.1]

[0.22.1]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.1

### iOS

**Fixed**

- Fixed `Span Success` for network request/responses.

## [0.22.0]

[0.22.0]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.22.0

### Android

**Changed**

- Optimized internal field handling to reduce JVM object allocations.

## [0.21.2]
[0.21.2]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.21.2

### Both

**Added**

- Added support for workflow matching on feature flag state and transitions.
- Fixed an issue where multiple Logger instances could come up and conflict. Subsequent loggers will
  now noop.

**Changed**

- **BREAKING**: The `variant` parameter in `setFeatureFlagExposure` (Android) /
  `addFeatureFlagExposure` (iOS) is now required instead of optional.
- Added method overloads to accept `Boolean` / `Bool` values for the `variant` parameter in
  `setFeatureFlagExposure` (Android) / `addFeatureFlagExposure` (iOS), in addition to the existing
  `String` parameter.

**Fixed**

- Fixed an issue where multiple Logger instances could come up and conflict. Subsequent loggers will
  now noop.

### iOS

**Fixed**

- Fixed an issue with JavaScript error reporting in the React Native SDK that prevented stack trace
  de-minification.

## [0.21.1]
[0.21.1]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.21.1

### Android

**Fixed**

- Made `HttpRequestInfo` and `HttpResponseInfo` properties public so they can be used with the
  `Logger.log()` methods directly.
- Fix NPE crash when using automatic OkHttp instrumentation via capture-plugin

## [0.21.0]
[0.21.0]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.21.0

### Both

**Changed**

- The experimental feature flag APIs have been redone and now only expose a single
  `setFeatureFlagExposure` function instead of generic setters.

### Android

**Added**

- Add JVM memory usage percent as a reported OOTB field in Resource Utilization logs.

**Fixed**

- Improve accuracy of low memory detection in `MemoryMetricsProvider`.
- Fix `NoSuchMethodError` runtime exception when consumers target newer versions of
  `androidx.compose.ui:ui`.

### iOS

**Added**

- Add app memory usage percent as a reported OOTB field in Resource Utilization logs.
- Add new default field for reporting low memory state in Resource Utilization logs.

**Fixed**

- Remove a misleading error log message at launch where no error occurred.

## [0.20.1]
[0.20.1]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.20.1

### Both

**Fixed**

- Fixed an issue where the session ID on AppExit logs would not match the previous process run
  session ID as expected.

### Android

**Changed**

- Removed `enableNativeCrashReporting` flag from `Configuration` object. From now on Native (NDK)
  crash reports will be included if `enableFatalIssueReporting` is set to true. Please note Native
  (NDK) crash detection still requires Android 12+ (API level 31 or higher)

**Fixed**

- Fixed a jni LocalReference leak that could crash the app when very large field maps or feature
  flags were sent to the logger.
- Exclude `com.squareup.retrofit2:retrofit` dependency from the generated pom.

## [0.20.0]
[0.20.0]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.20.0

### Android

**Added**

- Add `RetrofitUrlPathProvider` helper class to help extracting endpoint's url paths when using
  Retrofit services.

**Changed**

- Simplify constructor of `CaptureOkHttpEventListenerFactory`. Remove usage of `(call: Call) ->
EventListener)` in favor of `EventListener.Factory`.
- Make `HttpField.PATH_TEMPLATE` constant public so consumers can override it using a custom
  `OkHttpRequestFieldProvider`.

**Fixed**

- Fix the rendering order and position of dialog and modal windows in Session Replay.

### iOS

**Added**

- Add `rootFileURL` parameter to `Configuration` to allow customizing the storage location for SDK
  internal files.

## [0.19.1]
[0.19.1]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.19.1

### Both

**Added**

- Add threshold compression for large message/fields.
- Add support for custom fields in network responses.
- Add API to clear all feature flags.

**Changed**

- Rename `SleepMode` enum values: `ACTIVE` to `ENABLED` and `INACTIVE` to `DISABLED`.

**Fixed**

- Improved ring buffer serialization format for more efficient space usage.
- Add back the ability to disable the Session Replay feature at SDK initialization.

### Android

**Fixed**

- Remove internal OkHttp reference.

### iOS

**Changed**

- Make `HTTPRequestMetrics.init` public.

## [0.19.0]
[0.19.0]: https://github.com/bitdriftlabs/capture-sdk/releases/tag/v0.19.0

### Both

**Added**

- Add support for free-tier bitdrift plans.

**Fixed**

- Improve performance of Feature Flags writes.

### Android

**Added**

- Add ANR detection for "App Start ANR".

**Fixed**

- Improve detection for "Service ANR" for when a Service takes too long to start.
- Fix inaccurate frame symbolication in some NDK crash stacktraces.

### iOS

**Fixed**

- Improve performance of Uptime clock computations which should improve the performance all across
  the SDK.
