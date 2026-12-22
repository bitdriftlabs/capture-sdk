"""Link arm64 macOS Rust tests on Linux in mixed RBE."""

load("@build_bazel_apple_support//lib:apple_support.bzl", "apple_support")
load("@rules_rs//rs:rust_test.bzl", "rust_test")
load("@rules_rust//rust:rust_common.bzl", "BuildInfo")

def _linker_impl(ctx):
    xcode = ctx.attr._xcode_config[apple_common.XcodeVersionConfig]
    minimum = xcode.minimum_os_for_platform_type(apple_common.platform_type.macos)
    env = ctx.actions.declare_file(ctx.label.name + ".env")
    ctx.actions.write(env, "MACOSX_DEPLOYMENT_TARGET={}\nSDKROOT=${{pwd}}/{}\n".format(minimum, ctx.attr._stubs.label.workspace_root))

    # The basename "ld" selects Darwin ld syntax. Leave response files to LLD.
    wrapper = ctx.actions.declare_file(ctx.label.name)
    tools = [wrapper, ctx.file._lld]
    script = '#!/bin/sh\nset -eu\n"{}" "$@"\n'.format(ctx.file._lld.path)

    # rules_rust declares the tree in every mode. Collect debug info before
    # rustc removes temporary objects, leaving the tree empty in other modes.
    if ctx.var["COMPILATION_MODE"] == "dbg":
        tools.append(ctx.file._dsymutil)
        script += '"{}" --out "$MACOS_TEST_BINARY.dSYM" "$MACOS_TEST_BINARY"\n'.format(ctx.file._dsymutil.path)
    else:
        script += 'mkdir -p "$MACOS_TEST_BINARY.dSYM"\n'
    ctx.actions.write(wrapper, script, is_executable = True)

    # BuildInfo keeps linker inputs out of runfiles and avoids relocating
    # the crate's sources as generated rust_test compile_data would.
    return [
        DefaultInfo(files = depset([wrapper])),
        BuildInfo(
            compile_data = depset(tools + ctx.files._stubs),
            rustc_env = env,
            dep_env = None,
            flags = None,
            linker_flags = None,
            link_search_paths = None,
            out_dir = None,
        ),
    ]

darwin_linker = rule(
    implementation = _linker_impl,
    attrs = apple_support.action_required_attrs() | {
        "_dsymutil": attr.label(default = "@llvm-toolchain-minimal-linux-amd64//:bin/dsymutil", allow_single_file = True),
        "_lld": attr.label(default = "@llvm-toolchain-minimal-linux-amd64//:bin/ld64.lld", allow_single_file = True),
        "_stubs": attr.label(default = "@macos_link_stubs//:stubs"),
    },
)

def macos_rust_link(name, rustc_flags, deps, link_flags, **test_args):
    """Build a private counterpart to the native rust_test for mixed RBE.

    Args:
        name: Binary target used by the public Mac test.
        rustc_flags: Compiler flags shared with the native test.
        deps: Test dependencies shared with the native test.
        link_flags: Additional rustc flags for this Darwin link.
        **test_args: Remaining rust_test attributes.
    """
    rust_test(
        name = name,
        tags = ["manual"],
        exec_compatible_with = ["@platforms//os:linux"],
        deps = deps + ["//bazel/platforms:ld"],
        # rules_rust places the executable at the label path under BINDIR.
        rustc_env = {"MACOS_TEST_BINARY": "$(BINDIR)/{}/{}".format(native.package_name(), name)},
        rustc_flags = rustc_flags + [
            "-Clinker=$(execpath //bazel/platforms:ld)",
            "-Csplit-debuginfo=off",
            "-Clink-arg=-dead_strip_dylibs",
        ] + link_flags,
        **test_args
    )
