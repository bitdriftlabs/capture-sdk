// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports.exitinfo

import android.util.Log
import androidx.annotation.RequiresApi
import io.bitdrift.capture.Capture.LOG_TAG
import io.bitdrift.capture.IPreferences
import io.bitdrift.capture.reports.profiling.API_ANR
import io.bitdrift.capture.reports.profiling.CrashProfileFacts
import io.bitdrift.capture.reports.profiling.PreparedCrashProfileSource
import java.util.Base64

/**
 * One previous-run slot, accessed only on Capture's serial background worker. This assumes one
 * Capture process per installation. A restart can replace the slot before the previous report is
 * durable, and exit records cannot fully disambiguate a reused PID within the same boot.
 */
@RequiresApi(API_ANR)
internal class PreviousRunAnrSource(
    private val preferences: IPreferences,
    private val firstInstallTime: () -> Long?,
) {
    private class Entry(
        val installMs: Long,
        val pid: Int,
        val bootCount: Int,
        val wallMs: Long,
        val elapsedMs: Long,
        val bytes: ByteArray,
    ) {
        val isValid: Boolean
            get() =
                installMs > 0 &&
                    pid > 0 &&
                    bootCount >= 0 &&
                    elapsedMs in 0..<wallMs &&
                    bytes.size in 1..MAX_SOURCE_BYTES

        fun encode(): String = "$installMs:$pid:$bootCount:$wallMs:$elapsedMs:${Base64.getEncoder().encodeToString(bytes)}"
    }

    private val previous by lazy(LazyThreadSafetyMode.NONE, ::read)
    private var published = false

    fun publish(source: PreparedCrashProfileSource) {
        if (published) return
        // Keep the prior run even when collector startup beats report discovery.
        previous
        val installMs = firstInstallTime() ?: 0L
        val facts = source.facts
        val entry = Entry(installMs, facts.pid, facts.bootCount, facts.wallNs / NS_PER_MS, facts.elapsedNs / NS_PER_MS, source.bytes)
        if (!entry.isValid) {
            Log.w(LOG_TAG, "Cannot save ANR source facts: invalid source facts or install time")
            return
        }
        published = preferences.setStringBlocking(KEY, entry.encode())
        if (!published) {
            Log.w(LOG_TAG, "Could not commit ANR source preference")
        }
    }

    fun find(
        exitPid: Int,
        exitWallMs: Long,
        receivingFacts: () -> CrashProfileFacts?,
    ): ByteArray? {
        val entry = previous ?: return null
        // Android may restore preferences from another install.
        if (exitPid != entry.pid || firstInstallTime() != entry.installMs || exitWallMs <= 0) return null
        val receiver = receivingFacts() ?: return null
        if (exitPid == receiver.pid || receiver.bootCount != entry.bootCount) return null
        val elapsedMs = receiver.elapsedNs / NS_PER_MS
        val startMs = receiver.processStartElapsedNs / NS_PER_MS
        val wallMs = receiver.wallNs / NS_PER_MS
        if (startMs !in entry.elapsedMs..elapsedMs || wallMs <= elapsedMs) return null

        // Wall time may have changed after the exit. Either offset could describe the old
        // clock, but both boot-relative samples must still describe successive runs.
        val exitElapsedMs = exitWallMs - maxOf(entry.wallMs - entry.elapsedMs, wallMs - elapsedMs)
        return entry.bytes.takeIf { exitWallMs >= entry.wallMs - CLOCK_SLACK_MS && exitElapsedMs <= startMs + CLOCK_SLACK_MS }
    }

    private fun read(): Entry? {
        val value = preferences.getString(KEY) ?: return null
        return decode(value).also {
            if (it == null) Log.w(LOG_TAG, "Ignoring malformed ANR source preference")
        }
    }

    private fun decode(value: String): Entry? {
        val fields = value.split(':', limit = 6)
        if (fields.size != 6) return null
        val installMs = fields[0].toLongOrNull() ?: return null
        val pid = fields[1].toIntOrNull() ?: return null
        val bootCount = fields[2].toIntOrNull() ?: return null
        val wallMs = fields[3].toLongOrNull() ?: return null
        val elapsedMs = fields[4].toLongOrNull() ?: return null
        val bytes =
            try {
                Base64.getDecoder().decode(fields[5])
            } catch (_: IllegalArgumentException) {
                return null
            }
        return Entry(installMs, pid, bootCount, wallMs, elapsedMs, bytes).takeIf { it.isValid }
    }

    companion object {
        internal const val KEY = "io.bitdrift.capture.previous_run_info.anr_source"
        private const val NS_PER_MS = 1_000_000L
        private const val MAX_SOURCE_BYTES = 256
        private const val CLOCK_SLACK_MS = 1_000L
    }
}
