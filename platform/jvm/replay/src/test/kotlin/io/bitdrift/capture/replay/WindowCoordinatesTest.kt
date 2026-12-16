// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay

import android.content.Context
import android.view.View
import androidx.test.core.app.ApplicationProvider
import io.bitdrift.capture.replay.internal.ReplayRect
import io.bitdrift.capture.replay.internal.inViewCoordinates
import org.junit.Assert
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24])
class WindowCoordinatesTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val letterboxed = ReplayRect(ReplayType.View, 704, 0, 1152, 1600)

    /** A root view that is not attached reports 0,0 as its window's origin. */
    private fun rootAtOrigin(
        width: Int,
        height: Int,
    ) = View(context).apply { layout(0, 0, width, height) }

    @Test
    fun boundsStartAtTheOriginWhenTheWindowThatFillsThemDoes() {
        val bounds = letterboxed.inViewCoordinates { listOf(rootAtOrigin(1152, 1600)) }

        Assert.assertEquals(letterboxed.copy(x = 0), bounds)
    }

    @Test
    fun aSmallerWindowAtTheOriginDoesNotMoveTheBounds() {
        val bounds = letterboxed.inViewCoordinates { listOf(rootAtOrigin(100, 100)) }

        Assert.assertEquals(letterboxed, bounds)
    }

    @Test
    fun boundsAtTheOriginDoNotReadTheWindows() {
        val fullScreen = ReplayRect(ReplayType.View, 0, 0, 1080, 2400)

        Assert.assertEquals(fullScreen, fullScreen.inViewCoordinates { throw AssertionError("windows were read") })
    }
}
