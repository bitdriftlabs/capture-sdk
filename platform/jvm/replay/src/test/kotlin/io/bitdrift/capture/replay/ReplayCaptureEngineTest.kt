// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay

import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Looper
import android.view.View
import androidx.test.core.app.ApplicationProvider
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.common.MainThreadHandler
import io.bitdrift.capture.replay.internal.DisplayManagers
import io.bitdrift.capture.replay.internal.ReplayCaptureEngine
import io.bitdrift.capture.replay.internal.ReplayRect
import org.junit.Assert
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.util.concurrent.PausedExecutorService
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDisplay

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24])
class ReplayCaptureEngineTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val screens = mutableListOf<List<ReplayRect>>()
    private val executor = PausedExecutorService()

    private val logger =
        object : IReplayLogger {
            override fun onScreenCaptured(
                encodedScreen: ByteArray,
                screen: List<ReplayRect>,
                metrics: ReplayCaptureMetrics,
            ) {
                screens.add(screen)
            }

            override fun logVerboseInternal(message: String) = Unit

            override fun logDebugInternal(message: String) = Unit

            override fun logErrorInternal(
                message: String,
                e: Throwable?,
            ) = Unit
        }

    private val errorHandler =
        object : ErrorHandler {
            override fun handleError(
                detail: String,
                e: Throwable?,
            ): Unit = throw AssertionError(detail, e)
        }

    private fun windowManagerFor(view: View) =
        object : IWindowManager {
            override fun getTopMostVisibleRootView(): View = view

            override fun getAllRootViews(): List<View> = listOf(view)

            override fun findFirstValidActivity(): Activity? = null
        }

    // Rects are relative to the bounds, so both must describe the same moment
    @Test
    fun boundsAreReadWithTheViewsAndNotWhenTheFrameIsEncoded() {
        val view =
            View(context).apply {
                background = ColorDrawable(Color.RED)
                layout(0, 0, 100, 100)
            }
        val engine =
            ReplayCaptureEngine(
                SessionReplayConfiguration(),
                errorHandler,
                logger,
                MainThreadHandler(),
                windowManagerFor(view),
                DisplayManagers(context),
                executor,
            )
        val display = shadowOf(ShadowDisplay.getDefaultDisplay())
        display.setRealWidth(400)
        display.setRealHeight(800)

        engine.captureScreen(skipReplayComposeViews = true)
        shadowOf(Looper.getMainLooper()).idle()
        display.setRealWidth(800)
        display.setRealHeight(400)
        executor.runAll()

        Assert.assertEquals(
            listOf(ReplayRect(ReplayType.View, 0, 0, 400, 800), ReplayRect(ReplayType.View, 0, 0, 100, 100)),
            screens.single(),
        )
    }
}
