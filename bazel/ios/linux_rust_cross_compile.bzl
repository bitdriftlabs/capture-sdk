# capture-sdk - bitdrift's client SDK
# Copyright Bitdrift, Inc. All rights reserved.
#
# Use of this source code is governed by a source available license that can be found in the
# LICENSE file or at:
# https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

"""Transition iOS Rust entry points to cross-compile pure Rust on Linux RBE."""

load("@rules_cc//cc/common:cc_info.bzl", "CcInfo")

_EXTRA_EXECUTION_PLATFORMS = "//command_line_option:extra_execution_platforms"
_APPLE_PLATFORM_TYPE = "//command_line_option:apple_platform_type"
_XCODE_VERSION = "//command_line_option:xcode_version"
_SIMULATOR_VERSION = "//command_line_option:ios_simulator_version"

_LINUX_EXECUTOR = "//bazel/platforms:buildbuddy_linux_x86_64"
_MACOS_EXECUTOR = "//bazel/platforms:buildbuddy_macos_arm64"

def _linux_ios_rust_transition_impl(settings, _attr):
    exec_platforms = settings[_EXTRA_EXECUTION_PLATFORMS]
    if (
        settings[_APPLE_PLATFORM_TYPE] != "ios" or
        _LINUX_EXECUTOR not in exec_platforms or
        _MACOS_EXECUTOR not in exec_platforms
    ):
        return {
            _EXTRA_EXECUTION_PLATFORMS: exec_platforms,
            _XCODE_VERSION: settings[_XCODE_VERSION],
            _SIMULATOR_VERSION: settings[_SIMULATOR_VERSION],
        }
    return {
        # Promote Linux ahead of macOS so pure-Rust iOS libraries, staticlibs,
        # proc-macros, and pure-Rust build scripts execute on Linux RBE, while
        # rules that require an Apple C++ toolchain still resolve to macOS.
        _EXTRA_EXECUTION_PLATFORMS: [_LINUX_EXECUTOR] + [
            platform
            for platform in exec_platforms
            if platform != _LINUX_EXECUTOR
        ],
        # Xcode 26 and 27 consume identical Rust rlibs/staticlibs.
        _XCODE_VERSION: None,
        _SIMULATOR_VERSION: None,
    }

_linux_ios_rust_transition = transition(
    implementation = _linux_ios_rust_transition_impl,
    inputs = [
        _EXTRA_EXECUTION_PLATFORMS,
        _APPLE_PLATFORM_TYPE,
        _XCODE_VERSION,
        _SIMULATOR_VERSION,
    ],
    outputs = [
        _EXTRA_EXECUTION_PLATFORMS,
        _XCODE_VERSION,
        _SIMULATOR_VERSION,
    ],
)

def _linux_ios_rust_cc_library_impl(ctx):
    dep = ctx.attr.dep[0]
    providers = [
        dep[DefaultInfo],
        dep[CcInfo],
    ]
    if OutputGroupInfo in dep:
        providers.append(dep[OutputGroupInfo])
    return providers

linux_ios_rust_cc_library = rule(
    implementation = _linux_ios_rust_cc_library_impl,
    attrs = {
        "dep": attr.label(
            cfg = _linux_ios_rust_transition,
            mandatory = True,
            providers = [CcInfo],
        ),
        "_allowlist_function_transition": attr.label(
            default = "@bazel_tools//tools/allowlists/function_transition_allowlist",
        ),
    },
    provides = [CcInfo],
)
