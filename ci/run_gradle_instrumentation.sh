#!/usr/bin/env bash

# Runs the Gradle test app's device tests.
#
#   run_gradle_instrumentation.sh start-build  Start building the APKs in the background.
#   run_gradle_instrumentation.sh              Wait for that build, if any, then run the tests.
#
# Starting the build before the emulator launches overlaps it with the emulator's boot.

set -euo pipefail

script_dir="$(dirname "${BASH_SOURCE[0]}")"
readonly script_dir
readonly work_dir="${RUNNER_TEMP:-/tmp}/gradle-instrumentation"
readonly natives_dir="$work_dir/natives"
readonly build_log="$work_dir/build.log"
readonly build_pid="$work_dir/build.pid"
readonly build_status="$work_dir/build.status"

download_natives() {
  [[ -n "${BUILDBUDDY_INVOCATION_ID:-}" ]] || return 0
  : "${BUILDBUDDY_COMMIT:?Expected BUILDBUDDY_COMMIT when BUILDBUDDY_INVOCATION_ID is set}"
  "$script_dir/wait_buildbuddy_workflow.sh" 'Android Gradle debug natives' \
    "$BUILDBUDDY_INVOCATION_ID" "$BUILDBUDDY_COMMIT" > /dev/null
  "$script_dir/download_buildbuddy_artifacts.sh" "$BUILDBUDDY_INVOCATION_ID" "$BUILDBUDDY_COMMIT" \
    "$natives_dir" libcapture.so libgradletestapp_native.so
}

run_gradle() {
  local prebuilt_args=()
  if [[ -n "${BUILDBUDDY_INVOCATION_ID:-}" ]]; then
    prebuilt_args+=(
      "-PprebuiltDebugCaptureNativeLib=$natives_dir/libcapture.so"
      "-PprebuiltDebugGradleTestAppNativeLib=$natives_dir/libgradletestapp_native.so"
    )
  fi
  # Both invocations must configure the app identically, or the second one rebuilds the APKs.
  # Naming a debug task would otherwise apply the Crashlytics plugin to the first one only.
  ./tools/android_sdk_wrapper.sh platform/jvm/gradlew -Prust-target=x86_64 -p platform/jvm \
    ${prebuilt_args[@]+"${prebuilt_args[@]}"} -PenableCrashlyticsPlugin=false \
    "$@" --build-cache --stacktrace
}

case "${1:-}" in
  start-build)
    mkdir -p "$work_dir"
    rm -f "$build_status"
    # Detach from the caller's output so the emulator action does not wait for the build.
    "$0" build < /dev/null > "$build_log" 2>&1 &
    echo "$!" > "$build_pid"
    ;;
  build)
    trap 'echo "$?" > "$build_status"' EXIT
    # Without this, the EXIT trap can record success when the build is terminated.
    trap 'exit 143' TERM
    download_natives
    run_gradle gradle-test-app:packageDebug gradle-test-app:packageDebugAndroidTest
    ;;
  "")
    adb uninstall io.bitdrift.gradletestapp.test || true
    adb uninstall io.bitdrift.gradletestapp || true

    if [[ -f "$build_pid" ]]; then
      echo "::group::Gradle build started before the emulator"
      tail -n +1 -f --pid="$(< "$build_pid")" "$build_log"
      echo "::endgroup::"
      # A build that was killed never writes its status.
      status="$(cat "$build_status" 2> /dev/null || echo 1)"
      if [[ "$status" != 0 ]]; then
        echo "::error::The Gradle build for the instrumentation tests failed. See the log group above."
        exit "$status"
      fi
    else
      download_natives
    fi
    test_args=()
    if [[ -n "${ANDROID_INSTRUMENTATION_TEST_CLASS:-}" ]]; then
      test_args+=("-Pandroid.testInstrumentationRunnerArguments.class=$ANDROID_INSTRUMENTATION_TEST_CLASS")
    fi
    run_gradle ${test_args[@]+"${test_args[@]}"} gradle-test-app:connectedCheck
    ;;
  *)
    echo "Unknown argument: $1" >&2
    exit 2
    ;;
esac
