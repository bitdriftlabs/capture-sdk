// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay.internal

import io.bitdrift.capture.replay.SessionReplayController

internal class ReplayDecorations(
    private val displayManager: DisplayManagers,
) {
    fun addDecorations(filteredCapture: List<ReplayRect>): List<ReplayRect> {
        // Add screen size as the first element
        val bounds = displayManager.computeDisplayRect()
        SessionReplayController.L.d("Display Screen size $bounds")
        val screen = ArrayList<ReplayRect>(filteredCapture.size + 1)
        screen.add(bounds)
        screen.addAll(filteredCapture)
        return screen
    }
}
