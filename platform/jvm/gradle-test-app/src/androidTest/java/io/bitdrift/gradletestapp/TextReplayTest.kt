// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.gradletestapp

import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.google.common.truth.Truth.assertThat
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.replay.IReplayLogger
import io.bitdrift.capture.replay.ReplayCaptureMetrics
import io.bitdrift.capture.replay.ReplayPreviewClient
import io.bitdrift.capture.replay.ReplayType
import io.bitdrift.capture.replay.internal.ReplayRect
import io.bitdrift.gradletestapp.ReplayDeviceProfile.Companion.contentTop
import io.bitdrift.gradletestapp.TestUtils.assertThatTextRects
import org.junit.Assume
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class TextReplayTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val captured = CountDownLatch(1)
    private var frame: List<ReplayRect> = emptyList()

    private val replayClient =
        ReplayPreviewClient(
            object : ErrorHandler {
                override fun handleError(
                    detail: String,
                    e: Throwable?,
                ): Unit = throw AssertionError(detail, e)
            },
            object : IReplayLogger {
                override fun onScreenCaptured(
                    encodedScreen: ByteArray,
                    screen: List<ReplayRect>,
                    metrics: ReplayCaptureMetrics,
                ) {
                    frame = screen
                    captured.countDown()
                }

                override fun logVerboseInternal(message: String) = Unit

                override fun logDebugInternal(message: String) = Unit

                override fun logErrorInternal(
                    message: String,
                    e: Throwable?,
                ) = Unit
            },
            instrumentation.targetContext,
        )

    /**
     * Text is measured per line as it is laid out: one label for a single line, one per wrapped
     * line, and none for a blank line. The rects were recorded on the reference emulator.
     */
    @Test
    fun textViewsMapToOneLabelPerVisibleLine() {
        val profile = ReplayDeviceProfile.current()
        Assume.assumeTrue("label rects are calibrated for ${ReplayDeviceProfile.NEXUS_6.label}", profile.hasReferenceGeometry)

        ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
                listOf(
                    "Single line",
                    "first\n\nthird after a blank line",
                    "The quick brown fox jumps over the lazy dog and keeps running across several lines of wrapped text. ".repeat(2),
                ).forEach { text -> column.addView(TextView(activity).apply { this.text = text }) }
                // Shown in capitals, so the text laid out differs from the text set, at the same length
                column.addView(
                    TextView(activity).apply {
                        text = "all caps transformed"
                        isAllCaps = true
                    },
                )
                activity.setContentView(column)
            }
            instrumentation.waitForIdleSync()

            instrumentation.runOnMainSync { replayClient.captureScreen() }
            assertThat(captured.await(5, TimeUnit.SECONDS)).isTrue()

            assertThatTextRects(frame.filter { it.type == ReplayType.Label })
                .containsExactly(
                    // "Single line"
                    ReplayRect(ReplayType.Label, 1, contentTop + 11, 220, 48),
                    // "first", then nothing for the blank line, then "third after a blank line"
                    ReplayRect(ReplayType.Label, 0, contentTop + 67, 84, 39),
                    ReplayRect(ReplayType.Label, 0, contentTop + 153, 472, 39),
                    // The long text, wrapped onto four lines
                    ReplayRect(ReplayType.Label, 1, contentTop + 257, 1376, 49),
                    ReplayRect(ReplayType.Label, 2, contentTop + 310, 1389, 49),
                    ReplayRect(ReplayType.Label, 2, contentTop + 363, 1278, 49),
                    ReplayRect(ReplayType.Label, 1, contentTop + 415, 290, 47),
                    // "ALL CAPS TRANSFORMED"
                    ReplayRect(ReplayType.Label, 0, contentTop + 484, 579, 37),
                ).inOrder()
        }
    }
}
