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
import android.os.Build
import android.os.Bundle
import androidx.activity.FullyDrawnReporterOwner
import androidx.annotation.RequiresApi
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import io.bitdrift.capture.IInternalLogger
import io.bitdrift.capture.LogLevel
import io.bitdrift.capture.LogType
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.common.MainThreadHandler
import io.bitdrift.capture.common.Runtime
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.events.IEventListenerLogger
import io.bitdrift.capture.providers.toFields
import java.lang.ref.WeakReference
import java.util.concurrent.ExecutorService
import java.util.function.Consumer

/**
 * Logs how long each user launch of the app takes to show its first frame (AppLaunchTTID) and to be
 * reported fully drawn (AppLaunchTTFD), as Android measures them.
 * see: https://developer.android.com/topic/performance/issues/launch-time
 *
 * This will be a no-op when the `client_feature.android.app_launch_times_reporting` kill switch is
 * disabled.
 */
@RequiresApi(Build.VERSION_CODES.VANILLA_ICE_CREAM)
internal class AppLaunchTimesListenerLogger(
    private val application: Application,
    private val logger: IInternalLogger,
    private val processLifecycleOwner: LifecycleOwner,
    private val activityManager: ActivityManager,
    private val runtime: Runtime,
    private val executor: ExecutorService,
    private val windowManager: IWindowManager,
    private val mainThreadHandler: MainThreadHandler = MainThreadHandler(),
    private val processName: String = Application.getProcessName(),
    private val processStartInfo: () -> ApplicationStartInfo? = { activityManager.currentProcessStartInfo(processName) },
) : IEventListenerLogger,
    Application.ActivityLifecycleCallbacks,
    LifecycleEventObserver {
    private val launchCompletionListener = Consumer(::onLaunchCompleted)

    @Volatile
    private var isStarted = false

    // Main-thread confined.
    private var startedActivities = 0
    private var resumedActivity = WeakReference<Activity>(null)

    // Executor confined: Android calls the completion listener there.
    private var lastLaunchTimestampNs: Long? = null

    override fun start() {
        isStarted = true
        mainThreadHandler.run {
            processLifecycleOwner.lifecycle.addObserver(this)
            application.registerActivityLifecycleCallbacks(this)
        }
        listenForLaunchCompletion()
        executor.execute {
            // Starting after the launch that created this process drew its first frame: Android 15 and 16
            // don't call a listener added after the launch completed. One still drawing reaches the listener,
            // added above so it can't complete unseen in between.
            processStartInfo()
                ?.takeIf { it.startupState == ApplicationStartInfo.STARTUP_STATE_FIRST_FRAME_DRAWN }
                ?.let(::onLaunchCompleted)
        }
    }

    override fun stop() {
        isStarted = false
        mainThreadHandler.run {
            processLifecycleOwner.lifecycle.removeObserver(this)
            application.unregisterActivityLifecycleCallbacks(this)
            startedActivities = 0
        }
        activityManager.removeApplicationStartInfoCompletionListener(launchCompletionListener)
    }

    // Android records a launch when an activity starts in a process with no started activity, and calls
    // a listener only once, so listen again then, before the launch's first frame, and directly: queued
    // behind other work on the executor it could miss the launch. Never from the listener itself: some
    // Android versions call a listener added after a launch completed right away with that launch, which
    // would repeat forever.
    override fun onActivityPreStarted(activity: Activity) {
        if (startedActivities++ == 0) {
            listenForLaunchCompletion()
        }
    }

    // Finds the screen that resumed before start(): the process lifecycle replays ON_RESUME to a late observer.
    override fun onStateChanged(
        source: LifecycleOwner,
        event: Lifecycle.Event,
    ) {
        if (event == Lifecycle.Event.ON_RESUME) {
            if (resumedActivity.get() == null) {
                resumedActivity = WeakReference(windowManager.findFirstValidActivity())
            }
            processLifecycleOwner.lifecycle.removeObserver(this)
        }
    }

    override fun onActivityResumed(activity: Activity) {
        resumedActivity = WeakReference(activity)
    }

    override fun onActivityStopped(activity: Activity) {
        // Activities started before start() were never counted.
        startedActivities = (startedActivities - 1).coerceAtLeast(0)
    }

    private fun listenForLaunchCompletion() {
        if (isStarted) {
            activityManager.addApplicationStartInfoCompletionListener(executor, launchCompletionListener)
        }
    }

    private fun onLaunchCompleted(launch: ApplicationStartInfo) {
        val launchTimestampNs = launch.launchTimestampNs
        // Android calls every process of the app with any of its launches, and hands back the last
        // launch again when the listener is added after it completed.
        if (!isStarted ||
            launch.processName != processName ||
            launchTimestampNs == null ||
            launchTimestampNs == lastLaunchTimestampNs
        ) {
            return
        }
        lastLaunchTimestampNs = launchTimestampNs

        if (!isEnabled() || !logLaunchTime(launch, LaunchTime.INITIAL_DISPLAY)) {
            return
        }
        // The app may report fully drawn before or after the first frame; Android only records it after.
        if (!logLaunchTime(launch, LaunchTime.FULL_DISPLAY)) {
            mainThreadHandler.run { awaitFullyDrawn(launchTimestampNs) }
        }
    }

    // Android records the fully drawn time without telling the app, so read it once the launched screen
    // reports it through androidx (ComponentActivity.reportFullyDrawn(), including Compose's ReportDrawn),
    // right away if it already did. Apps calling reportFullyDrawn() on a plain Activity aren't observed.
    private fun awaitFullyDrawn(launchTimestampNs: Long) {
        (resumedActivity.get() as? FullyDrawnReporterOwner)?.fullyDrawnReporter?.addOnReportDrawnListener {
            executor.execute { readFullyDrawn(launchTimestampNs, FULLY_DRAWN_RETRY_DELAYS_MS) }
        }
    }

    // The report is a one-way call that system_server passes to another thread before adding it to the
    // launch's record, so the time may not be there yet.
    private fun readFullyDrawn(
        launchTimestampNs: Long,
        retryDelaysMs: List<Long>,
    ) {
        if (!isStarted || !isEnabled()) {
            return
        }
        // Android tells launches apart by their launch timestamp.
        val launch =
            activityManager.getHistoricalProcessStartReasons(0).firstOrNull { it.launchTimestampNs == launchTimestampNs } ?: return
        if (logLaunchTime(launch, LaunchTime.FULL_DISPLAY)) {
            return
        }
        val delayMs = retryDelaysMs.firstOrNull() ?: return
        mainThreadHandler.mainHandler.postDelayed({
            executor.execute { readFullyDrawn(launchTimestampNs, retryDelaysMs.drop(1)) }
        }, delayMs)
    }

    private fun isEnabled(): Boolean = runtime.isEnabled(RuntimeFeature.APP_LAUNCH_TIMES)

    /**
     * Logs [launchTime] in the same shape as AppLaunchTTI. Returns whether it was logged.
     */
    private fun logLaunchTime(
        launch: ApplicationStartInfo,
        launchTime: LaunchTime,
    ): Boolean {
        val durationMs = launch.launchDurationMs(launchTime.endTimestampKey) ?: return false
        val fields = launch.startupFields() + ("_duration_ms" to durationMs.toString())
        logger.logInternal(LogType.LIFECYCLE, LogLevel.INFO, fields.toFields()) { launchTime.message }
        return true
    }

    override fun onActivityCreated(
        activity: Activity,
        savedInstanceState: Bundle?,
    ) = Unit

    override fun onActivityStarted(activity: Activity) = Unit

    override fun onActivityPaused(activity: Activity) = Unit

    override fun onActivitySaveInstanceState(
        activity: Activity,
        outState: Bundle,
    ) = Unit

    override fun onActivityDestroyed(activity: Activity) = Unit

    private enum class LaunchTime(
        val message: String,
        val endTimestampKey: Int,
    ) {
        INITIAL_DISPLAY("AppLaunchTTID", ApplicationStartInfo.START_TIMESTAMP_FIRST_FRAME),
        FULL_DISPLAY("AppLaunchTTFD", ApplicationStartInfo.START_TIMESTAMP_FULLY_DRAWN),
    }

    private companion object {
        // Waits between reads while Android has not recorded the fully drawn time yet.
        val FULLY_DRAWN_RETRY_DELAYS_MS = listOf(100L, 1_000L)
    }
}
