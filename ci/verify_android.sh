#!/bin/bash

set -exuo pipefail

readonly emulator_serial="${ANDROID_SERIAL:-emulator-5554}"
script_dir="$(dirname "${BASH_SOURCE[0]}")"
readonly script_dir

# shellcheck source=ci/android_emulator.sh
source "$script_dir/android_emulator.sh"

apk_download_pid=""
cleanup() {
  if [[ -n "$apk_download_pid" ]]; then
    kill -- "-$apk_download_pid" 2>/dev/null || true
    wait "$apk_download_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT

# Overlap waiting for and downloading android_app.apk from BuildBuddy with emulator boot readiness.
if [[ ! -f android_app.apk && -n "${BUILDBUDDY_INVOCATION_ID:-}" ]]; then
  : "${BUILDBUDDY_COMMIT:?Expected BUILDBUDDY_COMMIT when BUILDBUDDY_INVOCATION_ID is set}"
  set -m
  (
    "$script_dir/wait_buildbuddy_workflow.sh" 'Android CI artifacts' \
      "$BUILDBUDDY_INVOCATION_ID" "$BUILDBUDDY_COMMIT" > /dev/null
    "$script_dir/download_buildbuddy_artifacts.sh" \
      "$BUILDBUDDY_INVOCATION_ID" "$BUILDBUDDY_COMMIT" . android_app.apk
  ) &
  apk_download_pid=$!
  set +m
fi

wait_for_android_emulator_ready "$emulator_serial"

if [[ -n "$apk_download_pid" ]]; then
  wait "$apk_download_pid"
  apk_download_pid=""
fi

adb uninstall io.bitdrift.capture.helloworld || true
adb install android_app.apk
adb shell am start -n io.bitdrift.capture.helloworld/.MainActivity

timeout_seconds=30
elapsed=0
while ! grep -q -e 'Capture SDK properly initialized' < <(adb logcat -d); do
  if [ "$elapsed" -ge "$timeout_seconds" ]; then
    echo "Timeout after ${timeout_seconds}s waiting for Capture SDK init log"
    echo "Logcat at timeout:"
    adb logcat -d -v threadtime || true
    exit 1
  fi
  sleep 1
  elapsed=$((elapsed + 1))
done
