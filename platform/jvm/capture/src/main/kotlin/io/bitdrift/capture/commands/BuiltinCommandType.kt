// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

// Generated from workflow_command.proto; do not edit.
package io.bitdrift.capture.commands

import io.bitdrift.capture.experimental.ExperimentalBitdriftApi

/**
 * The public name of a well-known Capture command, used to opt out of it with
 * [io.bitdrift.capture.Configuration.disabledBuiltinCommands]. Not every command is registered by
 * every platform. A plain set of constants rather than an enum: the backend adds commands, and
 * apps should not match on them exhaustively.
 */
class BuiltinCommandType private constructor(
    val key: String,
) {
    override fun toString(): String = key

    companion object {
        @JvmField
        val DUMP_DEVICE_BUFFER = BuiltinCommandType("dump_device_buffer")

        @JvmField
        val TAKE_SCREENSHOT = BuiltinCommandType("take_screenshot")

        @JvmField
        val STACK_SAMPLING_TRACE = BuiltinCommandType("stack_sampling_trace")

        @JvmField
        val USER_SETTINGS_REMOVE = BuiltinCommandType("user_settings_remove")

        @JvmField
        val USER_SETTINGS_SET = BuiltinCommandType("user_settings_set")

        @JvmField
        val USER_SETTINGS_GET = BuiltinCommandType("user_settings_get")

        @JvmField
        val USER_SETTINGS_CLEAR = BuiltinCommandType("user_settings_clear")

        @JvmField
        val FILE_LIST = BuiltinCommandType("file_list")

        @JvmField
        val FILE_SIZE = BuiltinCommandType("file_size")

        @JvmField
        val FILE_CLEAR = BuiltinCommandType("file_clear")

        @JvmField
        val FILE_DELETE = BuiltinCommandType("file_delete")

        @JvmField
        val MEMORY_DUMP = BuiltinCommandType("memory_dump")

        @JvmField
        val HEAP_PROFILE_TRACE = BuiltinCommandType("heap_profile_trace")

        @JvmField
        val SYSTEM_TRACE = BuiltinCommandType("system_trace")

        /**
         * Every command this SDK version knows, in wire order, for example to disable them all.
         * Declared after the constants, which are initialized first.
         */
        @JvmField
        val entries: List<BuiltinCommandType> =
            listOf(
                DUMP_DEVICE_BUFFER,
                TAKE_SCREENSHOT,
                STACK_SAMPLING_TRACE,
                USER_SETTINGS_REMOVE,
                USER_SETTINGS_SET,
                USER_SETTINGS_GET,
                USER_SETTINGS_CLEAR,
                FILE_LIST,
                FILE_SIZE,
                FILE_CLEAR,
                FILE_DELETE,
                MEMORY_DUMP,
                HEAP_PROFILE_TRACE,
                SYSTEM_TRACE,
            )
    }
}

/**
 * The SDK's typed handle on a built-in. Each object pairs the public [type] with the [wireValue]
 * the core dispatches on, and [parse] returns that command's own arguments class, so a handler
 * reads typed arguments without a cast. A missing or mistyped argument fails the invocation with
 * `invalid_arguments`.
 */
@Suppress("ClassName", "ktlint:standard:class-naming")
internal sealed class BuiltinCommand<out A : BuiltinCommandArguments>(
    val type: BuiltinCommandType,
    val wireValue: Int,
) {
    abstract fun parse(scope: CommandScope): A

    data object DUMP_DEVICE_BUFFER : BuiltinCommand<NoArguments>(BuiltinCommandType.DUMP_DEVICE_BUFFER, 1) {
        override fun parse(scope: CommandScope) = NoArguments
    }

    data object TAKE_SCREENSHOT : BuiltinCommand<NoArguments>(BuiltinCommandType.TAKE_SCREENSHOT, 2) {
        override fun parse(scope: CommandScope) = NoArguments
    }

    data object STACK_SAMPLING_TRACE : BuiltinCommand<StackSamplingTraceArguments>(BuiltinCommandType.STACK_SAMPLING_TRACE, 3) {
        override fun parse(scope: CommandScope) =
            StackSamplingTraceArguments(
                durationMs = scope.argument<Long>("duration_ms"),
                frequencyHz = scope.argument<Long>("frequency_hz"),
                bufferSizeKb = scope.argument<Long>("buffer_size_kb"),
            )
    }

    data object USER_SETTINGS_REMOVE : BuiltinCommand<UserSettingsRemoveArguments>(BuiltinCommandType.USER_SETTINGS_REMOVE, 4) {
        override fun parse(scope: CommandScope) =
            UserSettingsRemoveArguments(
                key = scope.argument<String>("key"),
                fileName = scope.optionalArgument<String>("file_name"),
            )
    }

    data object USER_SETTINGS_SET : BuiltinCommand<UserSettingsSetArguments>(BuiltinCommandType.USER_SETTINGS_SET, 5) {
        override fun parse(scope: CommandScope) =
            UserSettingsSetArguments(
                key = scope.argument<String>("key"),
                value = scope.arguments["value"] ?: throw MissingCommandArgumentException("value"),
                fileName = scope.optionalArgument<String>("file_name"),
            )
    }

    data object USER_SETTINGS_GET : BuiltinCommand<UserSettingsGetArguments>(BuiltinCommandType.USER_SETTINGS_GET, 6) {
        override fun parse(scope: CommandScope) =
            UserSettingsGetArguments(
                key = scope.argument<String>("key"),
                fileName = scope.optionalArgument<String>("file_name"),
            )
    }

    data object USER_SETTINGS_CLEAR : BuiltinCommand<UserSettingsClearArguments>(BuiltinCommandType.USER_SETTINGS_CLEAR, 7) {
        override fun parse(scope: CommandScope) =
            UserSettingsClearArguments(
                fileName = scope.optionalArgument<String>("file_name"),
            )
    }

    data object FILE_LIST : BuiltinCommand<FileListArguments>(BuiltinCommandType.FILE_LIST, 8) {
        override fun parse(scope: CommandScope) =
            FileListArguments(
                path = scope.optionalArgument<String>("path"),
            )
    }

    data object FILE_SIZE : BuiltinCommand<FileSizeArguments>(BuiltinCommandType.FILE_SIZE, 9) {
        override fun parse(scope: CommandScope) =
            FileSizeArguments(
                path = scope.optionalArgument<String>("path"),
            )
    }

    data object FILE_CLEAR : BuiltinCommand<NoArguments>(BuiltinCommandType.FILE_CLEAR, 10) {
        override fun parse(scope: CommandScope) = NoArguments
    }

    data object FILE_DELETE : BuiltinCommand<FileDeleteArguments>(BuiltinCommandType.FILE_DELETE, 11) {
        override fun parse(scope: CommandScope) =
            FileDeleteArguments(
                path = scope.argument<String>("path"),
                recursive = scope.optionalArgument<Boolean>("recursive"),
            )
    }

    data object MEMORY_DUMP : BuiltinCommand<MemoryDumpArguments>(BuiltinCommandType.MEMORY_DUMP, 12) {
        override fun parse(scope: CommandScope) =
            MemoryDumpArguments(
                includeHeap = scope.argument<Boolean>("include_heap"),
            )
    }

    data object HEAP_PROFILE_TRACE : BuiltinCommand<HeapProfileTraceArguments>(BuiltinCommandType.HEAP_PROFILE_TRACE, 13) {
        override fun parse(scope: CommandScope) =
            HeapProfileTraceArguments(
                durationMs = scope.argument<Long>("duration_ms"),
                bufferSizeKb = scope.argument<Long>("buffer_size_kb"),
                samplingIntervalBytes = scope.argument<Long>("sampling_interval_bytes"),
                trackJavaAllocations = scope.argument<Boolean>("track_java_allocations"),
            )
    }

    data object SYSTEM_TRACE : BuiltinCommand<SystemTraceArguments>(BuiltinCommandType.SYSTEM_TRACE, 14) {
        override fun parse(scope: CommandScope) =
            SystemTraceArguments(
                durationMs = scope.argument<Long>("duration_ms"),
            )
    }
}

/**
 * The arguments of a built-in, generated from its proto definition. Open, so a consumer handles
 * only the arguments it serves and a new command never breaks an unrelated one.
 */
internal interface BuiltinCommandArguments

/** The arguments of a command that declares none. */
internal data object NoArguments : BuiltinCommandArguments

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

/**
 * A deferred built-in operation. Creating a request does not execute it; return it using
 * `success(builtin = request)` to delegate execution and the final result to the SDK.
 * The built-in must be supported and installed on the device; disabling it at startup also
 * disables these requests. It need not be enabled for standalone use in the Commands Repository.
 * The parent fails if the built-in fails. Parent fields win on duplicate keys.
 */
class BuiltinCommandRequest internal constructor(
    internal val commandType: Int,
    internal val arguments: Map<String, CommandArgument> = emptyMap(),
) {
    override fun equals(other: Any?): Boolean =
        other is BuiltinCommandRequest && commandType == other.commandType && arguments == other.arguments

    override fun hashCode(): Int = 31 * commandType + arguments.hashCode()

    @ExperimentalBitdriftApi
    companion object {

        /** Buffer dumps are only supported for direct commands, not workflows. */
        fun dumpDeviceBuffer(): BuiltinCommandRequest =
            BuiltinCommandRequest(BuiltinCommand.DUMP_DEVICE_BUFFER.wireValue)

        fun takeScreenshot(): BuiltinCommandRequest =
            BuiltinCommandRequest(BuiltinCommand.TAKE_SCREENSHOT.wireValue)

        fun stackSamplingTrace(
            durationMs: Long = 3000L,
            frequencyHz: Long = 100L,
            bufferSizeKb: Long = 2048L,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.STACK_SAMPLING_TRACE.wireValue,
                buildMap {
                    put("duration_ms", CommandArgument.Int64(durationMs))
                    put("frequency_hz", CommandArgument.Int64(frequencyHz))
                    put("buffer_size_kb", CommandArgument.Int64(bufferSizeKb))
                },
            )

        fun userSettingsRemove(
            key: String,
            fileName: String? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.USER_SETTINGS_REMOVE.wireValue,
                buildMap {
                    put("key", CommandArgument.Text(key))
                    fileName?.let { put("file_name", CommandArgument.Text(it)) }
                },
            )

        fun userSettingsSet(
            key: String,
            value: String,
            fileName: String? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.USER_SETTINGS_SET.wireValue,
                buildMap {
                    put("key", CommandArgument.Text(key))
                    put("value", CommandArgument.Text(value))
                    fileName?.let { put("file_name", CommandArgument.Text(it)) }
                },
            )

        fun userSettingsSet(
            key: String,
            value: Boolean,
            fileName: String? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.USER_SETTINGS_SET.wireValue,
                buildMap {
                    put("key", CommandArgument.Text(key))
                    put("value", CommandArgument.Bool(value))
                    fileName?.let { put("file_name", CommandArgument.Text(it)) }
                },
            )

        fun userSettingsSet(
            key: String,
            value: Long,
            fileName: String? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.USER_SETTINGS_SET.wireValue,
                buildMap {
                    put("key", CommandArgument.Text(key))
                    put("value", CommandArgument.Int64(value))
                    fileName?.let { put("file_name", CommandArgument.Text(it)) }
                },
            )

        fun userSettingsSet(
            key: String,
            value: Double,
            fileName: String? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.USER_SETTINGS_SET.wireValue,
                buildMap {
                    put("key", CommandArgument.Text(key))
                    put("value", CommandArgument.Float64(value))
                    fileName?.let { put("file_name", CommandArgument.Text(it)) }
                },
            )

        fun userSettingsGet(
            key: String,
            fileName: String? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.USER_SETTINGS_GET.wireValue,
                buildMap {
                    put("key", CommandArgument.Text(key))
                    fileName?.let { put("file_name", CommandArgument.Text(it)) }
                },
            )

        fun userSettingsClear(
            fileName: String? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.USER_SETTINGS_CLEAR.wireValue,
                buildMap {
                    fileName?.let { put("file_name", CommandArgument.Text(it)) }
                },
            )

        fun fileList(
            path: String? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.FILE_LIST.wireValue,
                buildMap {
                    path?.let { put("path", CommandArgument.Text(it)) }
                },
            )

        fun fileSize(
            path: String? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.FILE_SIZE.wireValue,
                buildMap {
                    path?.let { put("path", CommandArgument.Text(it)) }
                },
            )

        fun fileClear(): BuiltinCommandRequest =
            BuiltinCommandRequest(BuiltinCommand.FILE_CLEAR.wireValue)

        fun fileDelete(
            path: String,
            recursive: Boolean? = null,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.FILE_DELETE.wireValue,
                buildMap {
                    put("path", CommandArgument.Text(path))
                    recursive?.let { put("recursive", CommandArgument.Bool(it)) }
                },
            )

        fun memoryDump(): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.MEMORY_DUMP.wireValue,
                buildMap {
                    put("include_heap", CommandArgument.Bool(true))
                },
            )

        fun heapProfileTrace(
            durationMs: Long = 5000L,
            bufferSizeKb: Long = 8192L,
            samplingIntervalBytes: Long = 65536L,
            trackJavaAllocations: Boolean = true,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.HEAP_PROFILE_TRACE.wireValue,
                buildMap {
                    put("duration_ms", CommandArgument.Int64(durationMs))
                    put("buffer_size_kb", CommandArgument.Int64(bufferSizeKb))
                    put("sampling_interval_bytes", CommandArgument.Int64(samplingIntervalBytes))
                    put("track_java_allocations", CommandArgument.Bool(trackJavaAllocations))
                },
            )

        fun systemTrace(
            durationMs: Long = 5000L,
        ): BuiltinCommandRequest =
            BuiltinCommandRequest(
                BuiltinCommand.SYSTEM_TRACE.wireValue,
                buildMap {
                    put("duration_ms", CommandArgument.Int64(durationMs))
                },
            )
    }
}
