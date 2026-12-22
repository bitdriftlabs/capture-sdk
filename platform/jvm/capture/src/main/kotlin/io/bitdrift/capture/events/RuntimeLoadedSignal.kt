// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.events

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Tells when the runtime flags cached by the previous run are loaded.
 *
 * They load on the native logger thread after the SDK starts, and until then every flag reads as its default. Native
 * code starts the event listeners right after loading them, so this listener is the signal.
 */
internal class RuntimeLoadedSignal(
    private val timeoutMs: Long = TIMEOUT_MS,
) : IEventListenerLogger {
    private val loaded = CountDownLatch(1)

    override fun start() = loaded.countDown()

    override fun stop() = Unit

    /**
     * Blocks until the flags are loaded. Returns false if that does not happen in time. Do not call it on the main thread.
     */
    fun await(): Boolean = loaded.await(timeoutMs, TimeUnit.MILLISECONDS)

    private companion object {
        const val TIMEOUT_MS = 2_000L
    }
}
