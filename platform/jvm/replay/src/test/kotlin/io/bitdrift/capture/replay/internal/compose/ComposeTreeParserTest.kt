// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay.internal.compose

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.state.ToggleableState
import io.bitdrift.capture.replay.ReplayType
import org.junit.Assert.assertEquals
import org.junit.Test

class ComposeTreeParserTest {
    private fun SemanticsConfiguration.replayType(): ReplayType = with(ComposeTreeParser) { toReplayType() }

    @Test
    fun switchRoleOnMapsToSwitchOn() {
        val config =
            SemanticsConfiguration().apply {
                set(SemanticsProperties.Role, Role.Switch)
                set(SemanticsProperties.ToggleableState, ToggleableState.On)
            }

        assertEquals(ReplayType.SwitchOn, config.replayType())
    }

    @Test
    fun switchRoleOffMapsToSwitchOff() {
        val config =
            SemanticsConfiguration().apply {
                set(SemanticsProperties.Role, Role.Switch)
                set(SemanticsProperties.ToggleableState, ToggleableState.Off)
            }

        assertEquals(ReplayType.SwitchOff, config.replayType())
    }

    @Test
    fun switchRoleWithoutToggleableStateMapsToSwitchOff() {
        val config =
            SemanticsConfiguration().apply {
                set(SemanticsProperties.Role, Role.Switch)
            }

        assertEquals(ReplayType.SwitchOff, config.replayType())
    }

    @Test
    fun checkboxRoleOnAndOffMapToSwitchOnAndOff() {
        val onConfig =
            SemanticsConfiguration().apply {
                set(SemanticsProperties.Role, Role.Checkbox)
                set(SemanticsProperties.ToggleableState, ToggleableState.On)
            }
        val offConfig =
            SemanticsConfiguration().apply {
                set(SemanticsProperties.Role, Role.Checkbox)
                set(SemanticsProperties.ToggleableState, ToggleableState.Off)
            }

        assertEquals(ReplayType.SwitchOn, onConfig.replayType())
        assertEquals(ReplayType.SwitchOff, offConfig.replayType())
    }

    @Test
    fun emptySemanticsConfigurationMapsToView() {
        assertEquals(ReplayType.View, SemanticsConfiguration().replayType())
    }
}
