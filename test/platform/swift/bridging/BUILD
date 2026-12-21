load("@rules_cc//cc:defs.bzl", "cc_library", "objc_library")
load("@rules_swift//swift:swift.bzl", "swift_library")
load("//bazel:bitdrift_build_system.bzl", "bitdrift_rust_library")
load("//bazel:config.bzl", "APPLE_TARGET_COMPATIBILITY")
load("//bazel/ios:linux_rust_cross_compile.bzl", "linux_ios_rust_cc_library")

swift_library(
    name = "CaptureTestBridging",
    testonly = True,
    srcs = glob(["**/*.swift"]),
    features = [
        "swift.enable_library_evolution",
    ],
    generates_header = True,
    module_name = "CaptureTestBridging",
    tags = [
        "macos_only",
        "manual",
    ],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = [
        "//platform/swift/source:CapturePassable",
    ],
)

objc_library(
    name = "rust_bridge",
    testonly = True,
    hdrs = [
        "CaptureTestBridge.h",
    ],
    module_name = "CaptureTestBridge",
    tags = ["macos_only"],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = [
        ":CaptureTestBridging",
        ":logger_test_bridge",
    ],
)

# objc_library doesn't let us depend directly on a rust lib, so add this indirection.
cc_library(
    name = "logger_test_bridge_raw",
    testonly = True,
    tags = ["macos_only"],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    deps = [
        ":test_swift_bridge",
        "//platform/test_helpers",
    ],
    alwayslink = True,
)

linux_ios_rust_cc_library(
    name = "logger_test_bridge",
    testonly = True,
    dep = ":logger_test_bridge_raw",
    tags = ["macos_only"],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
)

# Pure C-FFI test bridge for iOS XCTest with no Rust #[test] functions. Skip generating an empty
# native macOS rust_test and a duplicate macOS CI Clippy target; iOS XCTest targets already compile
# this library with clippy-in-compile, and standalone run_clippy.sh still lints it via clippy tags.
bitdrift_rust_library(
    name = "test_swift_bridge",
    testonly = True,
    create_ci_clippy_check = False,
    create_test = False,
    tags = ["macos_only"],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = [
        "//platform/swift/source:swift_bridge",
        "//platform/test_helpers",
    ],
)
