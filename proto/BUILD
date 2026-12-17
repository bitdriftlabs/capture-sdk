# capture-sdk - bitdrift's client SDK
# Copyright Bitdrift, Inc. All rights reserved.
#
# Use of this source code is governed by a source available license that can be found in the
# LICENSE file or at:
# https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

load("@flatbuffers//:build_defs.bzl", "flatbuffer_library_public")
load("//bazel:bitdrift_build_system.bzl", "bitdrift_rust_binary", "bitdrift_rust_test")

flatbuffer_library_public(
    name = "descriptor",
    srcs = [
        "@bitdrift_api//:buffer_log",
    ],
    outs = [
        "buffer_log.schema.json",
    ],
    # This seems crazy hacky
    include_paths = ["external/+new_git_repository+bitdrift_api/src"],
    includes = ["@bitdrift_api//:common"],
    language_flag = "--jsonschema",
)

flatbuffer_library_public(
    name = "gen_report_swift",
    srcs = [
        "@bitdrift_api//:report",
    ],
    outs = [
        "report_generated.swift",
    ],
    # This seems crazy hacky
    include_paths = ["external/+new_git_repository+bitdrift_api/src"],
    includes = ["@bitdrift_api//:common"],
    language_flag = "--swift",
)

flatbuffer_library_public(
    name = "gen_common_swift",
    srcs = [
        "@bitdrift_api//:common",
    ],
    outs = [
        "common_generated.swift",
    ],
    language_flag = "--swift",
)

bitdrift_rust_binary(
    name = "log_enum_codegen",
)

bitdrift_rust_test(
    name = "test",
    crate = ":log_enum_codegen",
)

genrule(
    name = "log_type_kt_source",
    srcs = [":descriptor"],
    outs = ["LogType.kt"],
    cmd = "$(location :log_enum_codegen) $(location :descriptor) kotlin > $(OUTS)",
    tools = [":log_enum_codegen"],
    visibility = ["//visibility:public"],
)

genrule(
    name = "log_type_swift_source",
    srcs = [":descriptor"],
    outs = ["LogType.swift"],
    cmd = "$(location :log_enum_codegen) $(location :descriptor) swift > $(OUTS)",
    tools = [":log_enum_codegen"],
    visibility = ["//visibility:public"],
)

genrule(
    name = "builtin_command_kt_source",
    outs = ["BuiltinCommandType.kt"],
    cmd = "$(location :log_enum_codegen) builtin kotlin > $(OUTS)",
    tools = [":log_enum_codegen"],
    visibility = ["//visibility:public"],
)

genrule(
    name = "builtin_command_swift_source",
    outs = ["BuiltinCommandType.swift"],
    cmd = "$(location :log_enum_codegen) builtin swift > $(OUTS)",
    tools = [":log_enum_codegen"],
    visibility = ["//visibility:public"],
)

genrule(
    name = "report_layout_kt_source",
    outs = ["ReportLayout.kt"],
    cmd = "$(location :log_enum_codegen) report-layout kotlin > $(OUTS)",
    tools = [":log_enum_codegen"],
    visibility = ["//visibility:public"],
)

genrule(
    name = "react_native_report_layout_kt_source",
    outs = ["react_native/ReportLayout.kt"],
    cmd = "$(location :log_enum_codegen) report-layout react-native-kotlin > $(OUTS)",
    tools = [":log_enum_codegen"],
    visibility = ["//visibility:public"],
)

genrule(
    name = "report_layout_swift_source",
    outs = ["ReportLayout.swift"],
    cmd = "$(location :log_enum_codegen) report-layout swift > $(OUTS)",
    tools = [":log_enum_codegen"],
    visibility = ["//visibility:public"],
)

genrule(
    name = "report_swift",
    srcs = [":gen_report_swift"],
    outs = ["Report.swift"],
    # you'd think that the generated file would include all of the imports
    # needed, and you would be wrong.
    cmd = "echo import FlatBuffers > $(OUTS) && cat $(location :gen_report_swift) >> $(OUTS)",
    visibility = ["//visibility:public"],
)

genrule(
    name = "common_swift",
    srcs = [":gen_common_swift"],
    outs = ["Common.swift"],
    # you'd think that the generated file would include all of the imports
    # needed, and you would be wrong.
    cmd = "echo import FlatBuffers > $(OUTS) && cat $(location :gen_common_swift) >> $(OUTS)",
    visibility = ["//visibility:public"],
)

filegroup(
    name = "report_swift_source",
    srcs = [
        ":common_swift",
        ":report_swift",
    ],
    visibility = ["//visibility:public"],
)
