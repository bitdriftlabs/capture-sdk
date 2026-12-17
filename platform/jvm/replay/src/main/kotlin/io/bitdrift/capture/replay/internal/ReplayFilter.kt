// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay.internal

import io.bitdrift.capture.replay.ReplayType

internal class ReplayFilter {
    private var previousScreen: List<ReplayRect>? = null

    /**
     * Removes the ignored rects from [screen] in place.
     *
     * [screen] is the whole frame as it would be sent, starting with its bounds, so that a frame is
     * emitted exactly when it would look different from the last one.
     * @return the filtered screen, or null when it should not be emitted
     */
    fun filter(screen: MutableList<ReplayRect>): List<ReplayRect>? {
        screen.removeAll { it.type == ReplayType.Ignore }

        // This screen is identical to the previous one, or has nothing but its bounds, filter it out
        // One interesting case when there are no views is when the application is backgrounded.
        return if (screen == previousScreen || screen.size <= 1) {
            null
        } else {
            previousScreen = screen
            screen
        }
    }
}
