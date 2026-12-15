// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay

import android.app.Activity
import android.content.Context
import android.content.res.Resources
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.view.View
import androidx.test.core.app.ApplicationProvider
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.common.MainThreadHandler
import io.bitdrift.capture.replay.internal.FilteredCapture
import io.bitdrift.capture.replay.internal.ReplayRect
import io.bitdrift.capture.replay.internal.ScannableView
import io.bitdrift.capture.replay.internal.mappers.ViewMapper
import org.junit.After
import org.junit.Assert
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
// Matches the SDK the other Robolectric suites pin; Bazel runs these on Java 11, which
// Robolectric supports only up to SDK 33.
@Config(sdk = [24])
class ReplayInternalLoggingTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    private class RecordingLogger(
        private val loggingEnabled: Boolean,
    ) : IReplayLogger {
        val messages = CopyOnWriteArrayList<String>()
        val screens = CopyOnWriteArrayList<FilteredCapture>()

        override fun isInternalLoggingEnabled(): Boolean = loggingEnabled

        override fun onScreenCaptured(
            encodedScreen: ByteArray,
            screen: FilteredCapture,
            metrics: ReplayCaptureMetrics,
        ) {
            screens.add(screen)
        }

        override fun logVerboseInternal(message: String) {
            messages.add(message)
        }

        override fun logDebugInternal(message: String) {
            messages.add(message)
        }

        override fun logErrorInternal(
            message: String,
            e: Throwable?,
        ) {
            messages.add(message)
        }
    }

    /** Counts how often something asks the view for its resources. */
    private class CountingView(
        context: Context,
    ) : View(context) {
        var resourceLookups = 0

        override fun getResources(): Resources {
            resourceLookups++
            return super.getResources()
        }
    }

    @After
    fun tearDown() {
        SessionReplayController.L.logger = null
        SessionReplayController.L.refreshEnabled()
    }

    private fun captureScreen(logger: RecordingLogger) {
        val rootView =
            View(context).apply {
                background = ColorDrawable(Color.RED)
                layout(0, 0, 100, 100)
            }
        val windowManager =
            object : IWindowManager {
                override fun getTopMostVisibleRootView(): View? = rootView

                override fun getAllRootViews(): List<View> = listOf(rootView)

                override fun findFirstValidActivity(): Activity? = null
            }
        val errorHandler =
            object : ErrorHandler {
                override fun handleError(
                    detail: String,
                    e: Throwable?,
                ) = Unit
            }
        val executor = Executors.newSingleThreadExecutor()
        SessionReplayController(
            errorHandler,
            logger,
            SessionReplayConfiguration(),
            context,
            MainThreadHandler(),
            executor,
            windowManager,
        ).captureScreen(skipReplayComposeViews = true)
        executor.shutdown()
        Assert.assertTrue(executor.awaitTermination(5, TimeUnit.SECONDS))
    }

    private fun mapCountingView(logger: RecordingLogger): Int {
        SessionReplayController.L.logger = logger
        SessionReplayController.L.refreshEnabled()
        val view =
            CountingView(context).apply {
                id = android.R.id.content
                layout(0, 0, 100, 100)
            }
        val lookupsBefore = view.resourceLookups
        ViewMapper(SessionReplayConfiguration())
            .mapView(ScannableView.AndroidView(view, skipReplayComposeViews = true), mutableListOf())
        return view.resourceLookups - lookupsBefore
    }

    @Test
    fun aCaptureLogsItsMessagesWhenInternalLoggingIsEnabled() {
        val logger = RecordingLogger(loggingEnabled = true)

        captureScreen(logger)

        Assert.assertEquals(1, logger.screens.size)
        Assert.assertTrue(logger.messages.contains("Root view found and added to list: View"))
        Assert.assertTrue(logger.messages.contains("Successfully mapped Android view=View to=View: 0, 0, 100, 100"))
        Assert.assertTrue(logger.messages.any { it.startsWith("Screen Captured: ") })
    }

    @Test
    fun aCaptureLogsNothingWhenInternalLoggingIsDisabled() {
        val logger = RecordingLogger(loggingEnabled = false)

        captureScreen(logger)

        Assert.assertEquals(listOf(ReplayRect(ReplayType.View, 0, 0, 100, 100)), logger.screens.single().drop(1))
        Assert.assertTrue(logger.messages.isEmpty())
    }

    @Test
    fun messagesAreNotBuiltWhenInternalLoggingIsDisabled() {
        SessionReplayController.L.logger = RecordingLogger(loggingEnabled = false)
        SessionReplayController.L.refreshEnabled()
        var built = 0

        SessionReplayController.L.v { "verbose ${built++}" }
        SessionReplayController.L.d { "debug ${built++}" }

        Assert.assertEquals(0, built)
    }

    @Test
    fun errorsAreAlwaysLogged() {
        val logger = RecordingLogger(loggingEnabled = false)
        SessionReplayController.L.logger = logger
        SessionReplayController.L.refreshEnabled()

        SessionReplayController.L.e(null, "something failed")

        Assert.assertEquals(listOf("something failed"), logger.messages)
    }

    @Test
    fun resourceNamesAreOnlyLookedUpWhenInternalLoggingIsEnabled() {
        Assert.assertEquals(0, mapCountingView(RecordingLogger(loggingEnabled = false)))
        Assert.assertTrue(mapCountingView(RecordingLogger(loggingEnabled = true)) > 0)
    }
}
