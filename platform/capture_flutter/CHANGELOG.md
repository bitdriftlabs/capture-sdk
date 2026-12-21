# Change Log

## [Unreleased]
[Unreleased]: https://github.com/bitdriftlabs/capture-sdk/compare/flutter-prototype-0.0.4...HEAD

### Both

**Added**

- Uncaught Dart errors are logged automatically. Use `Capture.reportError` to report caught errors.

**Changed**

- **Breaking:** Rename the package to `bitdrift_capture`. Update the dependency name and import `package:bitdrift_capture/bitdrift_capture.dart`.
- **Breaking:** Replace `sessionStrategy` in `Capture.start()` with `sessionConfiguration`. Use `SessionConfiguration` to set the initial session ID, inactivity timeout, and new-session callback.

**Fixed**

- Session replay now captures the final frame of animations and navigation transitions.

### Android

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Fixed HTTP response logging for `CaptureHttpClient` and `Capture.logNetworkResponse`.

### iOS

**Added**

- Added session replay support.

**Changed**

- The plugin now requires Swift Package Manager. Apps that disabled SwiftPM must enable it before upgrading.

**Fixed**

- Fixed `setEntityId` and `clearEntityId` when integrating with Swift Package Manager.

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
