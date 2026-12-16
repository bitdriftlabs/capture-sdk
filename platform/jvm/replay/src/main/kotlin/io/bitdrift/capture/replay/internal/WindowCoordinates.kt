// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay.internal

import android.view.View

/**
 * Where the window of this root view starts, in the coordinates of [View.getLocationOnScreen].
 *
 * A window may be panned up to keep the focused field visible. That moves its views but not the
 * window, so the pan is taken back out.
 */
internal fun View.windowOrigin(): Pair<Int, Int> {
    val onScreen = IntArray(2)
    val inWindow = IntArray(2)
    getLocationOnScreen(onScreen)
    getLocationInWindow(inWindow)
    return Pair(onScreen[0] - inWindow[0], onScreen[1] - inWindow[1])
}

/**
 * These window bounds in the coordinates of [View.getLocationOnScreen].
 *
 * They are normally the same. From Android 14, a device maker can sandbox an app's view bounds
 * (`OVERRIDE_SANDBOX_VIEW_BOUNDS_APIS`): view locations then start at the window, while the window
 * bounds still start at the screen. There is no API to ask, but it shows in the windows: one starts at
 * 0,0, none starts where the bounds do, and none that fills the bounds starts anywhere else. The last
 * two each rule it out alone, as the keyboard may move a window or shrink it.
 */
internal fun ReplayRect.inViewCoordinates(rootViews: () -> List<View>): ReplayRect {
    if (x == 0 && y == 0) return this
    val (atOrigin, elsewhere) = rootViews().partition { it.windowOrigin() == Pair(0, 0) }
    val isSandboxed =
        atOrigin.isNotEmpty() &&
            elsewhere.none { it.windowOrigin() == Pair(x, y) || (it.width == width && it.height == height) }
    return if (isSandboxed) copy(x = 0, y = 0) else this
}
