// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")

package io.bitdrift.capture.replay.internal

import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.platform.AndroidComposeView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import io.bitdrift.capture.common.ErrorHandler
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.replay.ReplayCaptureMetrics
import io.bitdrift.capture.replay.ReplayType
import io.bitdrift.capture.replay.SessionReplayConfiguration
import io.bitdrift.capture.replay.SessionReplayController
import io.bitdrift.capture.replay.internal.compose.ComposeTreeParser
import io.bitdrift.capture.replay.internal.mappers.ViewMapper

/** Reflectively tries to determine if Compose is on the classpath. */
private val isComposeAvailable by lazy(LazyThreadSafetyMode.PUBLICATION) {
    try {
        Class.forName("androidx.compose.ui.platform.AndroidComposeView")
        true
    } catch (_: ClassNotFoundException) {
        false
    }
}

internal class ReplayParser(
    sessionReplayConfiguration: SessionReplayConfiguration,
    private val errorHandler: ErrorHandler,
    private val windowManager: IWindowManager,
    private val viewMapper: ViewMapper = ViewMapper(sessionReplayConfiguration),
) {
    /**
     * Parses every window's view tree into a list of ReplayRect, parents before children
     */
    fun parse(
        replayCaptureMetrics: ReplayCaptureMetrics,
        skipReplayComposeViews: Boolean,
    ): MutableList<ReplayRect> {
        val result = mutableListOf<ReplayRect>()
        val rootViews = windowManager.getAllRootViews()
        for (rootView in rootViews) {
            SessionReplayController.L.d("Root view found and added to list: ${rootView.javaClass.simpleName}")
            walk(rootView, skipReplayComposeViews, replayCaptureMetrics, result)
        }
        // Keyboards go after every window's views: they draw on top of all of them
        for (rootView in rootViews) {
            addKeyboard(rootView, result)
        }
        return result
    }

    /** Appends a rect for the keyboard when it is showing over [rootView]'s window. */
    private fun addKeyboard(
        rootView: View,
        result: MutableList<ReplayRect>,
    ) {
        val windowInsets = ViewCompat.getRootWindowInsets(rootView) ?: return
        val imeType = WindowInsetsCompat.Type.ime()
        if (!windowInsets.isVisible(imeType)) return
        val insets = windowInsets.getInsets(imeType)
        // Screen coordinates, like every other rect. The window may be panned up to keep the focused
        // field visible, which moves its views but not the keyboard, so the pan is taken back out.
        val onScreen = IntArray(2)
        val inWindow = IntArray(2)
        rootView.getLocationOnScreen(onScreen)
        rootView.getLocationInWindow(inWindow)
        val imeBounds =
            ReplayRect(
                type = ReplayType.Keyboard,
                x = onScreen[0] - inWindow[0],
                y = onScreen[1] - inWindow[1] + rootView.height - insets.bottom,
                width = rootView.width,
                height = insets.bottom,
            )
        SessionReplayController.L.d("Keyboard IME size $imeBounds")
        result.add(imeBounds)
    }

    /**
     * Appends the rects of the tree under [rootView] onto [result].
     *
     * Each call owns its stack. An Android view embedded in Compose is walked by a nested call, so
     * its rects land where the view sits in the Compose tree, not after it.
     */
    private fun walk(
        rootView: View,
        skipReplayComposeViews: Boolean,
        replayCaptureMetrics: ReplayCaptureMetrics,
        result: MutableList<ReplayRect>,
    ) {
        // Use a stack to perform a DFS traversal of the tree and avoid recursion
        val stack = ArrayDeque<View>()
        stack.addLast(rootView)
        while (stack.isNotEmpty()) {
            val view = stack.removeLast()
            val rectsBeforeView = result.size
            try {
                replayCaptureMetrics.viewCount += 1
                if (!viewMapper.viewIsVisible(view)) {
                    continue
                }
                viewMapper.mapView(view, result)
            } catch (e: Throwable) {
                // A view that fails to map contributes nothing, not the rects added before it failed
                result.subList(rectsBeforeView, result.size).clear()
                val errorMsg = "Error parsing view, Skipping AndroidView(${view.javaClass.simpleName}) and children"
                SessionReplayController.L.e(e, errorMsg)
                replayCaptureMetrics.exceptionCausingViewCount += 1
                errorHandler.handleError(errorMsg, e)
            }

            if (!skipReplayComposeViews && isComposeAvailable && view is AndroidComposeView) {
                // The compose parser visits the children itself
                ComposeTreeParser.parse(view, replayCaptureMetrics, result) { interopView ->
                    walk(interopView, skipReplayComposeViews = false, replayCaptureMetrics, result)
                }
            } else if (view is ViewGroup) {
                // Add the children to the stack in reverse order so that the leftmost child is processed first
                for (i in view.childCount - 1 downTo 0) {
                    // getChildAt returns null rather than throwing for an index that is no longer valid
                    val child = view.getChildAt(i) ?: continue
                    stack.addLast(child)
                }
            }
        }
    }
}
