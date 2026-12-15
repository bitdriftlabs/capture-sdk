// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.events.device

import android.content.BroadcastReceiver
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Build
import android.os.PowerManager
import androidx.annotation.RequiresApi
import io.bitdrift.capture.IInternalLogger
import io.bitdrift.capture.LogLevel
import io.bitdrift.capture.LogType
import io.bitdrift.capture.common.Runtime
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.events.IEventListenerLogger
import io.bitdrift.capture.events.common.PowerMonitor
import io.bitdrift.capture.events.performance.BatteryMonitor
import io.bitdrift.capture.providers.ArrayFields
import io.bitdrift.capture.providers.combineFields
import io.bitdrift.capture.providers.fieldOf
import io.bitdrift.capture.providers.fieldsOf
import io.bitdrift.capture.providers.fieldsOfOptional
import java.util.concurrent.ExecutorService
import java.util.concurrent.atomic.AtomicReference

internal class DeviceStateListenerLogger(
    private val logger: IInternalLogger,
    private val context: Context,
    private val batteryMonitor: BatteryMonitor,
    private val powerMonitor: PowerMonitor,
    private val runtime: Runtime,
    private val executor: ExecutorService,
) : BroadcastReceiver(),
    IEventListenerLogger,
    ComponentCallbacks2 {
    companion object {
        private const val BATTERY_CHANGE = "BatteryStateChange"
        private const val BATTERY_LOW = "BatteryLowPowerMode"
        private const val ORIENTATION_CHANGE = "OrientationChange"
        private const val TIMEZONE_CHANGE = "TimeZoneChange"
        private const val THERMAL_STATE_CHANGE = "ThermalStateChange"
    }

    // PowerManager finds a listener by identity, so stop() has to hand back the very object that
    // start() registered. A function reference would be wrapped in a new listener at each call.
    private var thermalStatusListener: PowerManager.OnThermalStatusChangedListener? = null

    // Whether start() registered anything, which is what stop() has to undo. The runtime flag can
    // change in between, so stop() cannot go by it.
    private var isRegistered = false

    // keep a snapshot of the current configuration in a new instance since Android updates the same reference
    private var prevConfig: AtomicReference<Configuration> = AtomicReference(Configuration(context.resources.configuration))

    override fun start() {
        if (isRegistered || !runtime.isEnabled(RuntimeFeature.DEVICE_STATE_EVENTS)) {
            return
        }
        isRegistered = true

        val filter = IntentFilter()
        filter.addAction(Intent.ACTION_POWER_DISCONNECTED)
        filter.addAction(Intent.ACTION_POWER_CONNECTED)
        filter.addAction(Intent.ACTION_TIMEZONE_CHANGED)
        filter.addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
        context.registerReceiver(this, filter)
        context.registerComponentCallbacks(this)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val listener = PowerManager.OnThermalStatusChangedListener(::logThermalStatusChanged)
            powerMonitor.powerManager?.addThermalStatusListener(executor, listener)
            thermalStatusListener = listener
        }
    }

    override fun stop() {
        if (!isRegistered) {
            return
        }
        isRegistered = false

        context.unregisterReceiver(this)
        context.unregisterComponentCallbacks(this)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            thermalStatusListener?.let { powerMonitor.powerManager?.removeThermalStatusListener(it) }
            thermalStatusListener = null
        }
    }

    override fun onReceive(
        context: Context?,
        intent: Intent?,
    ) {
        executor.execute {
            when (intent?.action) {
                Intent.ACTION_POWER_CONNECTED ->
                    log(
                        combineFields(
                            fieldOf("_state", "charging"),
                            fieldsOfOptional(batteryMonitor.batteryValAttribute()),
                            fieldsOfOptional(batteryMonitor.batteryLevelAttribute()),
                        ),
                        BATTERY_CHANGE,
                    )

                Intent.ACTION_POWER_DISCONNECTED ->
                    log(
                        combineFields(
                            fieldOf("_state", "unplugged"),
                            fieldsOfOptional(batteryMonitor.batteryValAttribute()),
                            fieldsOfOptional(batteryMonitor.batteryLevelAttribute()),
                        ),
                        BATTERY_CHANGE,
                    )

                Intent.ACTION_TIMEZONE_CHANGED ->
                    log(
                        fieldOf("_time_zone", intent.getStringExtra("time-zone").orEmpty()),
                        TIMEZONE_CHANGE,
                    )

                PowerManager.ACTION_POWER_SAVE_MODE_CHANGED ->
                    log(
                        combineFields(
                            fieldsOf(powerMonitor.isPowerSaveModeEnabledAttribute()),
                            fieldsOfOptional(batteryMonitor.batteryValAttribute()),
                            fieldsOfOptional(batteryMonitor.batteryLevelAttribute()),
                            fieldsOf(batteryMonitor.isBatteryChargingAttribute()),
                        ),
                        BATTERY_LOW,
                    )
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        executor.execute {
            val diff = newConfig.diff(prevConfig.get())
            prevConfig.set(Configuration(newConfig))
            if (diff and ActivityInfo.CONFIG_ORIENTATION == ActivityInfo.CONFIG_ORIENTATION) {
                if (newConfig.orientation == Configuration.ORIENTATION_LANDSCAPE) {
                    log(fieldOf("_orientation", "landscape"), ORIENTATION_CHANGE)
                } else if (newConfig.orientation == Configuration.ORIENTATION_PORTRAIT) {
                    log(fieldOf("_orientation", "portrait"), ORIENTATION_CHANGE)
                }
            }
        }
    }

    @Deprecated("Deprecated in API 34")
    override fun onLowMemory() {
        // no-op
    }

    override fun onTrimMemory(level: Int) {
        // no-op
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun logThermalStatusChanged(status: Int) {
        // No need to run this on the executor since the callback is already using our background executor
        log(
            fieldsOf(
                "_thermal_state" to powerMonitor.toThermalStatusString(status),
            ),
            THERMAL_STATE_CHANGE,
        )
    }

    private fun log(
        arrayFields: ArrayFields,
        message: String,
    ) {
        logger.logInternal(LogType.DEVICE, LogLevel.INFO, arrayFields) { message }
    }
}
