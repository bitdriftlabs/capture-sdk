// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay.internal

import io.bitdrift.capture.replay.ReplayType
import java.io.OutputStream
import kotlin.experimental.or

// One byte for the type and at most two for each of x, y, width and height
internal const val MAX_ENCODED_RECT_SIZE = 9

/**
 * The core Bitdrift Replay data
 * @param type The type of the view
 * @param x The x coordinate of the view
 * @param y The y coordinate of the view
 * @param width The width of the view
 * @param height The height of the view
 */
data class ReplayRect(
    val type: ReplayType,
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
) {
    /** This rect with its position measured from the top left corner of [origin]. */
    internal fun relativeTo(origin: ReplayRect): ReplayRect = copy(x = x - origin.x, y = y - origin.y)

    /**
     * Encodes this object to an OutputStream while reducing the number of bytes used by each Integer.
     * When the integer is smaller than 255 it is encoded on 1 byte, 2 otherwise.
     */
    fun to(outputStream: OutputStream) {
        outputStream.write(toByteArray())
    }

    internal fun toByteArray(): ByteArray {
        val buffer = ByteArray(MAX_ENCODED_RECT_SIZE)
        return buffer.copyOf(writeTo(buffer, 0))
    }

    /**
     * Encodes this object into [buffer] starting at [offset], where there must be room for
     * [MAX_ENCODED_RECT_SIZE] bytes.
     * @return the offset right after the last byte written
     */
    internal fun writeTo(
        buffer: ByteArray,
        offset: Int,
    ): Int {
        buffer[offset] = type.typeValue.toByte()
        var end = writeProperty(buffer, offset, offset + 1, 0, x)
        end = writeProperty(buffer, offset, end, 1, y)
        end = writeProperty(buffer, offset, end, 2, width)
        return writeProperty(buffer, offset, end, 3, height)
    }

    private fun writeProperty(
        buffer: ByteArray,
        typeOffset: Int,
        offset: Int,
        index: Int,
        property: Int,
    ): Int {
        if (property > 255 || property < 0) {
            // The 4 most significant bits of the `type` (1st byte) is used as a mask
            // indicating if [x, y, width, height] spans 2 bytes in this order.
            // Meaning if the most significant bit is 1 then x takes two bytes, then y, etc
            buffer[typeOffset] = buffer[typeOffset] or (1 shl (7 - index)).toByte()

            // property written on 2 bytes
            buffer[offset] = (property shr 8 and 0xFF).toByte()
            buffer[offset + 1] = (property and 0xFF).toByte()
            return offset + 2
        }
        buffer[offset] = property.toByte()
        return offset + 1
    }
}
