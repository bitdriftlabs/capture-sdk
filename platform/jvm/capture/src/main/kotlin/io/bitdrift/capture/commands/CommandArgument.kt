// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands

/** A command argument, delivered to the handler with the type the backend sent it as. */
sealed class CommandArgument {
    /** A UTF-8 string. */
    data class Text(
        /** The string. */
        val value: String,
    ) : CommandArgument()

    /** Raw bytes, delivered unchanged. */
    class Binary(
        /** The bytes, exactly as sent. */
        val value: ByteArray,
    ) : CommandArgument() {
        override fun equals(other: Any?): Boolean = other is Binary && value.contentEquals(other.value)

        override fun hashCode(): Int = value.contentHashCode()

        override fun toString(): String = "Binary(${value.size} bytes)"
    }

    /** An unsigned 64-bit integer. */
    data class UInt64(
        /** The unsigned value. */
        val value: ULong,
    ) : CommandArgument()

    /** A signed 64-bit integer. */
    data class Int64(
        /** The signed value. */
        val value: Long,
    ) : CommandArgument()

    /** A 64-bit floating point number. */
    data class Float64(
        /** The floating point value. */
        val value: Double,
    ) : CommandArgument()

    /** A boolean. */
    data class Bool(
        /** The boolean value. */
        val value: Boolean,
    ) : CommandArgument()

    internal fun encode(): Pair<Int, Any> =
        when (this) {
            is Text -> TYPE_TEXT to value
            is Binary -> TYPE_BINARY to value
            is UInt64 -> TYPE_UINT64 to value.toLong()
            is Float64 -> TYPE_FLOAT64 to value
            is Int64 -> TYPE_INT64 to value
            is Bool -> TYPE_BOOL to value
        }

    internal companion object {
        // JNI contract with `platform/jvm/core/src/commands.rs`; the values also match the iOS bridge.
        const val TYPE_TEXT = 0
        const val TYPE_BINARY = 1
        const val TYPE_UINT64 = 2
        const val TYPE_FLOAT64 = 3
        const val TYPE_INT64 = 4
        const val TYPE_BOOL = 5

        /**
         * Decodes one argument as marshalled over JNI, or returns null when the type code or the
         * value's class is not one this SDK understands.
         */
        fun decode(
            type: Int,
            value: Any?,
        ): CommandArgument? =
            when (type) {
                TYPE_TEXT -> (value as? String)?.let(::Text)
                TYPE_BINARY -> (value as? ByteArray)?.let(::Binary)
                TYPE_UINT64 -> (value as? Long)?.let { UInt64(it.toULong()) }
                TYPE_FLOAT64 -> (value as? Double)?.let(::Float64)
                TYPE_INT64 -> (value as? Long)?.let(::Int64)
                TYPE_BOOL -> (value as? Boolean)?.let(::Bool)
                else -> null
            }
    }
}
