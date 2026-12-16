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
import android.view.View
import android.widget.Button
import androidx.test.core.app.ApplicationProvider
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.replay.internal.ReplayParser
import io.bitdrift.capture.replay.internal.ReplayRect
import org.junit.Assert
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
// Matches the SDK the other Robolectric suites pin; Bazel runs these on Java 11, which
// Robolectric supports only up to SDK 33.
@Config(sdk = [24])
class ReplayParserTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val errors = mutableListOf<String>()

    private fun parse(vararg rootViews: View): List<ReplayRect> {
        val windowManager =
            object : IWindowManager {
                override fun getTopMostVisibleRootView(): View? = rootViews.lastOrNull()

                override fun getAllRootViews(): List<View> = rootViews.toList()

                override fun findFirstValidActivity(): Activity? = null
            }
        val errorHandler =
            object : ErrorHandler {
                override fun handleError(
                    detail: String,
                    e: Throwable?,
                ) {
                    errors.add(detail)
                }
            }
        return ReplayParser(SessionReplayConfiguration(), errorHandler, windowManager)
            .parse(ReplayCaptureMetrics(), skipReplayComposeViews = true)
    }

    private fun opaqueView(
        width: Int,
        height: Int,
    ): View =
        View(context).apply {
            background = ColorDrawable(Color.RED)
            layout(0, 0, width, height)
        }

    @Test
    fun listsEveryWindowInOneFlatListBottomToTop() {
        val rects = parse(opaqueView(100, 100), opaqueView(50, 50))

        Assert.assertEquals(
            listOf(ReplayRect(ReplayType.View, 0, 0, 100, 100), ReplayRect(ReplayType.View, 0, 0, 50, 50)),
            rects,
        )
        Assert.assertTrue(errors.isEmpty())
    }

    /** Maps to a button rect, then fails once the text mapper reads its text. */
    private class ButtonWithUnreadableText(
        context: Context,
    ) : Button(context) {
        var isTextUnreadable = false

        override fun getText(): CharSequence {
            check(!isTextUnreadable) { "text is unreadable" }
            return super.getText()
        }
    }

    // A capture held a list per view before, so a view that failed part way contributed nothing
    @Test
    fun aViewThatFailsPartWayThroughMappingContributesNoRects() {
        val button =
            ButtonWithUnreadableText(context).apply {
                text = "label"
                layout(0, 0, 100, 100)
                isTextUnreadable = true
            }

        val rects = parse(opaqueView(100, 100), button)

        Assert.assertEquals(listOf(ReplayRect(ReplayType.View, 0, 0, 100, 100)), rects)
        Assert.assertEquals(1, errors.size)
    }
}
