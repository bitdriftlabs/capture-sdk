// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports.exitinfo

import android.annotation.SuppressLint
import android.app.ApplicationExitInfo
import android.os.Build
import android.os.DropBoxManager
import androidx.annotation.RequiresApi
import io.bitdrift.capture.TombstoneProtos.Tombstone
import io.bitdrift.capture.TombstoneProtos.TombstoneWithHeaders
import java.io.IOException
import java.io.InputStream

/**
 * Finds the tombstone of a native crash in DropBox.
 *
 * Android only attaches tombstones to [ApplicationExitInfo] for processes in the `untrusted_app` SELinux domain,
 * so platform-signed and privileged apps get a null trace. DropBox keeps those tombstones, readable by apps that
 * hold `PACKAGE_USAGE_STATS` and either `READ_LOGS` or, when targeting API 35+ on newer releases,
 * `READ_DROPBOX_DATA`. The host app declares them; the SDK does not.
 *
 * Requires Android 12, the first release that writes proto tombstones.
 */
@RequiresApi(Build.VERSION_CODES.S)
internal class DropBoxTombstoneProvider(
    private val dropBoxManager: DropBoxManager,
) {
    /**
     * Returns the tombstone written for [exit], or null when there is none or the app may not read DropBox.
     */
    fun find(exit: ApplicationExitInfo): Tombstone? =
        try {
            dropBoxManager.find(TAG_WITH_HEADERS, exit) { TombstoneWithHeaders.parseFrom(it).tombstone }
                ?: dropBoxManager.find(TAG, exit) { Tombstone.parseFrom(it) }
        } catch (_: SecurityException) {
            null
        }

    // DropBox holds the crashes of every process on the device: only return the one that belongs to this exit.
    @SuppressLint("MissingPermission") // Most apps lack the permissions: the SecurityException is handled.
    private fun DropBoxManager.find(
        tag: String,
        exit: ApplicationExitInfo,
        parse: (InputStream) -> Tombstone,
    ): Tombstone? =
        generateSequence(getNextEntry(tag, exit.timestamp - MATCH_WINDOW_MS)) { getNextEntry(tag, it.timeMillis) }
            .takeWhile { entry -> (entry.timeMillis <= exit.timestamp + MATCH_WINDOW_MS).also { if (!it) entry.close() } }
            .mapNotNull { entry -> entry.use { it.parseOrNull(parse) } }
            // A process can also leave tombstones it survives, such as recoverable GWP-ASan reports. The fatal one is the last.
            .lastOrNull { it.pid == exit.pid && it.uid == exit.realUid && it.signalInfo.number != DEBUGGER_SIGNAL }

    private fun DropBoxManager.Entry.parseOrNull(parse: (InputStream) -> Tombstone): Tombstone? =
        try {
            // Null when DropBox dropped the content to save space.
            inputStream?.use(parse)
        } catch (_: IOException) {
            null
        }

    private companion object {
        // Android 12 and 13 store the tombstone as is, later releases wrap it.
        const val TAG = "SYSTEM_TOMBSTONE_PROTO"
        const val TAG_WITH_HEADERS = "SYSTEM_TOMBSTONE_PROTO_WITH_HEADERS"

        // `BIONIC_SIGNAL_DEBUGGER`: asks a running process for a tombstone without killing it.
        const val DEBUGGER_SIGNAL = 35

        // The entry and the exit record are written independently, in either order.
        const val MATCH_WINDOW_MS = 60_000L
    }
}
