// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands

import io.bitdrift.capture.experimental.ExperimentalBitdriftApi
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
     * Delegates execution and the final result to a built-in after the handler returns.
     * The parent fails if the built-in fails. Parent context wins on duplicate keys.
     * The handler and built-in have independent execution timeouts.
     *
     * @param builtin the deferred operation; constructing it does not execute it.
     * @param context fields to combine with the built-in result.
     */
    @ExperimentalBitdriftApi
    data class Builtin(
        val builtin: BuiltinCommandRequest,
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
 * A binary payload returned by a successful command, uploaded as an artifact.
 *
 * @param bytes the payload; empty for file-backed attachments.
 * @param file the file source, or null for other sources. Returning this attachment transfers ownership
 * to the SDK, which deletes the file after consumption or failure. Do not modify or reuse its path.
 * @param contentType the MIME type of the payload, e.g. `application/json`.
 */
class CommandAttachment private constructor(
    val bytes: ByteArray,
    val contentType: String,
    val file: File?,
) {
    constructor(bytes: ByteArray, contentType: String) : this(bytes, contentType, null)

    override fun equals(other: Any?): Boolean {
        val attach = other as? CommandAttachment ?: return false
        return bytes.contentEquals(attach.bytes) &&
            contentType == attach.contentType &&
            file == attach.file
    }

    override fun hashCode(): Int = 31 * bytes.contentHashCode() + listOf(contentType, file).hashCode()

    /** Factories for file-backed attachments. */
    companion object {
        /** Creates an attachment without reading the file. Ownership transfers when returned. */
        @JvmStatic
        fun file(
            file: File,
            contentType: String,
        ): CommandAttachment = CommandAttachment(ByteArray(0), contentType, file.absoluteFile)
    }
}
