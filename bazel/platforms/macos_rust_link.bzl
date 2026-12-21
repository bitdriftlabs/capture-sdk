"""Split Darwin Rust tests at rustc's ordinary clang invocation in Linux-first CI."""

load("@build_bazel_apple_support//lib:apple_support.bzl", "apple_support")
load("@rules_cc//cc:action_names.bzl", "ACTION_NAMES")
load("@rules_cc//cc:find_cc_toolchain.bzl", "CC_TOOLCHAIN_TYPE", "find_cc_toolchain", "use_cc_toolchain")
load("@rules_cc//cc/common:cc_common.bzl", "cc_common")
load("@rules_rs//rs:rust_test.bzl", "rust_test")
load("@rules_rust//rust:rust_common.bzl", "BuildInfo", "DepInfo")

_PYTHON = attr.label(default = "@rules_python//python:current_py_toolchain", cfg = "exec")
_DRIVER = attr.label(default = "//bazel/platforms:rust_link.py", allow_single_file = True)
_RUST = Label("@rules_rust//rust:toolchain_type")

def _recorder_impl(ctx):
    # Only the version crosses to Linux. Xcode and SDK files belong to clang.
    xcode = ctx.attr._xcode_config[apple_common.XcodeVersionConfig]
    minimum = xcode.minimum_os_for_platform_type(apple_common.platform_type.macos)
    env = ctx.actions.declare_file(ctx.label.name + ".env")
    ctx.actions.write(env, "MACOSX_DEPLOYMENT_TARGET={}\n".format(minimum))
    python = ctx.attr._python[platform_common.ToolchainInfo].py3_runtime
    wrapper = ctx.actions.declare_file(ctx.label.name)
    ctx.actions.write(
        wrapper,
        '#!/bin/sh\nexec "{}" -I -B "{}" "$@"\n'.format(python.interpreter.path, ctx.file._driver.path),
        is_executable = True,
    )
    return [
        DefaultInfo(files = depset([wrapper])),
        # rust_test(crate = ...) relocates sources for generated compile_data
        # but keeps the original crate root. Supply the recorder as build
        # inputs instead, so neither source paths nor test runfiles change.
        BuildInfo(
            compile_data = depset([wrapper, ctx.file._driver], transitive = [ctx.attr._python[DefaultInfo].files]),
            rustc_env = env,
            dep_env = None,
            flags = None,
            linker_flags = None,
            link_search_paths = None,
            out_dir = None,
        ),
    ]

rust_link_recorder = rule(
    implementation = _recorder_impl,
    attrs = apple_support.action_required_attrs() | {"_driver": _DRIVER, "_python": _PYTHON},
)

def _macos_rust_link_impl(ctx):
    test = ctx.attr.bundle
    bundle = test[DefaultInfo].files_to_run.executable
    executable = ctx.actions.declare_file(ctx.label.name)
    rust = ctx.exec_groups["compiler"].toolchains[_RUST]
    libraries = [
        file
        for file in test[DepInfo].transitive_crate_outputs.to_list() + rust.rust_std.to_list()
        if file.extension == "rlib"
    ]
    manifest = ctx.actions.declare_file(ctx.label.name + ".rlibs")
    ctx.actions.write(manifest, ctx.actions.args().add_all(libraries).set_param_file_format("multiline"))

    cc = find_cc_toolchain(ctx)
    features = cc_common.configure_features(
        ctx = ctx,
        cc_toolchain = cc,
        requested_features = ctx.features,
        unsupported_features = ctx.disabled_features + ["rules_rust_unsupported_feature"],
    )
    action = ACTION_NAMES.cpp_link_executable
    variables = cc_common.create_link_variables(
        feature_configuration = features,
        cc_toolchain = cc,
        user_link_flags = ctx.fragments.cpp.linkopts,
    )
    linker = cc_common.get_tool_for_action(feature_configuration = features, action_name = action)
    flags = cc_common.get_memory_inefficient_command_line(
        feature_configuration = features,
        action_name = action,
        variables = variables,
    )
    env = cc_common.get_environment_variables(
        feature_configuration = features,
        action_name = action,
        variables = variables,
    )
    python = ctx.attr._python[platform_common.ToolchainInfo].py3_runtime
    args = ctx.actions.args()
    args.add_all(["-I", "-B", ctx.file._driver, "--replay", bundle, executable, linker, manifest])
    args.add_all(flags)
    outputs = [executable]
    groups = {}
    if rust.compilation_mode_opts[ctx.var["COMPILATION_MODE"]].debug_info != "0":
        dsym = ctx.actions.declare_directory(ctx.label.name + ".dSYM")
        outputs.append(dsym)
        args.add(executable, format = "LINKED_BINARY=%s")
        args.add(dsym.path, format = "DSYM_HINT_DSYM_PATH=%s")
        groups["dsym_folder"] = depset([dsym])
    ctx.actions.run(
        mnemonic = "MacRustLink",
        executable = python.interpreter,
        arguments = [args],
        inputs = depset([ctx.file._driver, bundle, manifest] + libraries, transitive = [cc.all_files, ctx.attr._python[DefaultInfo].files]),
        outputs = outputs,
        env = env,
        execution_requirements = ctx.attr._xcode_config[apple_common.XcodeVersionConfig].execution_info(),
        toolchain = CC_TOOLCHAIN_TYPE,
    )
    runfiles = test[DefaultInfo].default_runfiles
    providers = [
        DefaultInfo(executable = executable, runfiles = ctx.runfiles(
            files = [f for f in runfiles.files.to_list() if f != bundle],
            symlinks = runfiles.symlinks,
            root_symlinks = runfiles.root_symlinks,
        )),
        OutputGroupInfo(**groups),
    ]
    for provider in [RunEnvironmentInfo, testing.ExecutionInfo]:
        if provider in test:
            providers.append(test[provider])
    return providers

_macos_rust_link = rule(
    implementation = _macos_rust_link_impl,
    attrs = apple_support.action_required_attrs() | {
        "bundle": attr.label(providers = [DepInfo]),
        "_driver": _DRIVER,
        "_python": _PYTHON,
    },
    executable = True,
    fragments = ["cpp"],
    toolchains = use_cc_toolchain(),
    exec_groups = {
        "compiler": exec_group(toolchains = [_RUST], exec_compatible_with = ["@platforms//os:linux"]),
    },
)

def macos_rust_link(name, rustc_flags, deps, **test_args):
    """Build a manual compilation and a Mac executable for an opted-in test.

    Args:
        name: Name of the executable target.
        deps: Dependencies shared with the native test.
        rustc_flags: Same lint and compiler flags as the native test.
        **test_args: Shared rust_test attributes.
    """
    rust_test(
        name = name + "_inputs",
        tags = ["manual"],
        exec_compatible_with = ["@platforms//os:linux"],
        deps = deps + ["//bazel/platforms:recorder"],
        rustc_flags = rustc_flags + [
            "-Clinker=$(execpath //bazel/platforms:recorder)",
            "-Csplit-debuginfo=off",
        ],
        **test_args
    )
    _macos_rust_link(
        name = name,
        bundle = ":" + name + "_inputs",
        exec_compatible_with = ["@platforms//os:macos"],
        tags = ["manual"],
        testonly = True,
    )
