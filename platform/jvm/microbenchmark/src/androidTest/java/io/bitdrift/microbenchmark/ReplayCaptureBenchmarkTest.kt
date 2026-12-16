// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")

package io.bitdrift.microbenchmark

import android.app.Activity
import android.graphics.Color
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.benchmark.junit4.BenchmarkRule
import androidx.benchmark.junit4.measureRepeatedOnMainThread
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.bitdrift.capture.Capture
import io.bitdrift.capture.CaptureJniLibrary
import io.bitdrift.capture.Configuration
import io.bitdrift.capture.JniRuntime
import io.bitdrift.capture.LoggerImpl
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.common.MainThreadHandler
import io.bitdrift.capture.common.WindowManager
import io.bitdrift.capture.events.SessionReplayTarget
import io.bitdrift.capture.providers.session.SessionStrategy
import io.bitdrift.capture.replay.IReplayLogger
import io.bitdrift.capture.threading.CaptureDispatchers
import io.bitdrift.capture.replay.ReplayCaptureMetrics
import io.bitdrift.capture.replay.SessionReplayConfiguration
import io.bitdrift.capture.replay.SessionReplayController
import io.bitdrift.capture.replay.internal.DisplayManagers
import io.bitdrift.capture.replay.internal.ReplayRect
import io.bitdrift.capture.replay.internal.ReplayCaptureEngine
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.After
import org.junit.Assert
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit

private const val ROWS = 57
private const val VIEWS_PER_ROW = 7
private const val ROW_HEIGHT_PX = 36

/**
 * Cost of one session replay screen capture on an Android View hierarchy of about 400 views, the
 * size of the densest screens sampled in production.
 *
 * The whole pipeline is measured the way it runs in an app, except that it is kept on the main
 * thread: walking the view tree, filtering, encoding and handing the frame to the logger. Internal
 * messages go through the real [SessionReplayTarget] and [LoggerImpl], with internal logging at
 * its default (off), so the benchmark includes whatever a capture pays for logging nobody reads.
 */
@RunWith(AndroidJUnit4::class)
class ReplayCaptureBenchmarkTest {
    @get:Rule
    val benchmarkRule = BenchmarkRule()

    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    /** Runs what the capture engine hands it right away, keeping a capture on the calling thread. */
    private class DirectExecutorService : AbstractExecutorService() {
        override fun execute(command: Runnable) = command.run()

        override fun shutdown() = Unit

        override fun shutdownNow(): MutableList<Runnable> = mutableListOf()

        override fun isShutdown(): Boolean = false

        override fun isTerminated(): Boolean = false

        override fun awaitTermination(
            timeout: Long,
            unit: TimeUnit,
        ): Boolean = true
    }

    private val errorHandler =
        object : ErrorHandler {
            override fun handleError(
                detail: String,
                e: Throwable?,
            ): Unit = throw AssertionError(detail, e)
        }

    @After
    fun tearDown() {
        // Replay's internal messages must not reach a logger that is about to be destroyed
        SessionReplayController.L.logger = null
        (Capture.logger() as? LoggerImpl)?.let {
            it.shutdown()
            // The logger's lifecycle callbacks are unregistered on the main thread, and the activity
            // closed by the test still has callbacks in flight. Both settle before the logger goes.
            instrumentation.waitForIdleSync()
            // Those callbacks hand their logging to the background executor, so that has to drain too
            CaptureDispatchers.CommonBackground.executorService
                .submit {}
                .get()
            CaptureJniLibrary.destroyLogger(it.loggerId)
        }
        Capture.Logger.resetShared()
    }

    /**
     * Rows that exercise each way a view gets mapped: containers no mapper recognises, text that
     * the generic mappers split into lines, and widgets resolved by class name. About half of the
     * views carry a resource id, as inflated layouts do.
     *
     * @return a view whose position can be nudged to make the next capture differ from the last
     */
    private fun buildScreen(activity: Activity): View {
        val screen = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        repeat(ROWS) { index ->
            val row = LinearLayout(activity).apply { id = android.R.id.widget_frame }
            row.addView(
                TextView(activity).apply {
                    id = android.R.id.text1
                    text = "Row $index"
                },
                LinearLayout.LayoutParams(0, ROW_HEIGHT_PX, 2f),
            )
            row.addView(
                ImageView(activity).apply { id = android.R.id.icon },
                LinearLayout.LayoutParams(ROW_HEIGHT_PX, ROW_HEIGHT_PX),
            )
            row.addView(
                Button(activity).apply { id = android.R.id.button1 },
                LinearLayout.LayoutParams(0, ROW_HEIGHT_PX, 1f),
            )
            row.addView(
                View(activity).apply { setBackgroundColor(Color.RED) },
                LinearLayout.LayoutParams(ROW_HEIGHT_PX, ROW_HEIGHT_PX),
            )
            row.addView(
                FrameLayout(activity).apply { addView(TextView(activity).apply { text = "Detail $index" }) },
                LinearLayout.LayoutParams(0, ROW_HEIGHT_PX, 2f),
            )
            screen.addView(row, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, ROW_HEIGHT_PX))
        }
        activity.setContentView(screen)
        return screen.getChildAt(0)
    }

    /**
     * The Compose counterpart of [buildScreen]: about 400 semantics nodes under one Compose view.
     *
     * @return the view hosting the composition
     */
    private fun buildComposeScreen(activity: ComponentActivity): View {
        activity.setContent {
            Column {
                repeat(ROWS) { index ->
                    Row(Modifier.testTag("row")) {
                        Text("Row $index")
                        Button(onClick = {}) { Text("Go") }
                        Box(Modifier.size(4.dp).testTag("box"))
                        Box(Modifier.testTag("detail")) { Text("Detail $index") }
                    }
                }
            }
        }
        return activity.findViewById(android.R.id.content)
    }

    /** Captures once with a logger that only looks at the result, to check the screen is really being read. */
    private fun assertScreenIsCaptured(windowManager: WindowManager) {
        var capturedRects = 0
        val recordingLogger =
            object : IReplayLogger {
                override fun onScreenCaptured(
                    encodedScreen: ByteArray,
                    screen: List<ReplayRect>,
                    metrics: ReplayCaptureMetrics,
                ) {
                    capturedRects = screen.size
                }

                override fun logVerboseInternal(message: String) = Unit

                override fun logDebugInternal(message: String) = Unit

                override fun logErrorInternal(
                    message: String,
                    e: Throwable?,
                ) = Unit
            }
        val captureScreen = newCapture(recordingLogger, windowManager)
        instrumentation.runOnMainSync { captureScreen() }
        // Every row maps to at least its two labels, image, button and coloured view
        Assert.assertTrue("only $capturedRects rects were captured", capturedRects >= ROWS * 5)
    }

    /** A capture engine reporting to [logger], wrapped as the call that captures one screen. */
    private fun newCapture(
        logger: IReplayLogger,
        windowManager: WindowManager,
    ): () -> Unit {
        val engine =
            ReplayCaptureEngine(
                SessionReplayConfiguration(),
                errorHandler,
                logger,
                MainThreadHandler(),
                windowManager,
                DisplayManagers(instrumentation.targetContext),
                DirectExecutorService(),
            )
        return { engine.captureScreen(skipReplayComposeViews = false) }
    }

    private fun benchmarkCapture(
        changeScreenBetweenCaptures: Boolean,
        buildScreen: (ComponentActivity) -> View = ::buildScreen,
    ) {
        CaptureJniLibrary.load()
        Capture.Logger.start(
            apiKey = "[test_api_key]",
            apiUrl = "https://api-test.bitdrift.dev".toHttpUrl(),
            context = instrumentation.targetContext,
            sessionStrategy = SessionStrategy.Fixed(),
            initialFields = emptyMap(),
            // The benchmark drives its own captures
            configuration = Configuration(sessionReplayConfiguration = null),
        )
        val logger = Capture.logger() as LoggerImpl

        ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
            lateinit var movableView: View
            scenario.onActivity { activity -> movableView = buildScreen(activity) }
            instrumentation.waitForIdleSync()

            val windowManager = WindowManager(errorHandler)

            // The production logger for replay: it decides what happens to each internal message.
            // Creating it also points replay's internal messages at this test's logger, which has
            // to happen before any capture: an earlier test's logger may already be destroyed.
            val target =
                SessionReplayTarget(
                    SessionReplayConfiguration(),
                    errorHandler,
                    instrumentation.targetContext,
                    logger,
                    MainThreadHandler(),
                    windowManager,
                )
            target.runtime = JniRuntime(logger.loggerId)
            assertScreenIsCaptured(windowManager)
            val captureScreen = newCapture(target, windowManager)

            var nudged = false
            benchmarkRule.measureRepeatedOnMainThread {
                if (changeScreenBetweenCaptures) {
                    runWithMeasurementDisabled {
                        nudged = !nudged
                        movableView.translationX = if (nudged) 1f else 0f
                    }
                }
                captureScreen()
            }
        }
    }

    /**
     * Nothing moved since the last capture, which is what most periodic captures find. The tree is
     * walked and filtered, then the frame is dropped as identical before it is encoded.
     */
    @Test
    fun captureUnchangedScreen() {
        benchmarkCapture(changeScreenBetweenCaptures = false)
    }

    /** The unchanged capture again, on a screen built with Compose instead of Android views. */
    @Test
    fun captureUnchangedComposeScreen() {
        benchmarkCapture(changeScreenBetweenCaptures = false, ::buildComposeScreen)
    }

    /** Something moved, so the frame is also encoded and written to the logger. */
    @Test
    fun captureChangedScreen() {
        benchmarkCapture(changeScreenBetweenCaptures = true)
    }
}
