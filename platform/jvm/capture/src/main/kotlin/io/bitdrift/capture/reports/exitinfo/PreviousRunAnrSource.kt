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
                    wallMs <= MAX_CLOCK_MS &&
                    bytes.size in 1..MAX_SOURCE_BYTES

        fun encode(): String =
            "$VERSION:$installMs:$pid:$bootCount:$wallMs:$elapsedMs:${bytes.size}:${Base64.getEncoder().encodeToString(bytes)}"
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
            Log.w(LOG_TAG, "Cannot publish ANR source checkpoint: invalid source facts or install time")
            return
        }
        published = preferences.setStringBlocking(KEY, entry.encode())
        if (!published) {
            Log.w(LOG_TAG, "Could not commit ANR source checkpoint")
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
        val latestExitMs = maxOf(entry.wallMs - entry.elapsedMs, wallMs - elapsedMs) + startMs + CLOCK_SLACK_MS
        return entry.bytes.takeIf { exitWallMs in (entry.wallMs - CLOCK_SLACK_MS)..latestExitMs }
    }

    private fun read(): Entry? {
        val value =
            try {
                preferences.getString(KEY)
            } catch (_: ClassCastException) {
                return invalidEntry()
            } ?: return null
        return decode(value) ?: invalidEntry()
    }

    private fun invalidEntry(): Entry? {
        Log.w(LOG_TAG, "Ignoring malformed ANR source checkpoint")
        return null
    }

    private fun decode(value: String): Entry? {
        if (value.length > MAX_ENTRY_CHARS) return null
        val fields = value.split(':', limit = 8)
        if (fields.size != 8 || fields[0] != VERSION) return null
        val installMs = fields[1].toLongOrNull() ?: return null
        val pid = fields[2].toIntOrNull() ?: return null
        val bootCount = fields[3].toIntOrNull() ?: return null
        val wallMs = fields[4].toLongOrNull() ?: return null
        val elapsedMs = fields[5].toLongOrNull() ?: return null
        val size = fields[6].toIntOrNull() ?: return null
        if (size !in 1..MAX_SOURCE_BYTES) return null
        val bytes =
            try {
                Base64.getDecoder().decode(fields[7])
            } catch (_: IllegalArgumentException) {
                return null
            }
        return Entry(installMs, pid, bootCount, wallMs, elapsedMs, bytes).takeIf { it.isValid && bytes.size == size }
    }

    companion object {
        internal const val KEY = "io.bitdrift.capture.previous_run_info.anr_source"
        private const val VERSION = "1"
        private const val NS_PER_MS = 1_000_000L
        private const val MAX_CLOCK_MS = Long.MAX_VALUE / NS_PER_MS
        private const val MAX_SOURCE_BYTES = 256
        private const val MAX_ENTRY_CHARS = 512
        private const val CLOCK_SLACK_MS = 1_000L
    }
}
