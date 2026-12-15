// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay

import io.bitdrift.capture.replay.internal.ReplayEncoder
import io.bitdrift.capture.replay.internal.ReplayRect
import org.junit.Assert
import org.junit.Test

class ReplayEncoderTest {
    @Test
    fun encodesRectsBackToBack() {
        val small = ReplayRect(ReplayType.Label, 1, 2, 3, 4)
        val screen = ReplayRect(ReplayType.View, 0, 0, 1080, 1920)
        val offscreen = ReplayRect(ReplayType.Button, -1000, 1000, 300, 2)

        val encoded = ReplayEncoder().encode(listOf(small, screen, offscreen))

        Assert.assertArrayEquals(small.toByteArray() + screen.toByteArray() + offscreen.toByteArray(), encoded)
    }

    @Test
    fun encodesAnEmptyCaptureToNoBytes() {
        Assert.assertEquals(0, ReplayEncoder().encode(emptyList()).size)
    }
}
