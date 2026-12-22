load("@crates//:defs.bzl", "all_crate_deps")
load("@rules_apple//apple:apple.bzl", "apple_static_xcframework")
load("@rules_apple//apple:docc.bzl", "docc_archive")
load("@rules_apple//apple:ios.bzl", "ios_static_framework")
load("@rules_cc//cc:defs.bzl", "objc_library")
load("@rules_rs//rs:rust_static_library.bzl", "rust_static_library")
load("@rules_swift//swift:swift.bzl", "swift_library")
load("@sdk_version//:sdk_version.bzl", "SDK_VERSION")
load("//bazel:bitdrift_build_system.bzl", "bitdrift_rust_library")
load("//bazel:config.bzl", "APPLE_TARGET_COMPATIBILITY", "MINIMUM_IOS_VERSION")
load("//bazel:swift_header_collector.bzl", "swift_header_collector")
load("//bazel/ios:linux_rust_cross_compile.bzl", "linux_ios_rust_cc_library")

swift_library(
    name = "ios_lib",
    package_name = "BitdriftCapture",
    # Tell the linker that it should add "-lz" when linking the library.
    # See also https://www.smileykeith.com/2022/02/23/lc-linker-option/.
    # Passing "-lz" via `linkopts` doesn't work as we produce static library and `linkopts` is not read.
    # Bazel expects to apply `linkopts` when working with dynamic libraries instead.
    srcs = glob(
        include = ["**/*.swift"],
        exclude = ["bridging/**/*.swift"],
    ) + [
        "//proto:builtin_command_swift_source",
        "//proto:log_type_swift_source",
        "//proto:report_layout_swift_source",
    ],
    copts = [
        # Xcode 27 requires an explicit language mode when emitting module interfaces.
        "-language-mode",
        "5",
        "-Xcc",
        "-Xclang",
        "-Xcc",
        "--linker-option=-lz",
    ] + select({
        "//bazel:is_ci": ["-warnings-as-errors"],
        "//conditions:default": [],
    }),
    data = [
        "//platform/swift/resources:maybe_info_plist",
        "//platform/swift/resources:privacy_manifest",
    ],
    features = [
        "swift.enable_library_evolution",
    ],
    generates_header = True,
    library_evolution = True,
    module_name = "Capture",
    private_deps = [
        ":CapturePassable",
        ":objc_bridge",
    ],
    tags = [
        "macos_only",
        "manual",
    ],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
)

swift_library(
    name = "CapturePassable",
    srcs = glob(["bridging/**/*.swift"]),
    copts = select({
        "//bazel:is_ci": ["-warnings-as-errors"],
        "//conditions:default": [],
    }),
    features = [
        "swift.enable_library_evolution",
    ],
    generates_header = True,
    module_name = "CapturePassable",
    tags = [
        "macos_only",
        "manual",
    ],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
)

bitdrift_rust_library(
    name = "swift_bridge",
    linux_macos_test = True,
    linux_macos_test_link_deps = [
        "//bazel/platforms:macos_rust_test_iconv",
        "//bazel/platforms:macos_rust_test_objc",
        "//bazel/platforms:macos_rust_test_swift_bridge_deps",
    ],
    run_on_macos = True,
    tags = [
        "macos_only",
    ],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = [
        "//platform/memory:bd_memory_dump",
        "//platform/profiler",
        "//platform/shared:platform-shared",
    ],
)

rust_static_library(
    name = "capture_rust_raw",
    srcs = ["capture_rust.rs"],
    crate_root = "capture_rust.rs",
    edition = "2024",
    proc_macro_deps = all_crate_deps(
        cargo_only = True,
        normal = True,
    ),
    skip_deps_verification = True,
    tags = ["macos_only"],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    deps = [
        ":swift_bridge",
        "//platform/crash:bd_crash_reporter",
    ] + all_crate_deps(
        cargo_only = True,
        normal = True,
    ),
)

linux_ios_rust_cc_library(
    name = "capture_rust",
    dep = ":capture_rust_raw",
    tags = ["macos_only"],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
)

objc_library(
    name = "objc_bridge",
    srcs = [
        "ObjCWrapper.mm",
        "reports/BitdriftCrashHandler.m",
        "reports/BitdriftKSCrashWrapper.m",
        "reports/DiagnosticEventReporter.m",
        "reports/DiagnosticReportWriter.m",
        "reports/MetricKitDiagnosticParsing.m",
        "reports/PreviousRunInfoRepository.m",
        "reports/PreviousRunStateCaptureSupport.m",
    ],
    hdrs = [
        "CaptureRustBridge.h",
        "ObjCWrapper.h",
        "reports/BitdriftCrashHandler.h",
        "reports/BitdriftKSCrashWrapper.h",
        "reports/DiagnosticEventReporter.h",
        "reports/DiagnosticReportWriter.h",
        "reports/MetricKitDiagnosticParsing.h",
        "reports/PreviousRunInfoRepository.h",
        "reports/PreviousRunStateCaptureSupport.h",
        "reports/bd-report-writer/ffi.h",
    ],
    module_name = "CaptureLoggerBridge",
    tags = ["macos_only"],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = [
        ":CapturePassable",
        ":bitdrift_enhanced_crash_data",
        ":capture_rust",
    ],
)

objc_library(
    name = "bitdrift_enhanced_crash_data",
    srcs = [
        "crash_handler/BitdriftKSCrashHandler.m",
        "crash_handler/ReportContext.h",
        "crash_handler/ReportWriter.c",
        "crash_handler/ReportWriter.h",
        "crash_handler/bd-bonjson/ffi.h",
    ],
    hdrs = [
        "crash_handler/BitdriftKSCrashHandler.h",
    ],
    module_name = "BitdriftEnhancedCrashData",
    tags = ["macos_only"],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = [
        ":CapturePassable",
        ":capture_rust",
        "@kscrash//:kscrash_mini",
    ],
)

apple_static_xcframework(
    name = "Capture",
    ios = {
        "device": [
            "arm64",
        ],
        "simulator": [
            "arm64",
            "x86_64",
        ],
    },
    minimum_os_versions = {
        "ios": MINIMUM_IOS_VERSION,
    },
    tags = [
        "macos_only",
    ],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = [
        ":ios_lib",
    ],
)

apple_static_xcframework(
    name = "Capture_arm64_only",
    bundle_name = "Capture",
    ios = {
        "device": [
            "arm64",
        ],
        "simulator": [
            "arm64",
        ],
    },
    minimum_os_versions = {
        "ios": MINIMUM_IOS_VERSION,
    },
    tags = [
        "macos_only",
        "manual",
    ],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = [
        ":ios_lib",
    ],
)

swift_header_collector(
    name = "capture_ios_lib_headers",
    library = ":ios_lib",
    tags = ["manual"],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
)

ios_static_framework(
    name = "capture_ios_static_framework",
    hdrs = ["capture_ios_lib_headers"],
    bundle_name = "Capture",
    minimum_os_version = MINIMUM_IOS_VERSION,
    tags = [
        "manual",
    ],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = [":ios_lib"],
)

docc_archive(
    name = "Capture.doccarchive",
    dep = ":capture_ios_static_framework",
    diagnostic_level = "information",
    enable_inherited_docs = True,
    fallback_bundle_identifier = "io.bitdrift.capture",
    fallback_bundle_version = SDK_VERSION,
    fallback_display_name = "Capture",
    hosting_base_path = "api/ios/{}".format(SDK_VERSION),
    tags = [
        "macos_only",
    ],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    transform_for_static_hosting = True,
    visibility = ["//visibility:public"],
)
