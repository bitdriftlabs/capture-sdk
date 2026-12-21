// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.events.lifecycle

import android.app.ApplicationStartInfo
import com.nhaarman.mockitokotlin2.mock
import com.nhaarman.mockitokotlin2.whenever
import org.mockito.Mockito.RETURNS_DEEP_STUBS

internal const val MS = 1_000_000L
internal const val PROCESS_NAME = "io.bitdrift.test"

/**
 * A mocked [ApplicationStartInfo] whose first frame was drawn, with the given start reason and
 * timestamps (nanoseconds).
 */
internal fun startInfo(
    reason: Int = ApplicationStartInfo.START_REASON_LAUNCHER,
    launchNs: Long = 10 * MS,
    firstFrameNs: Long? = null,
    fullyDrawnNs: Long? = null,
    bindApplicationNs: Long? = null,
    startType: Int = ApplicationStartInfo.START_TYPE_COLD,
    processName: String = PROCESS_NAME,
): ApplicationStartInfo {
    val startInfo = mock<ApplicationStartInfo>(defaultAnswer = RETURNS_DEEP_STUBS)
    whenever(startInfo.processName).thenReturn(processName)
    whenever(startInfo.startType).thenReturn(startType)
    whenever(startInfo.reason).thenReturn(reason)
    whenever(startInfo.startupState).thenReturn(ApplicationStartInfo.STARTUP_STATE_FIRST_FRAME_DRAWN)
    whenever(startInfo.launchMode).thenReturn(ApplicationStartInfo.LAUNCH_MODE_STANDARD)
    whenever(startInfo.wasForceStopped()).thenReturn(false)
    whenever(startInfo.intent?.action).thenReturn("android.intent.action.MAIN")
    whenever(startInfo.startupTimestamps).thenReturn(
        buildMap {
            put(ApplicationStartInfo.START_TIMESTAMP_LAUNCH, launchNs)
            bindApplicationNs?.let { put(ApplicationStartInfo.START_TIMESTAMP_BIND_APPLICATION, it) }
            firstFrameNs?.let { put(ApplicationStartInfo.START_TIMESTAMP_FIRST_FRAME, it) }
            fullyDrawnNs?.let { put(ApplicationStartInfo.START_TIMESTAMP_FULLY_DRAWN, it) }
        },
    )
    return startInfo
}
