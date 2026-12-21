// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.events.lifecycle

import android.app.ActivityManager
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import io.bitdrift.capture.IInternalLogger
import io.bitdrift.capture.LogLevel
import io.bitdrift.capture.LogType
import io.bitdrift.capture.attributes.ClientAttributes
import io.bitdrift.capture.common.MainThreadHandler
import io.bitdrift.capture.common.Runtime
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.events.IEventListenerLogger
import io.bitdrift.capture.providers.toFields
import io.bitdrift.capture.utils.BuildVersionChecker
import java.util.concurrent.ExecutorService

internal class AppLifecycleListenerLogger(
    private val logger: IInternalLogger,
    private val processLifecycleOwner: LifecycleOwner,
    private val activityManager: ActivityManager,
    private val runtime: Runtime,
    private val executor: ExecutorService,
    private val mainThreadHandler: MainThreadHandler = MainThreadHandler(),
    private val versionChecker: BuildVersionChecker = BuildVersionChecker(),
) : IEventListenerLogger,
    LifecycleEventObserver {
    private val lifecycleEventNames =
        hashMapOf(
            Lifecycle.Event.ON_CREATE to "AppCreate",
            Lifecycle.Event.ON_START to "AppStart",
            Lifecycle.Event.ON_RESUME to "AppResume",
            Lifecycle.Event.ON_PAUSE to "AppPause",
            Lifecycle.Event.ON_STOP to "AppStop",
            Lifecycle.Event.ON_DESTROY to "AppDestroy",
            Lifecycle.Event.ON_ANY to "AppAny",
        )

    override fun start() {
        mainThreadHandler.run {
            processLifecycleOwner.lifecycle.addObserver(this)
        }
    }

    override fun stop() {
        mainThreadHandler.run {
            processLifecycleOwner.lifecycle.removeObserver(this)
        }
    }

    override fun onStateChanged(
        source: LifecycleOwner,
        event: Lifecycle.Event,
    ) {
        executor.execute {
            when (event) {
                Lifecycle.Event.ON_START -> logger.updateOotbField(ClientAttributes.FOREGROUND_KEY, "1")
                Lifecycle.Event.ON_STOP -> logger.updateOotbField(ClientAttributes.FOREGROUND_KEY, "0")
                else -> Unit
            }

            if (!runtime.isEnabled(RuntimeFeature.APP_LIFECYCLE_EVENTS)) {
                return@execute
            }

            val fields =
                if (event == Lifecycle.Event.ON_CREATE && (versionChecker.isAtLeast(Build.VERSION_CODES.VANILLA_ICE_CREAM))) {
                    runCatching { extractAppStartInfoFields() }.getOrElse { null }
                } else {
                    null
                } ?: emptyMap()
            // refer to lifecycle states https://developer.android.com/topic/libraries/architecture/lifecycle#lc
            logger.logInternal(
                LogType.LIFECYCLE,
                LogLevel.INFO,
                fields.toFields(),
            ) { "${lifecycleEventNames[event]}" }

            if (event == Lifecycle.Event.ON_STOP) {
                logger.flush(false)
            }
        }
    }

    @RequiresApi(35)
    private fun extractAppStartInfoFields(): Map<String, String>? = activityManager.currentProcessStartInfo()?.processStartFields()
}
