// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands

import org.assertj.core.api.Assertions.assertThat
import org.junit.Test

class CommandArgumentTest {
    @Test
    fun encodesAndDecodesJniArgumentTypes() {
        // Use the native decoder's numeric codes independently of the Kotlin constants.
        val cases =
            listOf<Triple<CommandArgument, Int, Any>>(
                Triple(CommandArgument.Text("capture"), 0, "capture"),
                Triple(CommandArgument.Binary(byteArrayOf()), 1, byteArrayOf()),
                Triple(CommandArgument.Binary(byteArrayOf(0, -128, -1)), 1, byteArrayOf(0, -128, -1)),
                Triple(CommandArgument.UInt64(ULong.MAX_VALUE), 2, -1L),
                Triple(CommandArgument.Float64(1.25), 3, 1.25),
                Triple(CommandArgument.Int64(Long.MIN_VALUE), 4, Long.MIN_VALUE),
                Triple(CommandArgument.Bool(false), 5, false),
            )

        for ((argument, expectedType, expectedValue) in cases) {
            val (type, value) = argument.encode()
            assertThat(type).describedAs("JNI type code for %s", argument).isEqualTo(expectedType)
            assertThat(value.javaClass).describedAs("JNI value class for %s", argument).isEqualTo(expectedValue.javaClass)
            assertThat(value).describedAs("JNI value for %s", argument).isEqualTo(expectedValue)
            assertThat(CommandArgument.decode(type, value)).describedAs("Round trip for %s", argument).isEqualTo(argument)
        }
    }
}
