// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports.profiling

import io.bitdrift.capture.Capture.LOG_TAG
import org.assertj.core.api.Assertions.assertThat
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AnrSourceStoreTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun previousSourceIsStableWhetherTheReporterOrCollectorStartsFirst() {
        listOf(false, true).forEach { reportFirst ->
            val path = File(temporary.newFolder(), "source")
            AnrSourceStore { path }.publish(source)
            val next = AnrSourceStore { path }
            if (reportFirst) assertThat(lookup(next)).isEqualTo(source.bytes)

            next.publish(PreparedCrashProfileSource(receiver, byteArrayOf(4, 5)))
            next.publish(PreparedCrashProfileSource(receiver, byteArrayOf(6)))
            assertThat(lookup(next)).isEqualTo(source.bytes)

            val third = AnrSourceStore { path }
            val followingReceiver =
                receiver.copy(
                    pid = 100,
                    processStartElapsedNs = 6_000_000_000,
                    elapsedNs = 6_500_000_000,
                    wallNs = 106_500_000_000,
                )
            val found = third.find(receiver.pid, 105_000) { followingReceiver }
            assertThat(found).isEqualTo(byteArrayOf(4, 5))
        }
    }

    @Test
    fun missingAndCorruptSlotsDoNotSupplyFacts() {
        val directory = temporary.newFolder()
        val path = File(directory, "source")
        val staged = File(directory, "source.new")
        AnrSourceStore { staged }.publish(source)
        assertThat(lookup(AnrSourceStore { path })).isNull()
        assertThat(ShadowLog.getLogsForTag(LOG_TAG)).isEmpty()

        path.writeBytes(staged.readBytes().dropLast(1).toByteArray())
        assertThat(lookup(AnrSourceStore { path })).isNull()
        assertThat(ShadowLog.getLogsForTag(LOG_TAG)).anySatisfy {
            assertThat(it.msg).isEqualTo("Could not read ANR source checkpoint")
        }

        path.writeBytes(staged.readBytes() + ByteArray(1024))
        assertThat(lookup(AnrSourceStore { path })).isNull()

        val damaged = staged.readBytes()
        val lastPayloadByte = damaged.lastIndex - Int.SIZE_BYTES
        damaged[lastPayloadByte] = (damaged[lastPayloadByte].toInt() xor 1).toByte()
        path.writeBytes(damaged)
        assertThat(lookup(AnrSourceStore { path })).isNull()
    }

    @Test
    fun failedReplacementDoesNotDiscardThePreviousSource() {
        val directory = temporary.newFolder()
        val path = File(directory, "source")
        AnrSourceStore { path }.publish(source)
        val staged = File(directory, "source.new")
        check(staged.mkdir())

        val next = AnrSourceStore { path }
        next.publish(PreparedCrashProfileSource(receiver, byteArrayOf(4)))

        assertThat(ShadowLog.getLogsForTag(LOG_TAG)).anySatisfy {
            assertThat(it.msg).isEqualTo("Could not publish ANR source checkpoint")
        }
        assertThat(lookup(next)).isEqualTo(source.bytes)
        assertThat(lookup(AnrSourceStore { path })).isEqualTo(source.bytes)
    }

    @Test
    fun rejectsWrongIdentityBootAndLifetime() {
        val path = File(temporary.newFolder(), "source")
        AnrSourceStore { path }.publish(source)
        val next = AnrSourceStore { path }

        assertThat(next.find(999, EXIT_MS) { receiver }).isNull()
        assertThat(lookup(next, receiver.copy(pid = source.facts.pid))).isNull()
        assertThat(lookup(next, null)).isNull()
        assertThat(lookup(next, receiver.copy(bootCount = 8))).isNull()
        assertThat(lookup(next, receiver.copy(wallNs = receiver.wallNs + 1_001_000_000))).isNull()
        assertThat(next.find(source.facts.pid, 100_999) { receiver }).isNull()
        assertThat(next.find(source.facts.pid, 103_001) { receiver }).isNull()
        assertThat(lookup(next, receiver.copy(wallNs = receiver.wallNs + 100_000_000))).isEqualTo(source.bytes)
    }

    private fun lookup(
        store: AnrSourceStore,
        receiving: CrashProfileFacts? = receiver,
    ) = store.find(source.facts.pid, EXIT_MS) { receiving }

    private companion object {
        const val EXIT_MS = 102_000L
        val source = PreparedCrashProfileSource(CrashProfileFacts(17, 7, 500_000_000, 101_000_000_000, 1_000_000_000), byteArrayOf(1, 2, 3))
        val receiver = CrashProfileFacts(18, 7, 3_000_000_000, 104_000_000_000, 4_000_000_000)
    }
}
