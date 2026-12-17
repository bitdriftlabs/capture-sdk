// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay

import android.graphics.Color
import android.view.View
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.testTag
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.replay.internal.ReplayParser
import io.bitdrift.capture.replay.internal.ReplayRect
import org.junit.Assert
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper

/**
 * How Compose is captured on versions before 1.10.0, which do not say which containers have a
 * background. This module is tested with one of those, and the test app with a newer one.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24])
class ComposeWithoutShapesTest {
    private val errorHandler =
        object : ErrorHandler {
            override fun handleError(
                detail: String,
                e: Throwable?,
            ): Unit = throw AssertionError(detail, e)
        }

    /** Captures a full-screen view with a full-screen Compose container above it, unless [container] is null. */
    private fun capture(container: Modifier?): List<ReplayRect> =
        Robolectric.buildActivity(ComponentActivity::class.java).use { controller ->
            val activity = controller.create().get()
            val root = FrameLayout(activity)
            root.addView(View(activity).apply { setBackgroundColor(Color.RED) })
            container?.let { modifier ->
                val composeView = ComposeView(activity)
                composeView.setContent {
                    Layout(modifier) { _, constraints -> layout(constraints.maxWidth, constraints.maxHeight) {} }
                }
                root.addView(composeView)
            }
            activity.setContentView(root)
            controller.start().resume().visible()
            ShadowLooper.idleMainLooper()

            ReplayParser(SessionReplayConfiguration(), errorHandler)
                .parse(listOf(root), ReplayCaptureMetrics(), skipReplayComposeViews = false)
        }

    @Test
    fun aComposeViewThatDrawsNothingAddsNothing() {
        Assert.assertEquals(capture(container = null), capture(Modifier))
    }

    @Test
    fun aTaggedContainerIsAssumedToPaint() {
        val withoutCompose = capture(container = null)

        val captured = capture(Modifier.testTag("tag"))

        Assert.assertEquals(withoutCompose + withoutCompose.last(), captured)
        Assert.assertEquals(ReplayType.View, captured.last().type)
    }
}
