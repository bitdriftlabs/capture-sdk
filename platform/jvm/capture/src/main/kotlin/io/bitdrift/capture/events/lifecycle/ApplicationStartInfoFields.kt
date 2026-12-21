// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@file:RequiresApi(Build.VERSION_CODES.VANILLA_ICE_CREAM)

package io.bitdrift.capture.events.lifecycle

import android.app.ActivityManager
import android.app.ApplicationStartInfo
import android.os.Build
import android.os.Process
import androidx.annotation.RequiresApi

private const val NANOS_PER_MILLI = 1_000_000L

// Activity launches record LAUNCH and FIRST_FRAME on the same uptime clock (ActivityMetricsLogger).
// Other starts record LAUNCH on other clocks (services use elapsed realtime), and Android can attach a
// first frame to them because it adds frames to the app's newest record.
private val USER_LAUNCH_REASONS =
    setOf(
        ApplicationStartInfo.START_REASON_LAUNCHER,
        ApplicationStartInfo.START_REASON_LAUNCHER_RECENTS,
        ApplicationStartInfo.START_REASON_START_ACTIVITY,
    )

/**
 * The [ApplicationStartInfo.START_TIMESTAMP_LAUNCH] of this record.
 */
internal val ApplicationStartInfo.launchTimestampNs: Long?
    get() = startupTimestamps[ApplicationStartInfo.START_TIMESTAMP_LAUNCH]

/**
 * The record of the start that created this process. Android keeps one record per start (newest
 * first) and adds BIND_APPLICATION to the newest one when it binds a new process, after the process is
 * requested. Earlier processes were bound before that and later launches into this process are never
 * bound, so exactly one record matches.
 */
internal fun ActivityManager.currentProcessStartInfo(
    processStartRequestedUptimeMs: Long = Process.getStartRequestedUptimeMillis(),
): ApplicationStartInfo? =
    getHistoricalProcessStartReasons(0).firstOrNull { info ->
        info.startupTimestamps[ApplicationStartInfo.START_TIMESTAMP_BIND_APPLICATION]?.let {
            it >= processStartRequestedUptimeMs * NANOS_PER_MILLI
        } == true
    }

/**
 * Milliseconds from the launch intent to [endTimestampKey], measured as logcat's "Displayed" and
 * "Fully drawn" lines are, or null unless this is a user launch whose first frame was drawn.
 * see: https://developer.android.com/topic/performance/issues/launch-time#time-initial
 */
internal fun ApplicationStartInfo.launchDurationMs(endTimestampKey: Int): Double? {
    if (startupState != ApplicationStartInfo.STARTUP_STATE_FIRST_FRAME_DRAWN || reason !in USER_LAUNCH_REASONS) {
        return null
    }
    val launchNs = launchTimestampNs ?: return null
    val endNs = startupTimestamps[endTimestampKey] ?: return null
    return (endNs - launchNs).takeIf { it > 0 }?.let { it.toDouble() / NANOS_PER_MILLI }
}

/**
 * The fields that describe how the app was started.
 */
internal fun ApplicationStartInfo.startupFields(): Map<String, String> =
    buildMap {
        put("startup_type", startType.toStartTypeText())
        put("startup_reason", reason.toStartReasonText())
        put("startup_launch_mode", launchMode.toLaunchModeText())
        put("startup_was_forced_stopped", wasForceStopped().toString())
        intent?.action?.let { put("startup_intent_action", it) }
    }

/**
 * The [startupFields] of the start that created this process, as sent on AppCreate.
 */
internal fun ApplicationStartInfo.processStartFields(): Map<String, String> =
    startupFields() +
        buildMap {
            put("startup_state", startupState.toStartupStateText())
            launchDurationMs(ApplicationStartInfo.START_TIMESTAMP_FIRST_FRAME)?.let {
                put("startup_time_to_initial_display_ms", it.toLong().toString())
            }
        }

private fun Int.toStartTypeText(): String =
    when (this) {
        ApplicationStartInfo.START_TYPE_UNSET -> "UNSET"
        ApplicationStartInfo.START_TYPE_COLD -> "COLD"
        ApplicationStartInfo.START_TYPE_WARM -> "WARM"
        ApplicationStartInfo.START_TYPE_HOT -> "HOT"
        else -> "UNKNOWN"
    }

private fun Int.toStartupStateText(): String =
    when (this) {
        ApplicationStartInfo.STARTUP_STATE_STARTED -> "STARTED"
        ApplicationStartInfo.STARTUP_STATE_ERROR -> "ERROR"
        ApplicationStartInfo.STARTUP_STATE_FIRST_FRAME_DRAWN -> "FIRST_FRAME_DRAWN"
        else -> "UNKNOWN"
    }

private fun Int.toLaunchModeText(): String =
    when (this) {
        ApplicationStartInfo.LAUNCH_MODE_STANDARD -> "STANDARD"
        ApplicationStartInfo.LAUNCH_MODE_SINGLE_TOP -> "SINGLE_TOP"
        ApplicationStartInfo.LAUNCH_MODE_SINGLE_INSTANCE -> "SINGLE_INSTANCE"
        ApplicationStartInfo.LAUNCH_MODE_SINGLE_TASK -> "SINGLE_TASK"
        ApplicationStartInfo.LAUNCH_MODE_SINGLE_INSTANCE_PER_TASK -> "SINGLE_INSTANCE_PER_TASK"
        else -> "UNKNOWN"
    }

private fun Int.toStartReasonText(): String =
    when (this) {
        ApplicationStartInfo.START_REASON_ALARM -> "ALARM"
        ApplicationStartInfo.START_REASON_BACKUP -> "BACKUP"
        ApplicationStartInfo.START_REASON_BOOT_COMPLETE -> "BOOT_COMPLETE"
        ApplicationStartInfo.START_REASON_BROADCAST -> "BROADCAST"
        ApplicationStartInfo.START_REASON_CONTENT_PROVIDER -> "CONTENT_PROVIDER"
        ApplicationStartInfo.START_REASON_JOB -> "JOB"
        ApplicationStartInfo.START_REASON_LAUNCHER -> "LAUNCHER"
        ApplicationStartInfo.START_REASON_LAUNCHER_RECENTS -> "LAUNCHER_RECENTS"
        ApplicationStartInfo.START_REASON_OTHER -> "OTHER"
        ApplicationStartInfo.START_REASON_PUSH -> "PUSH"
        ApplicationStartInfo.START_REASON_SERVICE -> "SERVICE"
        ApplicationStartInfo.START_REASON_START_ACTIVITY -> "START_ACTIVITY"
        else -> "UNKNOWN"
    }
