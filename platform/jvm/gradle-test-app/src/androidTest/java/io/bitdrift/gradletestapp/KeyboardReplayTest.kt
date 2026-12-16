// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.gradletestapp

import android.os.Build
import android.view.Gravity
import android.view.WindowManager
import android.widget.EditText
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.google.common.truth.Truth.assertThat
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.replay.IReplayLogger
import io.bitdrift.capture.replay.ReplayCaptureMetrics
import io.bitdrift.capture.replay.ReplayPreviewClient
import io.bitdrift.capture.replay.ReplayType
import io.bitdrift.capture.replay.internal.ReplayRect
import org.junit.Assume
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

private const val TIMEOUT_MS = 5_000L

class KeyboardReplayTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val frames = CopyOnWriteArrayList<List<ReplayRect>>()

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
                    frames.add(screen)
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

    private fun waitUntil(
        what: String,
        condition: () -> Boolean,
    ) {
        val deadline = System.currentTimeMillis() + TIMEOUT_MS
        while (!condition()) {
            check(System.currentTimeMillis() < deadline) { "timed out waiting until $what" }
            Thread.sleep(50)
        }
    }

    /** Captures the screen and returns the frame it produced. */
    private fun captureFrame(): List<ReplayRect> {
        val framesBefore = frames.size
        instrumentation.runOnMainSync { replayClient.captureScreen() }
        waitUntil("a frame is captured") { frames.size > framesBefore }
        return frames.last()
    }

    private fun setKeyboardVisible(
        activity: ComponentActivity,
        input: EditText,
        visible: Boolean,
    ) {
        val imeType = WindowInsetsCompat.Type.ime()
        instrumentation.runOnMainSync {
            val controller = WindowCompat.getInsetsController(activity.window, input)
            if (visible) controller.show(imeType) else controller.hide(imeType)
        }
        waitUntil("the keyboard is ${if (visible) "shown" else "hidden"}") {
            var isVisible = false
            instrumentation.runOnMainSync {
                isVisible = ViewCompat.getRootWindowInsets(input)?.isVisible(imeType) == true
            }
            isVisible == visible
        }
    }

    /**
     * The window does not resize for the keyboard, so nothing in the view tree moves when it
     * appears: the keyboard rect is the only difference between the frames.
     */
    @Test
    fun showingAndHidingTheKeyboardEachProduceAFrame() {
        // Below API 30 the keyboard cannot be detected in a window that does not resize for it
        Assume.assumeTrue(Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)

        ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
            lateinit var activity: ComponentActivity
            lateinit var input: EditText
            scenario.onActivity {
                activity = it
                it.window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING)
                input = EditText(it)
                it.setContentView(input)
                input.requestFocus()
            }
            instrumentation.waitForIdleSync()

            val withoutKeyboard = captureFrame()
            assertThat(withoutKeyboard.map { it.type }).doesNotContain(ReplayType.Keyboard)

            setKeyboardVisible(activity, input, visible = true)
            val withKeyboard = captureFrame()
            assertThat(withKeyboard.last().type).isEqualTo(ReplayType.Keyboard)
            assertThat(withKeyboard.last().height).isGreaterThan(0)
            assertThat(withKeyboard.dropLast(1)).isEqualTo(withoutKeyboard)

            setKeyboardVisible(activity, input, visible = false)
            assertThat(captureFrame()).isEqualTo(withoutKeyboard)
        }
    }

    /** Panning moves the window's views up, but the keyboard stays at the bottom of the screen. */
    @Test
    fun theKeyboardStaysAtTheBottomWhenTheWindowPans() {
        ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
            lateinit var activity: ComponentActivity
            lateinit var input: EditText
            scenario.onActivity {
                activity = it
                it.window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN)
                input = EditText(it).apply { gravity = Gravity.BOTTOM }
                it.setContentView(input)
                input.requestFocus()
            }
            instrumentation.waitForIdleSync()

            setKeyboardVisible(activity, input, visible = true)
            waitUntil("the window pans") {
                val location = IntArray(2)
                instrumentation.runOnMainSync { activity.window.decorView.getLocationOnScreen(location) }
                location[1] < 0
            }

            val frame = captureFrame()
            val keyboard = frame.last()
            assertThat(keyboard.type).isEqualTo(ReplayType.Keyboard)
            assertThat(keyboard.y + keyboard.height).isEqualTo(frame.first().height)
        }
    }
}
