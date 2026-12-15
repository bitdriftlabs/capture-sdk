// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.events.device

import android.os.PowerManager
import androidx.test.core.app.ApplicationProvider
import com.nhaarman.mockitokotlin2.any
import com.nhaarman.mockitokotlin2.argumentCaptor
import com.nhaarman.mockitokotlin2.doReturn
import com.nhaarman.mockitokotlin2.mock
import com.nhaarman.mockitokotlin2.verify
import com.nhaarman.mockitokotlin2.verifyNoMoreInteractions
import com.nhaarman.mockitokotlin2.whenever
import io.bitdrift.capture.common.Runtime
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.events.common.PowerMonitor
import org.junit.Assert
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class DeviceStateListenerLoggerTest {
    private val powerManager: PowerManager = mock()
    private val powerMonitor: PowerMonitor =
        mock {
            on { powerManager } doReturn powerManager
        }
    private val runtime: Runtime =
        mock {
            on { isEnabled(RuntimeFeature.DEVICE_STATE_EVENTS) } doReturn true
        }

    private val listenerLogger =
        DeviceStateListenerLogger(
            mock(),
            ApplicationProvider.getApplicationContext(),
            mock(),
            powerMonitor,
            runtime,
            mock(),
        )

    // PowerManager throws when asked to remove a listener other than the one it was given
    @Test
    @Config(sdk = [29])
    fun stopRemovesTheThermalListenerThatStartAdded() {
        listenerLogger.start()
        listenerLogger.stop()

        val added = argumentCaptor<PowerManager.OnThermalStatusChangedListener>()
        val removed = argumentCaptor<PowerManager.OnThermalStatusChangedListener>()
        verify(powerManager).addThermalStatusListener(any(), added.capture())
        verify(powerManager).removeThermalStatusListener(removed.capture())
        Assert.assertSame(added.firstValue, removed.firstValue)
    }

    // Thermal status listeners only exist from Android Q
    @Test
    @Config(sdk = [28])
    fun startAndStopLeaveThePowerManagerAloneBeforeAndroidQ() {
        listenerLogger.start()
        listenerLogger.stop()

        verifyNoMoreInteractions(powerManager)
    }

    // What stop() undoes is what start() registered, whatever the runtime says by then
    @Test
    @Config(sdk = [29])
    fun stopRemovesTheThermalListenerEvenIfTheFeatureWasSwitchedOffSinceStart() {
        listenerLogger.start()
        whenever(runtime.isEnabled(RuntimeFeature.DEVICE_STATE_EVENTS)).thenReturn(false)

        listenerLogger.stop()

        verify(powerManager).removeThermalStatusListener(any())
    }

    @Test
    @Config(sdk = [29])
    fun stopDoesNothingWhenStartRegisteredNothing() {
        whenever(runtime.isEnabled(RuntimeFeature.DEVICE_STATE_EVENTS)).thenReturn(false)
        listenerLogger.start()
        whenever(runtime.isEnabled(RuntimeFeature.DEVICE_STATE_EVENTS)).thenReturn(true)

        listenerLogger.stop()

        verifyNoMoreInteractions(powerManager)
    }
}
