// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports.profiling

import android.util.Log
import androidx.annotation.RequiresApi
import io.bitdrift.capture.Capture.LOG_TAG
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption
import java.util.zip.CRC32
import java.util.zip.CheckedInputStream
import java.util.zip.CheckedOutputStream
import kotlin.math.abs

/**
 * One last-run slot for the SDK's single-process integration. Both callers use the same serial
 * background worker. Snapshot the previous slot before publishing so either caller can run first.
 * If this process dies after replacing the file but before persisting the previous ANR report,
 * the earlier facts can be lost. Revisit retaining more runs if that loss warrants it.
 */
@RequiresApi(API_ANR)
internal class AnrSourceStore(
    private val location: () -> File,
) {
    private data class Slot(
        val pid: Int,
        val bootCount: Int,
        val wallMs: Long,
        val elapsedMs: Long,
        val bytes: ByteArray,
    ) {
        val bootEpochMs: Long get() = wallMs - elapsedMs
        val isValid: Boolean get() = pid > 0 && bootCount >= 0 && elapsedMs >= 0 && wallMs > elapsedMs
    }

    private val path by lazy(LazyThreadSafetyMode.NONE) { location().toPath().toAbsolutePath() }
    private val previous by lazy(LazyThreadSafetyMode.NONE, ::read)
    private var published = false

    fun publish(source: PreparedCrashProfileSource) {
        if (published) return
        // Force the snapshot even if this process's reporter has not started yet.
        previous
        val facts = source.facts
        val slot = Slot(facts.pid, facts.bootCount, facts.wallNs / NS_PER_MS, facts.elapsedNs / NS_PER_MS, source.bytes)

        checkpointIo("publish") {
            if (!slot.isValid || slot.bytes.size !in 1..MAX_SOURCE_BYTES) invalidCheckpoint()

            Files.createDirectories(path.parent)
            val staging = path.resolveSibling("${path.fileName}.new")
            FileOutputStream(staging.toFile()).use { stream ->
                val checksum = CRC32()
                val output = DataOutputStream(CheckedOutputStream(stream, checksum))
                output.writeInt(VERSION)
                output.writeInt(slot.pid)
                output.writeInt(slot.bootCount)
                output.writeLong(slot.wallMs)
                output.writeLong(slot.elapsedMs)
                output.writeInt(slot.bytes.size)
                output.write(slot.bytes)
                output.writeInt(checksum.value.toInt())
                stream.fd.sync()
            }
            Files.move(staging, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            published = true
        }
    }

    fun find(
        exitPid: Int,
        exitWallMs: Long,
        receivingFacts: () -> CrashProfileFacts?,
    ): ByteArray? {
        val slot = previous ?: return null
        if (exitPid != slot.pid) return null
        val receiver = receivingFacts() ?: return null
        if (exitPid == receiver.pid || slot.bootCount != receiver.bootCount) return null

        val receiverElapsedMs = receiver.elapsedNs / NS_PER_MS
        val receiverStartMs = receiver.processStartElapsedNs / NS_PER_MS
        val receiverWallMs = receiver.wallNs / NS_PER_MS
        if (receiverStartMs !in 0..receiverElapsedMs || receiverWallMs <= receiverElapsedMs) {
            return null
        }
        val receiverEpochMs = receiverWallMs - receiverElapsedMs
        if (abs(receiverEpochMs - slot.bootEpochMs) > CLOCK_TOLERANCE_MS) {
            return null
        }

        // ExitInfo has no boot or start identifier. These checks reject detectable mismatches,
        // not every stale slot after PID reuse (e.g. if an intervening run never initialized Capture).
        val lifetime = slot.elapsedMs..receiverStartMs
        if (exitWallMs <= 0 ||
            exitWallMs - slot.bootEpochMs !in lifetime ||
            exitWallMs - receiverEpochMs !in lifetime
        ) {
            return null
        }
        return slot.bytes
    }

    private fun read(): Slot? =
        checkpointIo("read") {
            val stream =
                try {
                    Files.newInputStream(path)
                } catch (_: NoSuchFileException) {
                    return null
                }
            val checksum = CRC32()
            DataInputStream(CheckedInputStream(stream.buffered(MAX_SOURCE_BYTES), checksum)).use { input ->
                if (input.readInt() != VERSION) invalidCheckpoint()
                val pid = input.readInt()
                val bootCount = input.readInt()
                val wallMs = input.readLong()
                val elapsedMs = input.readLong()
                val length = input.readInt()
                if (length !in 1..MAX_SOURCE_BYTES) invalidCheckpoint()
                val bytes = ByteArray(length)
                input.readFully(bytes)
                val expectedChecksum = checksum.value.toInt()
                if (input.readInt() != expectedChecksum) invalidCheckpoint()
                val slot = Slot(pid, bootCount, wallMs, elapsedMs, bytes)
                if (!slot.isValid || input.read() != -1) invalidCheckpoint()
                slot
            }
        }

    private inline fun <T> checkpointIo(
        operation: String,
        block: () -> T,
    ): T? {
        val failure =
            try {
                return block()
            } catch (e: IOException) {
                e
            } catch (e: SecurityException) {
                e
            }
        Log.w(LOG_TAG, "Could not $operation ANR source checkpoint", failure)
        return null
    }

    private fun invalidCheckpoint(): Nothing = throw IOException("Invalid ANR source checkpoint")

    private companion object {
        const val VERSION = 1
        const val MAX_SOURCE_BYTES = 256
        const val NS_PER_MS = 1_000_000L

        // Same wall/elapsed sampling allowance as the native matcher, not a nearest-exit window.
        const val CLOCK_TOLERANCE_MS = 1_000L
    }
}
