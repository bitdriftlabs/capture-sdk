# Change Log

## [0.0.5]
[0.0.5]: https://github.com/bitdriftlabs/capture-sdk/compare/flutter-prototype-0.0.4...flutter-prototype-0.0.5

First pub.dev release of `bitdrift_capture`. Changes since the 0.0.4 Git alpha follow.

### Both

**Added**

- Log HTTP requests and responses with `CaptureHttpClient` for `package:http`, or record them manually with `Capture.logNetworkRequest` and `Capture.logNetworkResponse`.
- Uncaught Dart errors are logged automatically. Pass `enableDartErrorReporting: false` to opt out, or use `Capture.reportError` to report a caught error.
- Record app launch time and feature flag exposures, read previous run information, and change sleep mode at runtime.

**Changed**

- **Breaking:** The package was renamed from `capture_flutter` to `bitdrift_capture`. Update the dependency name and import `package:bitdrift_capture/bitdrift_capture.dart`.
- **Breaking:** `Capture.start()` now takes `sessionConfiguration` instead of `sessionStrategy`. For a fixed session, omit the inactivity timeout. For activity-based sessions, set `SessionConfiguration(inactivityTimeout: 30 * 60)` for a 30-minute timeout. You can also supply an initial session ID and a session-change callback.
- Updated the native Capture SDK dependencies to 0.53.0.

**Fixed**

- Session replay captures the final frame of animations and navigation transitions.

### Android

**Fixed**

- HTTP response logs include the response data when using `CaptureHttpClient` or `Capture.logNetworkResponse`.

### iOS

**Added**

- Added wireframe session replay for Flutter views.

**Changed**

- The plugin requires Swift Package Manager. Enable SwiftPM if your app previously disabled it.

**Fixed**

- `Capture.setEntityId` and `Capture.clearEntityId` are available when integrating through Swift Package Manager.

## [0.0.4]
[0.0.4]: https://github.com/bitdriftlabs/capture-sdk/compare/flutter-prototype-0.0.3...flutter-prototype-0.0.4

Released as a Git alpha under the name `capture_flutter`.

### Both

**Added**

- Nothing yet!

**Changed**

- Raised the minimum supported versions to Flutter 3.44 and Dart 3.12.
- Updated the Android and iOS Capture SDK dependencies to 0.24.1.

**Fixed**

- Nothing yet!

### Android

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Migrated the plugin to Flutter's built-in Kotlin support to fix JVM target mismatches in consuming apps.

### iOS

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Fixed the Swift tools version declaration in the plugin's `Package.swift` so SwiftPM can load it.

[Earlier Git alpha releases](https://github.com/bitdriftlabs/capture-sdk/blob/flutter-prototype-0.0.4/platform/capture_flutter/ALPHA_RELEASES.md)
