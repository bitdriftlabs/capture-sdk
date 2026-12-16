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

    private fun windowAt(
        x: Int,
        y: Int,
    ) = object : View(context) {
        override fun getLocationOnScreen(outLocation: IntArray) {
            outLocation[0] = x
            outLocation[1] = y
        }
    }

    @Test
    fun boundsStartAtTheOriginWhenViewBoundsAreSandboxed() {
        val bounds = letterboxed.inViewCoordinates { listOf(windowAt(0, 0), windowAt(115, 600)) }

        Assert.assertEquals(letterboxed.copy(x = 0), bounds)
    }

    // Two windows of the app in split screen: the other one may be the one at the origin
    @Test
    fun anotherWindowAtTheOriginDoesNotMoveTheBounds() {
        val bounds = letterboxed.inViewCoordinates { listOf(windowAt(0, 0), windowAt(704, 0)) }

        Assert.assertEquals(letterboxed, bounds)
    }

    // Android moves a freeform window up for the keyboard without updating its bounds
    @Test
    fun aWindowMovedAwayFromItsBoundsDoesNotMoveTheBounds() {
        val bounds = letterboxed.inViewCoordinates { listOf(windowAt(704, -73)) }

        Assert.assertEquals(letterboxed, bounds)
    }

    @Test
    fun boundsAtTheOriginDoNotReadTheWindows() {
        val fullScreen = ReplayRect(ReplayType.View, 0, 0, 1080, 2400)

        Assert.assertEquals(fullScreen, fullScreen.inViewCoordinates { throw AssertionError("windows were read") })
    }
}
