// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay

import android.app.Activity
import android.content.Context
import android.view.View
import android.view.WindowManager.LayoutParams
import androidx.test.core.app.ApplicationProvider
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.replay.internal.DisplayManagers
import io.bitdrift.capture.replay.internal.FrameBoundsResolver
import io.bitdrift.capture.replay.internal.ReplayRect
import org.junit.Assert
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDisplay

private const val WIDTH = 1152
private const val HEIGHT = 1600

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24])
class FrameBoundsResolverTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val display = ReplayRect(ReplayType.View, 0, 0, WIDTH, HEIGHT)

    @Before
    fun setUp() {
        val shadowDisplay = shadowOf(ShadowDisplay.getDefaultDisplay())
        shadowDisplay.setRealWidth(WIDTH)
        shadowDisplay.setRealHeight(HEIGHT)
    }

    private fun resolve(vararg rootViews: View): ReplayRect {
        val windowManager =
            object : IWindowManager {
                override fun getTopMostVisibleRootView(): View? = rootViews.lastOrNull()

                override fun getAllRootViews(): List<View> = rootViews.toList()

                override fun findFirstValidActivity(): Activity? = null
            }
        return FrameBoundsResolver(DisplayManagers(context), windowManager).resolve()
    }

    /** The root view of a window at [x], [y] whose views are panned up by [pan]. */
    private fun window(
        x: Int,
        y: Int,
        width: Int = WIDTH,
        height: Int = HEIGHT,
        type: Int = LayoutParams.TYPE_BASE_APPLICATION,
        pan: Int = 0,
    ) = object : View(context) {
        init {
            layoutParams = LayoutParams(type)
            layout(0, 0, width, height)
        }

        override fun getLocationOnScreen(outLocation: IntArray) {
            outLocation[0] = x
            outLocation[1] = y - pan
        }

        override fun getLocationInWindow(outLocation: IntArray) {
            outLocation[0] = 0
            outLocation[1] = -pan
        }
    }

    @Test
    fun theFrameIsWhereTheActivityWindowReportsToBe() {
        Assert.assertEquals(display.copy(x = 585, y = 48), resolve(window(585, 48)))
    }

    @Test
    fun panningTheActivityWindowDoesNotMoveTheFrame() {
        Assert.assertEquals(display, resolve(window(0, 0, pan = 500)))
    }

    @Test
    fun dialogsPopupsAndOverlaysDoNotMoveTheFrame() {
        val types = listOf(LayoutParams.TYPE_APPLICATION, LayoutParams.TYPE_APPLICATION_PANEL, LayoutParams.TYPE_APPLICATION_OVERLAY)
        val others = types.map { window(300, 400, type = it) }

        Assert.assertEquals(display, resolve(window(0, 0), *others.toTypedArray()))
    }

    @Test
    fun aStoppedActivityDoesNotMoveTheFrame() {
        val stopped = window(300, 400).apply { visibility = View.INVISIBLE }

        Assert.assertEquals(display.copy(x = 704), resolve(window(704, 0), stopped))
    }

    @Test
    fun theDisplayIsUsedWhenNoActivityWindowFillsIt() {
        Assert.assertEquals(display, resolve(window(300, 400, width = 500, height = 600)))
        Assert.assertEquals(display, resolve())
    }
}
