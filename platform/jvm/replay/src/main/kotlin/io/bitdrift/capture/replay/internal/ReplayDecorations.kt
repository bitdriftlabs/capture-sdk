// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay.internal

import io.bitdrift.capture.replay.SessionReplayController

internal class ReplayDecorations {
    /**
     * Prepends the window's [bounds] to [filteredCapture] and makes every rect relative to them.
     *
     * Views are captured in screen coordinates, but the replay player draws a canvas of the bounds'
     * size from 0,0. The two only line up by themselves when the window fills the screen.
     *
     * [bounds] must be read together with the views: the window may move before this runs.
     */
    fun addDecorations(
        bounds: ReplayRect,
        filteredCapture: List<ReplayRect>,
    ): List<ReplayRect> {
        SessionReplayController.L.d("Display Screen size $bounds")
        val screen = ArrayList<ReplayRect>(filteredCapture.size + 1)
        screen.add(bounds.relativeTo(bounds))
        filteredCapture.mapTo(screen) { it.relativeTo(bounds) }
        return screen
    }
}
