// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.gradletestapp

import android.content.Context
import android.util.Base64
import android.util.Log
import com.google.common.truth.Correspondence
import com.google.common.truth.IterableSubject
import com.google.common.truth.Truth.assertThat
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.replay.IReplayLogger
import io.bitdrift.capture.replay.ReplayCaptureMetrics
import io.bitdrift.capture.replay.ReplayPreviewClient
import io.bitdrift.capture.replay.internal.ReplayRect
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.abs

object TestUtils {
    /** Text measures a few pixels wider or narrower across Android versions. Everything else must match. */
    private val textRects =
        Correspondence.from<ReplayRect, ReplayRect>(
            { actual, expected ->
                actual!!.copy(x = expected!!.x, width = expected.width) == expected &&
                    abs(actual.x - expected.x) <= 2 &&
                    abs(actual.width - expected.width) <= 8
            },
            "matches, within a few pixels of text width,",
        )

    fun assertThatTextRects(rects: List<ReplayRect>): IterableSubject.UsingCorrespondence<ReplayRect, ReplayRect> =
        assertThat(rects).comparingElementsUsing(textRects)

    fun createReplayPreviewClient(
        replay: AtomicReference<Pair<List<ReplayRect>, ReplayCaptureMetrics>?>,
        latch: CountDownLatch,
        context: Context,
    ): ReplayPreviewClient =
        ReplayPreviewClient(
            object : ErrorHandler {
                override fun handleError(
                    detail: String,
                    e: Throwable?,
                ) {
                    Log.e("Replay Tests", "error: $detail $e")
                }
            },
            object : IReplayLogger {
                override fun onScreenCaptured(
                    encodedScreen: ByteArray,
                    screen: List<ReplayRect>,
                    metrics: ReplayCaptureMetrics,
                ) {
                    Log.d("Replay Tests", "took ${metrics.parseDuration.inWholeMilliseconds}ms")
                    Log.d("Replay Tests", "Captured a total of ${screen.size} ReplayRect views.")
                    Log.d("Replay Tests", screen.toString())
                    Log.d(
                        "Replay Tests",
                        "echo \"${
                            Base64.encodeToString(
                                encodedScreen,
                                0,
                            )
                        }\" | websocat ws://localhost:3001 --base64 -bv -1",
                    )

                    replay.set(Pair(screen, metrics))
                    latch.countDown()
                }

                override fun logVerboseInternal(
                    message: String,
                ) {
                    Log.v("Replay Tests", message)
                }

                override fun logDebugInternal(
                    message: String,
                ) {
                    Log.d("Replay Tests", message)
                }

                override fun logErrorInternal(
                    message: String,
                    e: Throwable?,
                ) {
                    Log.e("Replay Tests", message, e)
                }
            },
            context,
        )
}
