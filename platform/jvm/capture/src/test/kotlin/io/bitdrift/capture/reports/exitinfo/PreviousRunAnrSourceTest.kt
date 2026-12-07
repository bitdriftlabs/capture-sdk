// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports.exitinfo

import io.bitdrift.capture.Capture.LOG_TAG
import io.bitdrift.capture.IPreferences
import io.bitdrift.capture.MockPreferences
import io.bitdrift.capture.reports.exitinfo.PreviousRunAnrSource.Companion.KEY
import io.bitdrift.capture.reports.profiling.CrashProfileFacts
import io.bitdrift.capture.reports.profiling.PreparedCrashProfileSource
import org.assertj.core.api.Assertions.assertThat
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog
import java.util.Base64

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PreviousRunAnrSourceTest {
    @Test
    fun previousSourceIsStableInEitherStartupOrderAndPublishesOnlyOnce() {
        listOf(false, true).forEach { reportFirst ->
            val preferences = MockPreferences()
            PreviousRunAnrSource(preferences) { INSTALL_MS }.publish(source)
            val current = PreviousRunAnrSource(preferences) { INSTALL_MS }
            if (reportFirst) assertThat(lookup(current)).isEqualTo(source.bytes)

            current.publish(PreparedCrashProfileSource(receiver, byteArrayOf(4, 5)))
            current.publish(PreparedCrashProfileSource(receiver, byteArrayOf(6)))
            assertThat(lookup(current)).isEqualTo(source.bytes)

            val followingReceiver =
                receiver.copy(pid = 19, processStartElapsedNs = 6_000_000_000, elapsedNs = 7_000_000_000, wallNs = 107_000_000_000)
            val next = PreviousRunAnrSource(preferences) { INSTALL_MS }
            assertThat(next.find(receiver.pid, 105_000) { followingReceiver }).isEqualTo(byteArrayOf(4, 5))
        }
    }

    @Test
    fun failedCommitCanUpdateMemoryButDoesNotOverwriteSnapshotOrPreventRetry() {
        val persisted = MockPreferences()
        PreviousRunAnrSource(persisted) { INSTALL_MS }.publish(source)
        val memory = MockPreferences()
        val original = checkNotNull(persisted.getString(KEY))
        memory.setStringBlocking(KEY, original)
        var attempts = 0
        val preferences =
            object : IPreferences by memory {
                override fun setStringBlocking(
                    key: String,
                    value: String?,
                ): Boolean {
                    memory.setStringBlocking(key, value)
                    return ++attempts > 1 && persisted.setStringBlocking(key, value)
                }
            }
        val current = PreviousRunAnrSource(preferences) { INSTALL_MS }
        val nextSource = PreparedCrashProfileSource(receiver, byteArrayOf(4))

        current.publish(nextSource)
        assertThat(persisted.getString(KEY)).isEqualTo(original)
        assertThat(memory.getString(KEY)).isNotEqualTo(original)
        assertThat(lookup(current)).isEqualTo(source.bytes)
        assertThat(ShadowLog.getLogsForTag(LOG_TAG).map { it.msg }).contains("Could not commit ANR source preference")

        current.publish(nextSource)
        current.publish(nextSource)
        assertThat(attempts).isEqualTo(2)
        assertThat(persisted.getString(KEY)).isEqualTo(memory.getString(KEY))
    }

    @Test
    fun missingMalformedAndRestoredPreferencesDoNotSupplyFacts() {
        val preferences = MockPreferences()
        assertThat(lookup(PreviousRunAnrSource(preferences) { INSTALL_MS })).isNull()
        listOf(
            "1:$INSTALL_MS:17:7:101000:1000:3:AQID",
            "$INSTALL_MS:17:7:101000:1000:INVALID!",
            "$INSTALL_MS:17:7:101000:1000:",
            "$INSTALL_MS:17:7:101000:1000:${Base64.getEncoder().encodeToString(ByteArray(257))}",
        ).forEach { value ->
            preferences.setStringBlocking(KEY, value)
            assertThat(lookup(PreviousRunAnrSource(preferences) { INSTALL_MS })).isNull()
        }
        assertThat(ShadowLog.getLogsForTag(LOG_TAG).map { it.msg }).contains("Ignoring malformed ANR source preference")
        val unavailable = PreviousRunAnrSource(preferences) { null }
        val restored = PreviousRunAnrSource(preferences) { INSTALL_MS + 1 }
        PreviousRunAnrSource(preferences) { INSTALL_MS }.publish(source)
        assertThat(lookup(unavailable)).isNull()
        assertThat(lookup(restored)).isNull()
    }

    @Test
    fun rejectsMismatchedBootPidAndLifetimeButAllowsPostExitClockCorrections() {
        val preferences = MockPreferences()
        PreviousRunAnrSource(preferences) { INSTALL_MS }.publish(source)
        val current = PreviousRunAnrSource(preferences) { INSTALL_MS }

        assertThat(current.find(999, EXIT_MS) { receiver }).isNull()
        assertThat(lookup(current, receiver.copy(pid = source.facts.pid))).isNull()
        assertThat(lookup(current, null)).isNull()
        assertThat(lookup(current, receiver.copy(bootCount = 8))).isNull()
        val startsBeforeSource = receiver.copy(processStartElapsedNs = source.facts.elapsedNs - 1_000_000)
        assertThat(lookup(current, startsBeforeSource)).isNull()
        assertThat(current.find(source.facts.pid, 99_999) { receiver }).isNull()
        assertThat(current.find(source.facts.pid, 104_001) { receiver }).isNull()

        for (clockStep in listOf(-5_000_000_000L, 5_000_000_000L)) {
            val corrected = receiver.copy(wallNs = receiver.wallNs + clockStep)
            assertThat(current.find(source.facts.pid, 102_999) { corrected }).isEqualTo(source.bytes)
        }
        assertThat(current.find(source.facts.pid, 103_500) { receiver }).isEqualTo(source.bytes)
        val corrected = receiver.copy(wallNs = receiver.wallNs + 5_000_000_000)
        assertThat(current.find(source.facts.pid, 109_001) { corrected }).isNull()
    }

    @Test
    fun unusuallyLargeStoredWallTimeDoesNotWrapTheExitBound() {
        val preferences = MockPreferences()
        val wallMs = Long.MAX_VALUE - 500
        preferences.setStringBlocking(KEY, "$INSTALL_MS:17:7:$wallMs:1000:AQID")
        val current = PreviousRunAnrSource(preferences) { INSTALL_MS }

        assertThat(lookup(current)).isNull()
        assertThat(current.find(source.facts.pid, wallMs) { receiver }).isEqualTo(source.bytes)
    }

    private fun lookup(
        store: PreviousRunAnrSource,
        receiving: CrashProfileFacts? = receiver,
    ) = store.find(source.facts.pid, EXIT_MS) { receiving }

    private companion object {
        const val INSTALL_MS = 99_000L
        const val EXIT_MS = 102_000L
        val source = PreparedCrashProfileSource(CrashProfileFacts(17, 7, 500_000_000, 101_000_000_000, 1_000_000_000), byteArrayOf(1, 2, 3))
        val receiver = CrashProfileFacts(18, 7, 3_000_000_000, 104_000_000_000, 4_000_000_000)
    }
}
