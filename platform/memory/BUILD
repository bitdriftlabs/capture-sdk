load("//bazel:bitdrift_build_system.bzl", "bitdrift_rust_library")
load("//bazel:config.bzl", "APPLE_TARGET_COMPATIBILITY")

bitdrift_rust_library(
    name = "bd_memory_dump",
    linux_macos_test = True,
    linux_macos_test_link_deps = [
        "//bazel/platforms:macos_rust_test_iconv",
        "//bazel/platforms:macos_rust_test_objc",
    ],
    run_on_macos = True,
    tags = [
        "macos_only",
    ],
    target_compatible_with = APPLE_TARGET_COMPATIBILITY,
    visibility = ["//visibility:public"],
    deps = ["//platform/apple-runtime:bd_apple_runtime"],
)
