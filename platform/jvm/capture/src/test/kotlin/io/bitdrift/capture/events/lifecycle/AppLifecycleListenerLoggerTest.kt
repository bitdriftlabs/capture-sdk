// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.events.lifecycle

import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationStartInfo
import android.os.Process
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.google.common.util.concurrent.MoreExecutors
import com.nhaarman.mockitokotlin2.anyOrNull
import com.nhaarman.mockitokotlin2.argThat
import com.nhaarman.mockitokotlin2.eq
import com.nhaarman.mockitokotlin2.mock
import com.nhaarman.mockitokotlin2.verify
import com.nhaarman.mockitokotlin2.whenever
import io.bitdrift.capture.IInternalLogger
import io.bitdrift.capture.LogLevel
import io.bitdrift.capture.LogType
import io.bitdrift.capture.Mocks
import io.bitdrift.capture.common.Runtime
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.providers.ArrayFields
import io.bitdrift.capture.providers.toFields
import io.bitdrift.capture.utils.BuildVersionChecker
import org.junit.Before
import org.junit.Test
import org.mockito.ArgumentMatchers.anyInt
import org.mockito.Mockito.mockStatic
import java.util.concurrent.ExecutorService

class AppLifecycleListenerLoggerTest {
    private val logger: IInternalLogger = mock()
    private val processLifecycleOwner: LifecycleOwner = mock()
    private val activityManager: ActivityManager = mock()
    private val runtime: Runtime = mock()
    private val executor: ExecutorService = MoreExecutors.newDirectExecutorService()
    private val handler = Mocks.sameThreadHandler
    private val versionChecker: BuildVersionChecker = mock()

    private lateinit var appLifecycleLogger: AppLifecycleListenerLogger

    @Before
    fun setUp() {
        whenever(runtime.isEnabled(RuntimeFeature.APP_LIFECYCLE_EVENTS)).thenReturn(true)
        whenever(versionChecker.isAtLeast(anyInt())).thenReturn(false)
        appLifecycleLogger =
            AppLifecycleListenerLogger(logger, processLifecycleOwner, activityManager, runtime, executor, handler, versionChecker)
    }

    @Test
    fun testLogsAreFlushedOnStop() {
        // ARRANGE

        // ACT
        appLifecycleLogger.onStateChanged(processLifecycleOwner, Lifecycle.Event.ON_STOP)

        // ASSERT
        verify(logger).flush(eq(false))
    }

    @Test
    fun testUpdatesForegroundOotbFieldWhenLifecycleLoggingIsDisabled() {
        whenever(runtime.isEnabled(RuntimeFeature.APP_LIFECYCLE_EVENTS)).thenReturn(false)

        appLifecycleLogger.onStateChanged(processLifecycleOwner, Lifecycle.Event.ON_START)
        appLifecycleLogger.onStateChanged(processLifecycleOwner, Lifecycle.Event.ON_STOP)

        verify(logger).updateOotbField("foreground", "1")
        verify(logger).updateOotbField("foreground", "0")
    }

    @Test
    fun testAppStartInfoFieldsAreSkippedIfNotCreate() {
        // ARRANGE
        whenever(versionChecker.isAtLeast(35)).thenReturn(true)

        // ACT
        appLifecycleLogger.onStateChanged(processLifecycleOwner, Lifecycle.Event.ON_START)

        // ASSERT
        verify(logger).logInternal(
            eq(LogType.LIFECYCLE),
            eq(LogLevel.INFO),
            eq(ArrayFields.EMPTY),
            eq(ArrayFields.EMPTY),
            eq(null),
            eq(false),
            argThat { i: () -> String -> i.invoke() == "AppStart" },
        )
    }

    @Test
    fun testAppStartInfoFieldsAreSkippedIfError() {
        // ARRANGE
        whenever(versionChecker.isAtLeast(35)).thenReturn(true)
        val error = RuntimeException("test exception")
        whenever(activityManager.getHistoricalProcessStartReasons(anyOrNull())).thenThrow(error)

        // ACT
        appLifecycleLogger.onStateChanged(processLifecycleOwner, Lifecycle.Event.ON_CREATE)

        // ASSERT
        verify(logger).logInternal(
            eq(LogType.LIFECYCLE),
            eq(LogLevel.INFO),
            eq(ArrayFields.EMPTY),
            eq(ArrayFields.EMPTY),
            eq(null),
            eq(false),
            argThat { i: () -> String -> i.invoke() == "AppCreate" },
        )
    }

    @Test
    fun testAppStartInfoFieldsAreLogged() {
        // ARRANGE
        val expectedFields =
            mapOf(
                "startup_type" to "COLD",
                "startup_reason" to "LAUNCHER",
                "startup_launch_mode" to "STANDARD",
                "startup_was_forced_stopped" to "false",
                "startup_intent_action" to "android.intent.action.MAIN",
                "startup_state" to "FIRST_FRAME_DRAWN",
                "startup_time_to_initial_display_ms" to "90",
            ).toFields()

        whenever(versionChecker.isAtLeast(35)).thenReturn(true)

        // A later launch into this process, then the start that created it.
        val warmLaunch = startInfo(launchNs = 9_000 * MS, firstFrameNs = 9_050 * MS, startType = ApplicationStartInfo.START_TYPE_WARM)
        val processStart = startInfo(launchNs = 10 * MS, firstFrameNs = 100 * MS, bindApplicationNs = 20 * MS)
        whenever(activityManager.getHistoricalProcessStartReasons(0)).thenReturn(listOf(warmLaunch, processStart))

        // ACT
        mockStatic(Process::class.java).use { process ->
            mockStatic(Application::class.java).use { application ->
                application.`when`<String>(Application::getProcessName).thenReturn(PROCESS_NAME)
                process.`when`<Long>(Process::getStartRequestedUptimeMillis).thenReturn(5L)
                process.`when`<Long>(Process::getStartUptimeMillis).thenReturn(30L)
                appLifecycleLogger.onStateChanged(processLifecycleOwner, Lifecycle.Event.ON_CREATE)
            }
        }

        // ASSERT
        verify(logger).logInternal(
            eq(LogType.LIFECYCLE),
            eq(LogLevel.INFO),
            eq(expectedFields),
            eq(ArrayFields.EMPTY),
            eq(null),
            eq(false),
            argThat { i: () -> String -> i.invoke() == "AppCreate" },
        )
    }
}
