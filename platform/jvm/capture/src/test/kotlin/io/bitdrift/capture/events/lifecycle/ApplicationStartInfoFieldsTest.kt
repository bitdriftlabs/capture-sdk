// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.events.lifecycle

import android.app.ActivityManager
import android.app.ApplicationStartInfo
import com.nhaarman.mockitokotlin2.mock
import com.nhaarman.mockitokotlin2.whenever
import org.assertj.core.api.Assertions.assertThat
import org.junit.Test

class ApplicationStartInfoFieldsTest {
    @Test
    fun testLaunchDurationIsMeasuredFromTheLaunchIntent() {
        val launch = startInfo(launchNs = 10 * MS, firstFrameNs = 928_500_000L)

        assertThat(launch.launchDurationMs(ApplicationStartInfo.START_TIMESTAMP_FIRST_FRAME)).isEqualTo(918.5)
    }

    @Test
    fun testLaunchDurationIsSkippedForNonUserLaunch() {
        val job = startInfo(reason = ApplicationStartInfo.START_REASON_JOB, launchNs = 10 * MS, firstFrameNs = 100 * MS)

        assertThat(job.launchDurationMs(ApplicationStartInfo.START_TIMESTAMP_FIRST_FRAME)).isNull()
    }

    @Test
    fun testLaunchDurationIsSkippedWhenNotPositive() {
        val launch = startInfo(launchNs = 100 * MS, firstFrameNs = 10 * MS)

        assertThat(launch.launchDurationMs(ApplicationStartInfo.START_TIMESTAMP_FIRST_FRAME)).isNull()
    }

    @Test
    fun testLaunchDurationIsSkippedWhenTimestampIsMissing() {
        val launch = startInfo(firstFrameNs = 100 * MS)

        assertThat(launch.launchDurationMs(ApplicationStartInfo.START_TIMESTAMP_FULLY_DRAWN)).isNull()
    }

    @Test
    fun testProcessStartFieldsDescribeTheStart() {
        val launch = startInfo(launchNs = 10 * MS, firstFrameNs = 928_500_000L)

        assertThat(launch.processStartFields()).isEqualTo(
            mapOf(
                "startup_type" to "COLD",
                "startup_reason" to "LAUNCHER",
                "startup_launch_mode" to "STANDARD",
                "startup_was_forced_stopped" to "false",
                "startup_intent_action" to "android.intent.action.MAIN",
                "startup_state" to "FIRST_FRAME_DRAWN",
                "startup_time_to_initial_display_ms" to "918",
            ),
        )
    }

    @Test
    fun testProcessStartFieldsSkipTimeToInitialDisplayForNonUserLaunch() {
        val job = startInfo(reason = ApplicationStartInfo.START_REASON_JOB, launchNs = 10 * MS, firstFrameNs = 100 * MS)

        val fields = job.processStartFields()

        assertThat(fields["startup_reason"]).isEqualTo("JOB")
        assertThat(fields).doesNotContainKey("startup_time_to_initial_display_ms")
    }

    @Test
    fun testCurrentProcessStartIsTheRecordBoundAfterThisProcessWasRequested() {
        val warmLaunch = startInfo(launchNs = 9_000 * MS, startType = ApplicationStartInfo.START_TYPE_WARM)
        val thisProcess = startInfo(ApplicationStartInfo.START_REASON_SERVICE, launchNs = 5_000 * MS, bindApplicationNs = 5_200 * MS)
        val previousProcess = startInfo(launchNs = 1_000 * MS, bindApplicationNs = 1_200 * MS)
        val activityManager = activityManager(warmLaunch, thisProcess, previousProcess)

        assertThat(
            activityManager.currentProcessStartInfo(PROCESS_NAME, processStartRequestedUptimeMs = 5_000, processStartUptimeMs = 5_300),
        ).isSameAs(thisProcess)
    }

    @Test
    fun testCurrentProcessStartSkipsRecordsFromBeforeAReboot() {
        val previousBoot = startInfo(launchNs = 900_000 * MS, bindApplicationNs = 900_200 * MS)
        val thisProcess = startInfo(launchNs = 5_000 * MS, bindApplicationNs = 5_200 * MS)
        val activityManager = activityManager(previousBoot, thisProcess)

        assertThat(
            activityManager.currentProcessStartInfo(PROCESS_NAME, processStartRequestedUptimeMs = 5_000, processStartUptimeMs = 5_300),
        ).isSameAs(thisProcess)
    }

    @Test
    fun testCurrentProcessStartSkipsOtherProcessesOfTheApp() {
        val otherProcess = startInfo(launchNs = 5_000 * MS, bindApplicationNs = 5_250 * MS, processName = "$PROCESS_NAME:remote")
        val thisProcess = startInfo(launchNs = 5_000 * MS, bindApplicationNs = 5_200 * MS)
        val activityManager = activityManager(otherProcess, thisProcess)

        assertThat(
            activityManager.currentProcessStartInfo(PROCESS_NAME, processStartRequestedUptimeMs = 5_000, processStartUptimeMs = 5_300),
        ).isSameAs(thisProcess)
    }

    @Test
    fun testCurrentProcessStartIsNullWhenNoRecordWasBoundForThisProcess() {
        val activityManager = activityManager(startInfo(launchNs = 1_000 * MS, bindApplicationNs = 1_200 * MS))

        assertThat(
            activityManager.currentProcessStartInfo(PROCESS_NAME, processStartRequestedUptimeMs = 5_000, processStartUptimeMs = 5_300),
        ).isNull()
    }

    private fun activityManager(vararg records: ApplicationStartInfo): ActivityManager =
        mock<ActivityManager>().also { whenever(it.getHistoricalProcessStartReasons(0)).thenReturn(records.toList()) }
}
