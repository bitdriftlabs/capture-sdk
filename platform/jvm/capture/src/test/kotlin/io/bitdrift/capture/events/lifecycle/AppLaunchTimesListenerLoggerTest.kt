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
import android.os.Handler
import androidx.activity.ComponentActivity
import androidx.activity.FullyDrawnReporter
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.google.common.util.concurrent.MoreExecutors
import com.nhaarman.mockitokotlin2.any
import com.nhaarman.mockitokotlin2.anyOrNull
import com.nhaarman.mockitokotlin2.argThat
import com.nhaarman.mockitokotlin2.argumentCaptor
import com.nhaarman.mockitokotlin2.atLeastOnce
import com.nhaarman.mockitokotlin2.clearInvocations
import com.nhaarman.mockitokotlin2.doAnswer
import com.nhaarman.mockitokotlin2.eq
import com.nhaarman.mockitokotlin2.mock
import com.nhaarman.mockitokotlin2.never
import com.nhaarman.mockitokotlin2.times
import com.nhaarman.mockitokotlin2.verify
import com.nhaarman.mockitokotlin2.whenever
import io.bitdrift.capture.IInternalLogger
import io.bitdrift.capture.LogLevel
import io.bitdrift.capture.LogType
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.common.MainThreadHandler
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.fakes.FakeRuntime
import io.bitdrift.capture.providers.ArrayFields
import org.assertj.core.api.Assertions.assertThat
import org.junit.Before
import org.junit.Test
import org.mockito.Mockito.mockingDetails
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.function.Consumer

class AppLaunchTimesListenerLoggerTest {
    private val application: Application = mock()
    private val logger: IInternalLogger = mock()
    private val activityManager: ActivityManager = mock()
    private val runtime = FakeRuntime()
    private val retryDelaysMs = mutableListOf<Long>()
    private val mainHandler: Handler =
        mock {
            on { postDelayed(any(), any()) } doAnswer {
                retryDelaysMs += it.getArgument<Long>(1)
                it.getArgument<Runnable>(0).run()
                true
            }
        }
    private val mainThreadHandler: MainThreadHandler =
        mock {
            on { run(any()) } doAnswer { it.getArgument<() -> Unit>(0).invoke() }
            on { mainHandler } doAnswer { mainHandler }
        }
    private val processLifecycleOwner: LifecycleOwner = mock { on { lifecycle } doAnswer { mock<Lifecycle>() } }
    private val fullyDrawnReporter = FullyDrawnReporter(MoreExecutors.directExecutor()) {}
    private val activity: ComponentActivity = mock { on { fullyDrawnReporter } doAnswer { fullyDrawnReporter } }
    private val drawnLaunch = startInfo(launchNs = 10 * MS, firstFrameNs = 100 * MS)
    private val fullyDrawnLaunch = startInfo(launchNs = 10 * MS, firstFrameNs = 100 * MS, fullyDrawnNs = 1_510 * MS)

    private val launchTimesLogger = launchTimesLogger(windowManager = mock())

    @Before
    fun setUp() {
        launchTimesLogger.start()
        launchTimesLogger.onActivityPreStarted(activity)
        launchTimesLogger.onActivityResumed(activity)
    }

    @Test
    fun testTimeToInitialDisplayIsLoggedForEachUserLaunch() {
        completeLaunch(startInfo(launchNs = 10 * MS, firstFrameNs = 928_500_000L))
        completeLaunch(startInfo(launchNs = 5_000 * MS, firstFrameNs = 5_100 * MS, startType = ApplicationStartInfo.START_TYPE_HOT))

        val fields = loggedFields("AppLaunchTTID")
        assertThat(fields.map { it["_duration_ms"] }).containsExactly("918.5", "100.0")
        assertThat(fields.map { it["startup_type"] }).containsExactly("COLD", "HOT")
        assertThat(fields[0]["startup_reason"]).isEqualTo("LAUNCHER")
        assertThat(fields[0]["startup_intent_action"]).isEqualTo("android.intent.action.MAIN")
    }

    @Test
    fun testListensAgainOnlyWhenTheFirstActivityStarts() {
        // Once on start() and once when the first activity started.
        val listens = 2
        completionListener().accept(drawnLaunch)
        launchTimesLogger.onActivityPreStarted(mock())
        verify(activityManager, times(listens)).addApplicationStartInfoCompletionListener(any(), any())

        launchTimesLogger.onActivityStopped(activity)
        launchTimesLogger.onActivityStopped(activity)
        launchTimesLogger.onActivityPreStarted(activity)

        verify(activityManager, times(listens + 1)).addApplicationStartInfoCompletionListener(any(), any())
    }

    @Test
    fun testLaunchDeliveredAgainIsLoggedOnce() {
        completeLaunch(fullyDrawnLaunch)
        completeLaunch(fullyDrawnLaunch)

        assertThat(loggedFields("AppLaunchTTID")).hasSize(1)
        assertThat(loggedFields("AppLaunchTTFD")).hasSize(1)
    }

    @Test
    fun testLaunchOfAnotherProcessIsIgnored() {
        completeLaunch(startInfo(launchNs = 10 * MS, firstFrameNs = 100 * MS, processName = "$PROCESS_NAME:remote"))
        verifyNotLogged("AppLaunchTTID")

        completeLaunch(drawnLaunch)

        assertThat(loggedFields("AppLaunchTTID")).hasSize(1)
    }

    @Test
    fun testTimeToFullDisplayIsReadWhenStartedAfterTheScreenResumed() {
        val lateLogger = launchTimesLogger(windowManager = mock { on { findFirstValidActivity() } doAnswer { activity } })
        lateLogger.start()
        lateLogger.onStateChanged(processLifecycleOwner, Lifecycle.Event.ON_RESUME)
        val listener = argumentCaptor<Consumer<ApplicationStartInfo>>()
        verify(activityManager, atLeastOnce()).addApplicationStartInfoCompletionListener(any<Executor>(), listener.capture())
        listener.lastValue.accept(drawnLaunch)
        whenever(activityManager.getHistoricalProcessStartReasons(0)).thenReturn(listOf(fullyDrawnLaunch))

        fullyDrawnReporter.fullyDrawnReported()

        assertThat(loggedFields("AppLaunchTTFD")).hasSize(1)
    }

    @Test
    fun testScreenThatResumedIsKeptOverTheWindowLookup() {
        val otherScreen: ComponentActivity =
            mock {
                on { fullyDrawnReporter } doAnswer
                    { FullyDrawnReporter(MoreExecutors.directExecutor()) {} }
            }
        val logger = launchTimesLogger(windowManager = mock { on { findFirstValidActivity() } doAnswer { otherScreen } })
        logger.start()
        logger.onActivityResumed(activity)
        logger.onStateChanged(processLifecycleOwner, Lifecycle.Event.ON_RESUME)
        completionListener().accept(drawnLaunch)
        whenever(activityManager.getHistoricalProcessStartReasons(0)).thenReturn(listOf(fullyDrawnLaunch))

        fullyDrawnReporter.fullyDrawnReported()

        assertThat(loggedFields("AppLaunchTTFD")).hasSize(1)
    }

    @Test
    fun testLaunchThatStartedTheProcessIsLoggedWhenStartedAfterItDrew() {
        launchTimesLogger(windowManager = mock(), processStartInfo = { drawnLaunch }).start()
        // Android 17 also hands the completed launch to the new listener.
        completionListener().accept(drawnLaunch)

        assertThat(loggedFields("AppLaunchTTID").single()["_duration_ms"]).isEqualTo("90.0")
    }

    @Test
    fun testLaunchThatStartedTheProcessIsLeftToTheListenerWhileStillDrawing() {
        val drawing = startInfo(launchNs = 10 * MS)
        whenever(drawing.startupState).thenReturn(ApplicationStartInfo.STARTUP_STATE_STARTED)
        launchTimesLogger(windowManager = mock(), processStartInfo = { drawing }).start()
        verifyNotLogged("AppLaunchTTID")

        completionListener().accept(drawnLaunch)

        assertThat(loggedFields("AppLaunchTTID")).hasSize(1)
    }

    @Test
    fun testListensBeforeReadingTheLaunchThatStartedTheProcess() {
        clearInvocations(activityManager)
        var listeningWhenRead = false

        launchTimesLogger(windowManager = mock(), processStartInfo = {
            listeningWhenRead = mockingDetails(activityManager).invocations.isNotEmpty()
            null
        }).start()

        assertThat(listeningWhenRead).isTrue()
    }

    @Test
    fun testListensWithoutWaitingForTheExecutor() {
        clearInvocations(activityManager)
        val busyLogger = launchTimesLogger(windowManager = mock(), executor = mock())

        busyLogger.start()
        busyLogger.onActivityPreStarted(activity)

        verify(activityManager, times(2)).addApplicationStartInfoCompletionListener(any(), any())
    }

    @Test
    fun testLaunchTimesAreNotLoggedForNonUserLaunch() {
        completeLaunch(
            startInfo(ApplicationStartInfo.START_REASON_SERVICE, launchNs = 10 * MS, firstFrameNs = 100 * MS, fullyDrawnNs = 200 * MS),
        )
        fullyDrawnReporter.fullyDrawnReported()

        verifyNotLogged("AppLaunchTTID")
        verifyNotLogged("AppLaunchTTFD")
        verify(activityManager, never()).getHistoricalProcessStartReasons(any())
    }

    @Test
    fun testTimeToFullDisplayIsLoggedWhenAlreadyRecorded() {
        completeLaunch(startInfo(launchNs = 10 * MS, firstFrameNs = 100 * MS, fullyDrawnNs = 1_010 * MS))

        assertThat(loggedFields("AppLaunchTTFD").single()["_duration_ms"]).isEqualTo("1000.0")
    }

    @Test
    fun testTimeToFullDisplayIsReadOnceReported() {
        completeLaunch(drawnLaunch)
        verifyNotLogged("AppLaunchTTFD")
        whenever(activityManager.getHistoricalProcessStartReasons(0)).thenReturn(listOf(fullyDrawnLaunch))

        fullyDrawnReporter.fullyDrawnReported()

        assertThat(loggedFields("AppLaunchTTFD").single()["_duration_ms"]).isEqualTo("1500.0")
        assertThat(retryDelaysMs).isEmpty()
    }

    @Test
    fun testTimeToFullDisplayIsReadAgainUntilAndroidRecordsIt() {
        completeLaunch(drawnLaunch)
        whenever(activityManager.getHistoricalProcessStartReasons(0)).thenReturn(listOf(drawnLaunch), listOf(fullyDrawnLaunch))

        fullyDrawnReporter.fullyDrawnReported()

        assertThat(loggedFields("AppLaunchTTFD").single()["_duration_ms"]).isEqualTo("1500.0")
        assertThat(retryDelaysMs).hasSize(1)
    }

    @Test
    fun testTimeToFullDisplayIsSkippedWhenAndroidNeverRecordsIt() {
        completeLaunch(drawnLaunch)
        whenever(activityManager.getHistoricalProcessStartReasons(0)).thenReturn(listOf(drawnLaunch))

        fullyDrawnReporter.fullyDrawnReported()

        verifyNotLogged("AppLaunchTTFD")
        verify(activityManager, times(retryDelaysMs.size + 1)).getHistoricalProcessStartReasons(0)
    }

    @Test
    fun testLaunchTimesAreNotLoggedWhenDisabled() {
        runtime.setEnabled(RuntimeFeature.APP_LAUNCH_TIMES, false)

        completeLaunch(startInfo(launchNs = 10 * MS, firstFrameNs = 100 * MS, fullyDrawnNs = 200 * MS))

        verifyNotLogged("AppLaunchTTID")
        verifyNotLogged("AppLaunchTTFD")
    }

    @Test
    fun testLaunchesAfterStopAreIgnored() {
        val listener = completionListener()

        launchTimesLogger.stop()
        listener.accept(startInfo(launchNs = 10 * MS, firstFrameNs = 100 * MS))

        verify(application).unregisterActivityLifecycleCallbacks(launchTimesLogger)
        verify(activityManager).removeApplicationStartInfoCompletionListener(listener)
        verifyNotLogged("AppLaunchTTID")
    }

    private fun launchTimesLogger(
        windowManager: IWindowManager,
        executor: ExecutorService = MoreExecutors.newDirectExecutorService(),
        processStartInfo: () -> ApplicationStartInfo? = { null },
    ) = AppLaunchTimesListenerLogger(
        application,
        logger,
        processLifecycleOwner,
        activityManager,
        runtime,
        executor,
        windowManager,
        mainThreadHandler,
        PROCESS_NAME,
        processStartInfo,
    )

    /**
     * Delivers [launch] to the listener, then starts the next launch so the logger listens again.
     */
    private fun completeLaunch(launch: ApplicationStartInfo) {
        completionListener().accept(launch)
        launchTimesLogger.onActivityStopped(activity)
        launchTimesLogger.onActivityPreStarted(activity)
    }

    private fun completionListener(): Consumer<ApplicationStartInfo> {
        val captor = argumentCaptor<Consumer<ApplicationStartInfo>>()
        verify(activityManager, atLeastOnce()).addApplicationStartInfoCompletionListener(any<Executor>(), captor.capture())
        return captor.lastValue
    }

    private fun loggedFields(message: String): List<ArrayFields> {
        val captor = argumentCaptor<ArrayFields>()
        verify(logger, atLeastOnce()).logInternal(
            eq(LogType.LIFECYCLE),
            eq(LogLevel.INFO),
            captor.capture(),
            eq(ArrayFields.EMPTY),
            eq(null),
            eq(false),
            argThat { i: () -> String -> i.invoke() == message },
        )
        return captor.allValues
    }

    private fun verifyNotLogged(message: String) {
        verify(logger, never()).logInternal(
            any(),
            any(),
            any(),
            any(),
            anyOrNull(),
            any(),
            argThat { i: () -> String -> i.invoke() == message },
        )
    }
}
