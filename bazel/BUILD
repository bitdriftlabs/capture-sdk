config_setting(
    name = "dbg_build",
    values = {"compilation_mode": "dbg"},
)

config_setting(
    name = "opt_build",
    values = {"compilation_mode": "opt"},
)

config_setting(
    name = "linux",
    constraint_values = [
        "@platforms//os:linux",
    ],
    visibility = ["//visibility:public"],
)

config_setting(
    name = "is_ci",
    define_values = {"build_config": "ci"},
)

alias(
    name = "zipper",
    actual = "@bazel_tools//tools/zip:zipper",
    visibility = ["//visibility:public"],
)

exports_files([
    "check_no_proto_reflection.sh",
    "pom_template.xml",
])

config_setting(
    name = "ios_device_build",
    constraint_values = [
        "@platforms//os:ios",
        "@build_bazel_apple_support//constraints:device",
    ],
)
