# Flutter Alpha Releases

The final Git alpha was 0.0.4. For 0.0.5 and later, see the [package changelog](CHANGELOG.md).

## [0.0.4]
[0.0.4]: https://github.com/bitdriftlabs/capture-sdk/tree/flutter-prototype-0.0.4

### Both

**Added**

- Nothing yet!

**Changed**

- **Breaking:** minimum Flutter bumped to 3.44+ and Dart to 3.12+ (was 3.10+), required for Android's migration to Flutter's Built-in Kotlin support.
- Updated the Android and iOS Capture SDK dependencies to 0.24.1.

**Fixed**

- Android: plugin no longer applies `org.jetbrains.kotlin.android` directly, which was triggering Flutter's Kotlin Gradle Plugin (KGP) deprecation warning and could cause a JVM-target mismatch build failure in consuming apps. Migrated to Flutter's Built-in Kotlin support instead.
- iOS: fixed `ios/capture_flutter/Package.swift` by keeping the `swift-tools-version` comment on the first line, as required by Swift Package Manager.

## [0.0.3]
[0.0.3]: https://github.com/bitdriftlabs/capture-sdk/tree/flutter-prototype-0.0.3

### Both

**Added**

- Nothing yet!

**Changed**

- Nothing yet!

**Fixed**

- Fixed Android builds for apps using `capture_flutter` by explicitly applying the Kotlin Android Gradle plugin.

## [0.0.2]
[0.0.2]: https://github.com/bitdriftlabs/capture-sdk/tree/flutter-prototype-0.0.2

### Both

**Added**

- Added `Capture.setEntityId` and `Capture.clearEntityId`.

**Changed**

- Updated the Android and iOS Capture SDK dependencies to 0.23.12.

## [0.0.1]
[0.0.1]: https://github.com/bitdriftlabs/capture-sdk/tree/flutter-prototype-0.0.1

### Both

**Added**

- Initial Flutter alpha prototype release.
- Logging, session management, persistent fields, spans, screen views, SDK status, and temporary device codes on Android and iOS.
- Flutter wireframe session replay on Android only.

**Changed**

- Uses Android Capture SDK 0.23.0 and the `BitdriftCapture` iOS SDK `~> 0.22` dependency constraint.

**Fixed**

- Nothing yet!
