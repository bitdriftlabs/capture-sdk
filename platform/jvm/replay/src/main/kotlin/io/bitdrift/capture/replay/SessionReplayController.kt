// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay

import android.content.Context
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.common.MainThreadHandler
import io.bitdrift.capture.replay.internal.DisplayManagers
import io.bitdrift.capture.replay.internal.ReplayCaptureEngine
import java.util.concurrent.ExecutorService

/**
 * Sets up and controls the replay feature
 * @param errorHandler allows to report internal errors to our backend
 * @param replayLogger the callback to use to report replay captured screens
 * @param sessionReplayConfiguration the configuration to use
 * @param runtime allows for the feature to be remotely disabled
 */
class SessionReplayController(
    errorHandler: ErrorHandler,
    replayLogger: IReplayLogger,
    sessionReplayConfiguration: SessionReplayConfiguration,
    context: Context,
    mainThreadHandler: MainThreadHandler,
    executor: ExecutorService,
    windowManager: IWindowManager,
) {
    private val replayCaptureEngine: ReplayCaptureEngine

    init {
        L.logger = replayLogger

        val displayManager = DisplayManagers(context)

        replayCaptureEngine =
            ReplayCaptureEngine(
                sessionReplayConfiguration,
                errorHandler,
                replayLogger,
                mainThreadHandler,
                windowManager,
                displayManager,
                executor,
            )
    }

    /**
     * Prepares and emits a session replay screen log using a logger instance passed
     * at initialization time.
     */
    fun captureScreen(skipReplayComposeViews: Boolean) {
        replayCaptureEngine.captureScreen(skipReplayComposeViews)
    }

    internal object L {
        internal var logger: IReplayLogger? = null

        /**
         * Whether verbose and debug messages are worth building. Asking the logger is not free, so
         * this is refreshed once per screen capture instead of on every message.
         */
        @Volatile
        internal var isEnabled = false
            private set

        fun refreshEnabled() {
            isEnabled = logger?.isInternalLoggingEnabled() ?: false
        }

        inline fun v(message: () -> String) {
            if (isEnabled) {
                logger?.logVerboseInternal(message())
            }
        }

        inline fun d(message: () -> String) {
            if (isEnabled) {
                logger?.logDebugInternal(message())
            }
        }

        fun e(
            e: Throwable?,
            message: String,
        ) {
            logger?.logErrorInternal(message, e)
        }
    }
}
