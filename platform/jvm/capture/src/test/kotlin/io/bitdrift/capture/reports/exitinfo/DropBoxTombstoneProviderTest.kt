// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports.exitinfo

import android.app.ApplicationExitInfo
import android.os.DropBoxManager
import com.nhaarman.mockitokotlin2.any
import com.nhaarman.mockitokotlin2.doReturn
import com.nhaarman.mockitokotlin2.mock
import com.nhaarman.mockitokotlin2.verify
import com.nhaarman.mockitokotlin2.whenever
import io.bitdrift.capture.TombstoneProtos.Signal
import io.bitdrift.capture.TombstoneProtos.Tombstone
import io.bitdrift.capture.TombstoneProtos.TombstoneWithHeaders
import org.assertj.core.api.Assertions.assertThat
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class DropBoxTombstoneProviderTest {
    private val entries = mutableListOf<DropBoxManager.Entry>()
    private val dropBoxManager: DropBoxManager =
        mock {
            on { getNextEntry(any(), any()) }.thenAnswer { call ->
                entries
                    .filter { it.tag == call.getArgument<String>(0) && it.timeMillis > call.getArgument<Long>(1) }
                    .minByOrNull { it.timeMillis }
            }
        }
    private val exit: ApplicationExitInfo =
        mock {
            on { pid } doReturn PID
            on { realUid } doReturn UID
            on { timestamp } doReturn EXIT_MS
        }
    private val provider = DropBoxTombstoneProvider(dropBoxManager)

    @Test
    fun find_withPlainEntry_shouldReturnTombstone() {
        addEntry(PLAIN, EXIT_MS + 60, tombstone().toByteArray())

        assertThat(provider.find(exit)).isEqualTo(tombstone())
    }

    @Test
    fun find_withWrappedEntry_shouldReturnTombstone() {
        addEntry(WRAPPED, EXIT_MS + 60, wrapped(tombstone()))

        assertThat(provider.find(exit)).isEqualTo(tombstone())
    }

    @Test
    fun find_withEntryWrittenBeforeExitRecord_shouldReturnTombstone() {
        addEntry(PLAIN, EXIT_MS - 60, tombstone().toByteArray())

        assertThat(provider.find(exit)).isEqualTo(tombstone())
    }

    @Test
    fun find_withOtherProcessesAndUnreadableEntries_shouldSkipToMatch() {
        addEntry(PLAIN, EXIT_MS + 1, tombstone(pid = PID + 1).toByteArray())
        addEntry(PLAIN, EXIT_MS + 2, tombstone(uid = UID + 1).toByteArray())
        addEntry(PLAIN, EXIT_MS + 3, byteArrayOf(1, 2, 3))
        entries.add(DropBoxManager.Entry(PLAIN, EXIT_MS + 4))
        addEntry(PLAIN, EXIT_MS + 5, tombstone().toByteArray())

        assertThat(provider.find(exit)).isEqualTo(tombstone())
    }

    @Test
    fun find_withEarlierNonFatalTombstone_shouldReturnLatest() {
        val nonFatal = tombstone().toBuilder().setAbortMessage("non-fatal").build()
        addEntry(PLAIN, EXIT_MS - 30_000, nonFatal.toByteArray())
        addEntry(PLAIN, EXIT_MS + 60, tombstone().toByteArray())

        assertThat(provider.find(exit)).isEqualTo(tombstone())
    }

    @Test
    fun find_withOnlyDebuggerDump_shouldReturnNull() {
        val dump = tombstone().toBuilder().setSignalInfo(Signal.newBuilder().setNumber(35)).build()
        addEntry(PLAIN, EXIT_MS - 5_000, dump.toByteArray())

        assertThat(provider.find(exit)).isNull()
    }

    @Test
    fun find_withOnlyOtherProcesses_shouldReturnNull() {
        addEntry(PLAIN, EXIT_MS + 1, tombstone(pid = PID + 1).toByteArray())
        addEntry(WRAPPED, EXIT_MS + 2, wrapped(tombstone(uid = UID + 1)))

        assertThat(provider.find(exit)).isNull()
    }

    @Test
    fun find_withReusedPidOutsideWindow_shouldReturnNull() {
        addEntry(PLAIN, EXIT_MS - 120_000, tombstone().toByteArray())
        addEntry(PLAIN, EXIT_MS + 120_000, tombstone().toByteArray())

        assertThat(provider.find(exit)).isNull()
    }

    @Test
    fun find_withEntryAfterWindow_shouldCloseEntry() {
        val lateEntry: DropBoxManager.Entry =
            mock {
                on { tag } doReturn PLAIN
                on { timeMillis } doReturn EXIT_MS + 120_000
            }
        entries.add(lateEntry)

        assertThat(provider.find(exit)).isNull()

        verify(lateEntry).close()
    }

    @Test
    fun find_withoutPermission_shouldReturnNull() {
        whenever(dropBoxManager.getNextEntry(any(), any())).thenThrow(SecurityException("READ_LOGS"))

        assertThat(provider.find(exit)).isNull()
    }

    private fun addEntry(
        tag: String,
        timeMs: Long,
        data: ByteArray,
    ) {
        entries.add(DropBoxManager.Entry(tag, timeMs, data, 0))
    }

    private fun tombstone(
        pid: Int = PID,
        uid: Int = UID,
    ): Tombstone =
        Tombstone
            .newBuilder()
            .setPid(pid)
            .setUid(uid)
            .setAbortMessage("abort")
            .build()

    private fun wrapped(tombstone: Tombstone): ByteArray =
        TombstoneWithHeaders
            .newBuilder()
            .setTombstone(tombstone)
            .build()
            .toByteArray()

    private companion object {
        const val PLAIN = "SYSTEM_TOMBSTONE_PROTO"
        const val WRAPPED = "SYSTEM_TOMBSTONE_PROTO_WITH_HEADERS"
        const val PID = 4321
        const val UID = 10175
        const val EXIT_MS = 1_797_970_855_211L
    }
}
