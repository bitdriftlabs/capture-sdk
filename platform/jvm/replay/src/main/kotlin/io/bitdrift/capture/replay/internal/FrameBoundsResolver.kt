// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay.internal

import android.view.View
import android.view.WindowManager.LayoutParams
import androidx.core.view.isVisible
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.replay.ReplayType

/**
 * Decides which area a frame shows, in the same coordinates as the views in it.
 *
 * The display manager knows the size of the area, but not always where the views think it is: from
 * Android 14 a device maker can make an app's view locations start at its window instead of the screen
 * (`OVERRIDE_SANDBOX_VIEW_BOUNDS_APIS`). So the position is read from the activity window that fills
 * the area, the same way as any view's, and the two always agree.
 */
internal class FrameBoundsResolver(
    private val displayManager: DisplayManagers,
    private val windowManager: IWindowManager,
) {
    fun resolve(): ReplayRect {
        val display = displayManager.computeDisplayRect()
        return windowManager
            .getAllRootViews()
            .filter { it.isVisible && it.isActivityWindow }
            .map { it.windowRect() }
            .lastOrNull { it.width == display.width && it.height == display.height }
            ?: display
    }

    /** False for dialogs, popups and overlays, which can be anywhere on the screen. */
    private val View.isActivityWindow: Boolean
        get() = (layoutParams as? LayoutParams)?.type == LayoutParams.TYPE_BASE_APPLICATION
}

/**
 * The area of the window this root view belongs to.
 *
 * Panning a window to keep the focused field above the keyboard moves its views but not the window,
 * so the pan is taken back out.
 */
internal fun View.windowRect(): ReplayRect {
    val onScreen = IntArray(2)
    val inWindow = IntArray(2)
    getLocationOnScreen(onScreen)
    getLocationInWindow(inWindow)
    return ReplayRect(ReplayType.View, onScreen[0] - inWindow[0], onScreen[1] - inWindow[1], width, height)
}
