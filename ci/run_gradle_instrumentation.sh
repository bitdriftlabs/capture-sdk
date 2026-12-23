#!/usr/bin/env bash

set -euo pipefail

script_dir="$(dirname "${BASH_SOURCE[0]}")"
readonly script_dir

adb uninstall io.bitdrift.gradletestapp.test || true
adb uninstall io.bitdrift.gradletestapp || true

prebuilt_args=()
if [[ -n "${BUILDBUDDY_INVOCATION_ID:-}" ]]; then
  : "${BUILDBUDDY_COMMIT:?Expected BUILDBUDDY_COMMIT when BUILDBUDDY_INVOCATION_ID is set}"
  natives_dir="${RUNNER_TEMP:-/tmp}/gradle-debug-natives"
  "$script_dir/wait_buildbuddy_workflow.sh" 'Android Gradle debug natives' \
    "$BUILDBUDDY_INVOCATION_ID" "$BUILDBUDDY_COMMIT" > /dev/null
  "$script_dir/download_buildbuddy_artifacts.sh" "$BUILDBUDDY_INVOCATION_ID" "$BUILDBUDDY_COMMIT" \
    "$natives_dir" libcapture.so libgradletestapp_native.so
  prebuilt_args+=(
    "-PprebuiltDebugCaptureNativeLib=$natives_dir/libcapture.so"
    "-PprebuiltDebugGradleTestAppNativeLib=$natives_dir/libgradletestapp_native.so"
  )
fi

test_args=()
if [[ -n "${ANDROID_INSTRUMENTATION_TEST_CLASS:-}" ]]; then
  test_args+=("-Pandroid.testInstrumentationRunnerArguments.class=$ANDROID_INSTRUMENTATION_TEST_CLASS")
fi

# Keep the aggregate task name so the app's Crashlytics setup stays consistent in CI.
./tools/android_sdk_wrapper.sh platform/jvm/gradlew -Prust-target=x86_64 -p platform/jvm \
  "${prebuilt_args[@]}" \
  "${test_args[@]}" gradle-test-app:connectedCheck --build-cache --stacktrace
