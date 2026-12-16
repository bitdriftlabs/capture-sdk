// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay

import com.nhaarman.mockitokotlin2.doReturn
import com.nhaarman.mockitokotlin2.mock
import io.bitdrift.capture.replay.internal.DisplayManagers
import io.bitdrift.capture.replay.internal.ReplayDecorations
import io.bitdrift.capture.replay.internal.ReplayRect
import org.junit.Assert
import org.junit.Test

class ReplayDecorationsTest {
    private val capture =
        listOf(
            ReplayRect(ReplayType.View, 585, 48, 366, 708),
            ReplayRect(ReplayType.Label, 598, 61, 16, 16),
        )

    @Test
    fun addDecorations_prependsBoundsAtScreenOrigin() {
        val bounds = ReplayRect(ReplayType.View, 0, 0, 1080, 2400)

        val screen = decorationsFor(bounds).addDecorations(capture)

        Assert.assertEquals(listOf(bounds) + capture, screen)
    }

    // A freeform window sits away from the screen's origin, as in BIT-9994
    @Test
    fun addDecorations_movesOffsetWindowToOrigin() {
        val bounds = ReplayRect(ReplayType.View, 585, 48, 366, 708)

        val screen = decorationsFor(bounds).addDecorations(capture)

        Assert.assertEquals(
            listOf(
                ReplayRect(ReplayType.View, 0, 0, 366, 708),
                ReplayRect(ReplayType.View, 0, 0, 366, 708),
                ReplayRect(ReplayType.Label, 13, 13, 16, 16),
            ),
            screen,
        )
    }

    private fun decorationsFor(bounds: ReplayRect): ReplayDecorations {
        val displayManager: DisplayManagers = mock { on { computeDisplayRect() } doReturn bounds }
        return ReplayDecorations(displayManager)
    }
}
