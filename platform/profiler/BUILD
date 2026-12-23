load("//bazel:bitdrift_build_system.bzl", "bitdrift_rust_library", "bitdrift_rust_test")
load("//bazel/platforms:configured_test.bzl", "macos_test")

bitdrift_rust_library(
    name = "profiler",
    linux_macos_test = True,
    linux_macos_test_link_deps = [
        "//bazel/platforms:macos_rust_test_iconv",
    ],
    visibility = ["//visibility:public"],
    deps = ["//platform/unwind:bd_unwind"] + select({
        "@platforms//os:ios": ["//platform/apple-runtime:bd_apple_runtime"],
        "@platforms//os:macos": ["//platform/apple-runtime:bd_apple_runtime"],
        "//conditions:default": [],
    }),
)

# Mach capture and suspend/resume tests require an Apple ARM64 executor.
macos_test(
    name = "profiler_apple_test",
    linux_binary = ":profiler_test_cc_link",
    tags = ["macos_only"],
    target_compatible_with = select({
        "//bazel/platforms:mixed_rbe": [],
        "//conditions:default": ["@platforms//cpu:aarch64"],
    }),
    test = ":profiler_test",
)

# This binary supplies its own global allocator to measure allocations during capture.
bitdrift_rust_test(
    name = "task_memory_test_binary",
    srcs = [
        "src/task_memory.rs",
        "src/task_memory_test.rs",
        "src/test_support.rs",
    ],
    crate_root = "src/task_memory_test.rs",
    include_cargo_deps = False,
    tags = ["manual"],
    target_compatible_with = [
        "@platforms//os:macos",
        "@platforms//cpu:aarch64",
    ],
    deps = [
        "//platform/apple-runtime:bd_apple_runtime",
        "//platform/unwind:bd_unwind",
    ],
)

macos_test(
    name = "task_memory_apple_test",
    tags = ["macos_only"],
    target_compatible_with = select({
        "//bazel/platforms:mixed_rbe": [],
        "//conditions:default": ["@platforms//cpu:aarch64"],
    }),
    test = ":task_memory_test_binary",
)
