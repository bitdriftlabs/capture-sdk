// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands

import java.io.File

/**
 * The outcome of a registered command.
 *
 * Command outcome logs reserve the context keys `_result` and `_duration_ms`, and all keys
 * starting with `_command_`, `_workflow_command_`, or `_span_`.
 */
sealed class CommandResult {
    /**
     * The command completed successfully.
     *
     * @param attachment optional binary payload uploaded alongside the result.
     * @param context key-value pairs describing the result, captured as fields of the command log.
     */
    data class Success(
        val attachment: CommandAttachment? = null,
        val context: Map<String, String> = emptyMap(),
    ) : CommandResult()

    /**
     * The command failed.
     *
     * @param message the human-readable failure message.
     * @param context key-value pairs describing the failure, captured as fields of the command log.
     * Direct command results report these fields separately from the failure message.
     * @param code why it failed; [CommandErrorCode.HandlerFailed] unless the arguments were unusable.
     */
    data class Error(
        val message: String,
        val context: Map<String, String> = emptyMap(),
        val code: CommandErrorCode = CommandErrorCode.HandlerFailed,
    ) : CommandResult()
}

/**
 * An attachment or deferred built-in request returned by a successful command.
 *
 * @param bytes the payload; empty for file-backed and deferred attachments.
 * @param file the file source, or null for other sources. Returning this attachment transfers ownership
 * to the SDK, which deletes the file after consumption or failure. Do not modify or reuse its path.
 * @param contentType the MIME type of the payload, e.g. `application/json`.
 */
class CommandAttachment private constructor(
    val bytes: ByteArray,
    val contentType: String,
    val file: File?,
    internal val builtin: Builtin? = null,
) {
    internal data class Builtin(
        val command: BuiltinCommandType,
        val arguments: Map<String, CommandArgument>,
    )

    constructor(bytes: ByteArray, contentType: String) : this(bytes, contentType, null)

    override fun equals(other: Any?): Boolean {
        val attach = other as? CommandAttachment ?: return false
        return bytes.contentEquals(attach.bytes) &&
            contentType == attach.contentType &&
            file == attach.file &&
            builtin == attach.builtin
    }

    override fun hashCode(): Int = 31 * bytes.contentHashCode() + listOf(contentType, file, builtin).hashCode()

    /** Factories for file-backed and deferred attachments. */
    companion object {
        /**
         * Requests a built-in when returned in a successful result. Creating the request does not run it.
         * Its attachment and fields become part of the parent result; parent context wins on duplicate
         * keys. Its failure fails the parent. Dump Buffer takes no arguments and fails in workflows.
         * The built-in must be available on this SDK but need not be enabled for standalone invocation.
         *
         * @param command the built-in to run, not an invocation ID.
         * @param arguments named, typed arguments. Omitted values use the built-in's defaults.
         * @return a deferred request with no local payload or file.
         */
        @JvmStatic
        @JvmOverloads
        fun builtInCommand(
            command: BuiltinCommandType,
            arguments: Map<String, CommandArgument> = emptyMap(),
        ): CommandAttachment = CommandAttachment(ByteArray(0), "", null, Builtin(command, arguments.toMap()))

        /** Creates an attachment without reading the file. Ownership transfers when returned. */
        @JvmStatic
        fun file(
            file: File,
            contentType: String,
        ): CommandAttachment = CommandAttachment(ByteArray(0), contentType, file.absoluteFile)
    }
}
