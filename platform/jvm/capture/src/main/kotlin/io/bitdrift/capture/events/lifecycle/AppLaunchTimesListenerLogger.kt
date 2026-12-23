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
import androidx.annotation.RequiresApi
import io.bitdrift.capture.IInternalLogger
import io.bitdrift.capture.LogLevel
import io.bitdrift.capture.LogType
import io.bitdrift.capture.common.MainThreadHandler
import io.bitdrift.capture.common.Runtime
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.events.IEventListenerLogger
import io.bitdrift.capture.providers.toFields
import java.util.concurrent.ExecutorService
import java.util.function.Consumer

/**
 * Logs how long each user launch of the app takes to show its first frame (AppLaunchTTID), as Android
 * measures it.
 * see: https://developer.android.com/topic/performance/issues/launch-time
 *
 * This will be a no-op when the `client_feature.android.app_launch_times_reporting` kill switch is
 * disabled.
 */
@RequiresApi(Build.VERSION_CODES.VANILLA_ICE_CREAM)
internal class AppLaunchTimesListenerLogger(
    private val application: Application,
    private val logger: IInternalLogger,
    private val activityManager: ActivityManager,
    private val runtime: Runtime,
    private val executor: ExecutorService,
    private val mainThreadHandler: MainThreadHandler = MainThreadHandler(),
    private val processName: String = Application.getProcessName(),
    private val processStartInfo: () -> ApplicationStartInfo? = { activityManager.currentProcessStartInfo(processName) },
) : IEventListenerLogger,
    Application.ActivityLifecycleCallbacks {
    private val launchCompletionListener = Consumer(::onLaunchCompleted)

    @Volatile
    private var isStarted = false

    // Main-thread confined.
    private var startedActivities = 0

    // Executor confined: Android calls the completion listener there.
    private var lastLaunchTimestampNs: Long? = null

    override fun start() {
        isStarted = true
        mainThreadHandler.run { application.registerActivityLifecycleCallbacks(this) }
        listenForLaunchCompletion()
        // The launch that created this process may have drawn before the listener was added, which Android
        // doesn't report to it. Added first, so a launch still drawing reaches it instead.
        executor.execute { processStartInfo()?.let(::onLaunchCompleted) }
    }

    override fun stop() {
        isStarted = false
        mainThreadHandler.run {
            application.unregisterActivityLifecycleCallbacks(this)
            startedActivities = 0
        }
        activityManager.removeApplicationStartInfoCompletionListener(launchCompletionListener)
    }

    // Android records a launch when an activity starts in a process with no started activity, and calls
    // a listener only once, so listen again then, before the launch's first frame, and directly: queued
    // behind other work on the executor it could miss the launch. Never from the listener itself: Android 17
    // calls a listener added after a launch completed right away with that launch, which would repeat forever.
    override fun onActivityPreStarted(activity: Activity) {
        if (startedActivities++ == 0) {
            listenForLaunchCompletion()
        }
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

    // Reports a launch once, when it has drawn its first frame. Android calls every process of the app with
    // any of its launches. Android 17 also hands a completed launch to each listener added after it, so when
    // the SDK starts after its launch drew, that launch arrives at start() and on later activity starts too.
    private fun onLaunchCompleted(launch: ApplicationStartInfo) {
        val durationMs = launch.timeToInitialDisplayMs()
        if (!isStarted || launch.processName != processName || durationMs == null) {
            return
        }
        val launchTimestampNs = launch.launchTimestampNs
        if (launchTimestampNs == lastLaunchTimestampNs) {
            return
        }
        lastLaunchTimestampNs = launchTimestampNs

        if (!runtime.isEnabled(RuntimeFeature.APP_LAUNCH_TIMES)) {
            return
        }
        // Logged in the same shape as AppLaunchTTI.
        val fields = launch.startupFields() + ("_duration_ms" to durationMs.toString())
        logger.logInternal(LogType.LIFECYCLE, LogLevel.INFO, fields.toFields()) { "AppLaunchTTID" }
    }

    override fun onActivityCreated(
        activity: Activity,
        savedInstanceState: Bundle?,
    ) = Unit

    override fun onActivityStarted(activity: Activity) = Unit

    override fun onActivityResumed(activity: Activity) = Unit

    override fun onActivityPaused(activity: Activity) = Unit

    override fun onActivitySaveInstanceState(
        activity: Activity,
        outState: Bundle,
    ) = Unit

    override fun onActivityDestroyed(activity: Activity) = Unit
}
