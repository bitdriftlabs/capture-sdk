#!/bin/bash

set -euo pipefail

# Bazel supplies llvm-ar. Use Xcode's archive tool for standalone checks.
archive_tool=${IOS_CAPTURE_AR:-$(xcrun --find ar)}
if [[ -n "${IOS_CAPTURE_XCFRAMEWORK_ROOT:-}" ]]; then
  framework_root="$IOS_CAPTURE_XCFRAMEWORK_ROOT"
else
  framework_root="$TEST_SRCDIR/$TEST_WORKSPACE/Capture.xcframework"
fi
archive="$framework_root/ios-arm64/Capture.framework/Capture"

if [[ ! -f "$archive" ]]; then
  echo "no arm64 Capture framework archive found at $archive" >&2
  exit 1
fi

simulator_archs="${IOS_CAPTURE_SIMULATOR_ARCHS:-arm64 x86_64}"
if [[ "$simulator_archs" == "arm64" ]]; then
  interfaces=(
    "$framework_root/ios-arm64/Capture.framework/Modules/Capture.swiftmodule/arm64.private.swiftinterface"
    "$framework_root/ios-arm64-simulator/Capture.framework/Modules/Capture.swiftmodule/arm64.private.swiftinterface"
  )
else
  interfaces=(
    "$framework_root/ios-arm64/Capture.framework/Modules/Capture.swiftmodule/arm64.private.swiftinterface"
    "$framework_root/ios-arm64_x86_64-simulator/Capture.framework/Modules/Capture.swiftmodule/arm64.private.swiftinterface"
    "$framework_root/ios-arm64_x86_64-simulator/Capture.framework/Modules/Capture.swiftmodule/x86_64.private.swiftinterface"
  )
fi

for interface in "${interfaces[@]}"; do
  if [[ ! -f "$interface" ]]; then
    echo "no private Swift interface found at $interface" >&2
    exit 1
  fi
done

members=$("$archive_tool" t "$archive")
metadata_members=$(grep -E '^lib\.rmeta(-link)?$' <<< "$members" || true)
if [[ -n "$metadata_members" ]]; then
  echo "Rust compiler metadata must not be shipped in the XCFramework archive:" >&2
  echo "$metadata_members" >&2
  exit 1
fi

duplicates=$(awk '/^(alloc|cfg_if|compiler_builtins|core|hashbrown|libc|rustc_demangle|rustc_std_workspace_(alloc|core)|std|std_detect|unwind)-/' <<< "$members" |
  LC_ALL=C sort |
  uniq -d)

if [[ -n "$duplicates" ]]; then
  echo "duplicate custom Rust standard-library members in $archive:" >&2
  echo "$duplicates" >&2
  exit 1
fi
