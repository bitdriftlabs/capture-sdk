// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.events.lifecycle

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationStartInfo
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
    private val mainThreadHandler: MainThreadHandler =
        mock { on { run(any()) } doAnswer { it.getArgument<() -> Unit>(0).invoke() } }
    private val activity: Activity = mock()
    private val drawnLaunch = startInfo(launchNs = 10 * MS, firstFrameNs = 100 * MS)

    private val launchTimesLogger = launchTimesLogger()

    @Before
    fun setUp() {
        launchTimesLogger.start()
        launchTimesLogger.onActivityPreStarted(activity)
    }

    @Test
    fun testTimeToInitialDisplayIsLoggedForEachUserLaunch() {
        completeLaunch(startInfo(launchNs = 10 * MS, firstFrameNs = 928_500_000L))
        completeLaunch(startInfo(launchNs = 5_000 * MS, firstFrameNs = 5_100 * MS, startType = ApplicationStartInfo.START_TYPE_HOT))

        val fields = loggedFields()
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
        completeLaunch(drawnLaunch)
        completeLaunch(drawnLaunch)

        assertThat(loggedFields()).hasSize(1)
    }

    @Test
    fun testLaunchOfAnotherProcessIsIgnored() {
        completeLaunch(startInfo(launchNs = 10 * MS, firstFrameNs = 100 * MS, processName = "$PROCESS_NAME:remote"))
        verifyNotLogged()

        completeLaunch(drawnLaunch)

        assertThat(loggedFields()).hasSize(1)
    }

    @Test
    fun testLaunchThatStartedTheProcessIsLoggedWhenStartedAfterItDrew() {
        launchTimesLogger(processStartInfo = { drawnLaunch }).start()
        // Android 17 also hands the completed launch to the new listener.
        completionListener().accept(drawnLaunch)

        assertThat(loggedFields().single()["_duration_ms"]).isEqualTo("90.0")
    }

    @Test
    fun testLaunchThatStartedTheProcessIsLeftToTheListenerWhileStillDrawing() {
        val drawing = startInfo(launchNs = 10 * MS)
        whenever(drawing.startupState).thenReturn(ApplicationStartInfo.STARTUP_STATE_STARTED)
        launchTimesLogger(processStartInfo = { drawing }).start()
        verifyNotLogged()

        completionListener().accept(drawnLaunch)

        assertThat(loggedFields()).hasSize(1)
    }

    @Test
    fun testListensBeforeReadingTheLaunchThatStartedTheProcess() {
        clearInvocations(activityManager)
        var listeningWhenRead = false

        launchTimesLogger(processStartInfo = {
            listeningWhenRead = mockingDetails(activityManager).invocations.isNotEmpty()
            null
        }).start()

        assertThat(listeningWhenRead).isTrue()
    }

    @Test
    fun testListensWithoutWaitingForTheExecutor() {
        clearInvocations(activityManager)
        val busyLogger = launchTimesLogger(executor = mock())

        busyLogger.start()
        busyLogger.onActivityPreStarted(activity)

        verify(activityManager, times(2)).addApplicationStartInfoCompletionListener(any(), any())
    }

    @Test
    fun testLaunchTimesAreNotLoggedForNonUserLaunch() {
        completeLaunch(startInfo(ApplicationStartInfo.START_REASON_SERVICE, launchNs = 10 * MS, firstFrameNs = 100 * MS))

        verifyNotLogged()
    }

    @Test
    fun testLaunchTimesAreNotLoggedWhenDisabled() {
        runtime.setEnabled(RuntimeFeature.APP_LAUNCH_TIMES, false)

        completeLaunch(drawnLaunch)

        verifyNotLogged()
    }

    @Test
    fun testLaunchesAfterStopAreIgnored() {
        val listener = completionListener()

        launchTimesLogger.stop()
        listener.accept(drawnLaunch)

        verify(application).unregisterActivityLifecycleCallbacks(launchTimesLogger)
        verify(activityManager).removeApplicationStartInfoCompletionListener(listener)
        verifyNotLogged()
    }

    private fun launchTimesLogger(
        executor: ExecutorService = MoreExecutors.newDirectExecutorService(),
        processStartInfo: () -> ApplicationStartInfo? = { null },
    ) = AppLaunchTimesListenerLogger(
        application,
        logger,
        activityManager,
        runtime,
        executor,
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

    private fun loggedFields(): List<ArrayFields> {
        val captor = argumentCaptor<ArrayFields>()
        verify(logger, atLeastOnce()).logInternal(
            eq(LogType.LIFECYCLE),
            eq(LogLevel.INFO),
            captor.capture(),
            eq(ArrayFields.EMPTY),
            eq(null),
            eq(false),
            argThat { i: () -> String -> i.invoke() == "AppLaunchTTID" },
        )
        return captor.allValues
    }

    private fun verifyNotLogged() {
        verify(logger, never()).logInternal(any(), any(), any(), any(), anyOrNull(), any(), any())
    }
}
