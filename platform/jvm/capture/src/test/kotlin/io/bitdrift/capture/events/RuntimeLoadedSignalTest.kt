// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.events

import org.assertj.core.api.Assertions.assertThat
import org.junit.Test
import kotlin.concurrent.thread

class RuntimeLoadedSignalTest {
    @Test
    fun await_whenStartedFromAnotherThread_shouldReturnTrue() {
        val signal = RuntimeLoadedSignal(timeoutMs = 10_000L)

        thread { signal.start() }

        assertThat(signal.await()).isTrue()
    }

    @Test
    fun await_whenStoppedAfterStart_shouldReturnTrue() {
        val signal = RuntimeLoadedSignal(timeoutMs = 0L)

        signal.start()
        signal.stop()

        assertThat(signal.await()).isTrue()
    }

    @Test
    fun await_whenNeverStarted_shouldReturnFalse() {
        assertThat(RuntimeLoadedSignal(timeoutMs = 1L).await()).isFalse()
    }
}
