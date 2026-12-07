// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

// Generated from workflow_command.proto; do not edit.
package io.bitdrift.capture.commands

/** A well-known Capture command. Not every command is registered by every platform. */
enum class BuiltinCommandType(val wireValue: Int, val key: String) {
    DUMP_DEVICE_BUFFER(1, "dump_device_buffer"),
    TAKE_SCREENSHOT(2, "take_screenshot"),
    STACK_SAMPLING_TRACE(3, "stack_sampling_trace") {
        override fun parse(scope: CommandScope) =
            StackSamplingTraceArguments(
                durationMs = scope.argument<Long>("duration_ms"),
                frequencyHz = scope.argument<Long>("frequency_hz"),
                bufferSizeKb = scope.argument<Long>("buffer_size_kb"),
            )
    },
    USER_SETTINGS_REMOVE(4, "user_settings_remove") {
        override fun parse(scope: CommandScope) =
            UserSettingsRemoveArguments(
                key = scope.argument<String>("key"),
                fileName = scope.optionalArgument<String>("file_name"),
            )
    },
    USER_SETTINGS_SET(5, "user_settings_set") {
        override fun parse(scope: CommandScope) =
            UserSettingsSetArguments(
                key = scope.argument<String>("key"),
                value = scope.arguments["value"] ?: throw MissingCommandArgumentException("value"),
                fileName = scope.optionalArgument<String>("file_name"),
            )
    },
    USER_SETTINGS_GET(6, "user_settings_get") {
        override fun parse(scope: CommandScope) =
            UserSettingsGetArguments(
                key = scope.argument<String>("key"),
                fileName = scope.optionalArgument<String>("file_name"),
            )
    },
    USER_SETTINGS_CLEAR(7, "user_settings_clear") {
        override fun parse(scope: CommandScope) =
            UserSettingsClearArguments(
                fileName = scope.optionalArgument<String>("file_name"),
            )
    },
    FILE_LIST(8, "file_list") {
        override fun parse(scope: CommandScope) =
            FileListArguments(
                path = scope.optionalArgument<String>("path"),
            )
    },
    FILE_SIZE(9, "file_size") {
        override fun parse(scope: CommandScope) =
            FileSizeArguments(
                path = scope.optionalArgument<String>("path"),
            )
    },
    FILE_CLEAR(10, "file_clear"),
    FILE_DELETE(11, "file_delete") {
        override fun parse(scope: CommandScope) =
            FileDeleteArguments(
                path = scope.argument<String>("path"),
                recursive = scope.optionalArgument<Boolean>("recursive"),
            )
    },
    MEMORY_DUMP(12, "memory_dump") {
        override fun parse(scope: CommandScope) =
            MemoryDumpArguments(
                includeHeap = scope.argument<Boolean>("include_heap"),
            )
    },
    HEAP_PROFILE_TRACE(13, "heap_profile_trace") {
        override fun parse(scope: CommandScope) =
            HeapProfileTraceArguments(
                durationMs = scope.argument<Long>("duration_ms"),
                bufferSizeKb = scope.argument<Long>("buffer_size_kb"),
                samplingIntervalBytes = scope.argument<Long>("sampling_interval_bytes"),
                trackJavaAllocations = scope.argument<Boolean>("track_java_allocations"),
            )
    },
    SYSTEM_TRACE(14, "system_trace") {
        override fun parse(scope: CommandScope) =
            SystemTraceArguments(
                durationMs = scope.argument<Long>("duration_ms"),
            )
    },
    ;

    /** This command's generated arguments, or null if it does not use a generated parser. */
    internal open fun parse(scope: CommandScope): BuiltinCommandArguments? = null
}

/**
 * The arguments of a built-in that declares any, generated from its proto definition. Open, so a
 * consumer handles only the arguments it serves and a new command never breaks an unrelated one.
 */
internal interface BuiltinCommandArguments

internal data class StackSamplingTraceArguments(
    val durationMs: Long,
    val frequencyHz: Long,
    val bufferSizeKb: Long,
) : BuiltinCommandArguments

internal data class UserSettingsRemoveArguments(
    val key: String,
    val fileName: String?,
) : BuiltinCommandArguments

internal data class UserSettingsSetArguments(
    val key: String,
    val value: CommandArgument,
    val fileName: String?,
) : BuiltinCommandArguments

internal data class UserSettingsGetArguments(
    val key: String,
    val fileName: String?,
) : BuiltinCommandArguments

internal data class UserSettingsClearArguments(
    val fileName: String?,
) : BuiltinCommandArguments

internal data class FileListArguments(
    val path: String?,
) : BuiltinCommandArguments

internal data class FileSizeArguments(
    val path: String?,
) : BuiltinCommandArguments

internal data class FileDeleteArguments(
    val path: String,
    val recursive: Boolean?,
) : BuiltinCommandArguments

internal data class MemoryDumpArguments(
    val includeHeap: Boolean,
) : BuiltinCommandArguments

internal data class HeapProfileTraceArguments(
    val durationMs: Long,
    val bufferSizeKb: Long,
    val samplingIntervalBytes: Long,
    val trackJavaAllocations: Boolean,
) : BuiltinCommandArguments

internal data class SystemTraceArguments(
    val durationMs: Long,
) : BuiltinCommandArguments
