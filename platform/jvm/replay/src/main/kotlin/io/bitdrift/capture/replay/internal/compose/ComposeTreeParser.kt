// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")

package io.bitdrift.capture.replay.internal.compose

import android.view.View
import androidx.collection.MutableIntObjectMap
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.InternalComposeUiApi
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.node.LayoutNode
import androidx.compose.ui.platform.AndroidComposeView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.unit.toSize
import androidx.compose.ui.util.fastForEach
import io.bitdrift.capture.replay.ReplayCaptureMetrics
import io.bitdrift.capture.replay.ReplayType
import io.bitdrift.capture.replay.SessionReplayController
import io.bitdrift.capture.replay.compose.CaptureModifier
import io.bitdrift.capture.replay.internal.ReplayRect
import io.bitdrift.capture.replay.internal.mappers.BackgroundOpacity

private const val SHAPE_KEY = "Shape"

/**
 * Whether this version of Compose says which nodes have a background, which it does from 1.10.0.
 * The getter is kept by name in consumer-rules.pro.
 */
private val reportsShapes by lazy(LazyThreadSafetyMode.PUBLICATION) {
    try {
        SemanticsProperties::class.java.getMethod("getShape")
        true
    } catch (_: NoSuchMethodException) {
        false
    }
}

internal object ComposeTreeParser {
    /**
     * Appends the rects of the Compose tree hosted by [androidComposeView] onto [result], parents
     * before children. An Android view embedded in Compose is handed to [visitInteropView].
     */
    @OptIn(InternalComposeUiApi::class)
    internal fun parse(
        androidComposeView: AndroidComposeView,
        replayCaptureMetrics: ReplayCaptureMetrics,
        result: MutableList<ReplayRect>,
        visitInteropView: (View) -> Unit,
    ) {
        val semanticsOwner = androidComposeView.semanticsOwner

        // Calculate the window's offset on screen to properly translate Compose coordinates
        val windowOffset = IntArray(2)
        androidComposeView.rootView.getLocationOnScreen(windowOffset)

        // compute a map of semanticsId to LayoutNode for quick lookup during the recursive parsing of SemanticsNode tree
        val layoutNodeMap = buildSemanticsIdToLayoutNodeMap(androidComposeView.root)

        val rootNode = semanticsOwner.unmergedRootSemanticsNode
        SessionReplayController.L.d(
            "Found Compose SemanticsNode root. Parsing Compose tree. Window offset: (${windowOffset[0]}, ${windowOffset[1]})",
        )
        val window =
            ComposeWindow(
                offsetX = windowOffset[0],
                offsetY = windowOffset[1],
                layoutNodes = layoutNodeMap,
                isOverlay = androidComposeView.rootView.isOverlayWindowRoot(),
                replayCaptureMetrics = replayCaptureMetrics,
                result = result,
                visitInteropView = visitInteropView,
            )
        // The root is Compose's own and never paints. Its rect would hide whatever is under the
        // ComposeView, whose background, if any, is captured with the Android views.
        rootNode.children.fastForEach { it.visit(window) }
    }

    private fun buildSemanticsIdToLayoutNodeMap(rootNode: LayoutNode): MutableIntObjectMap<LayoutNode> {
        val map = MutableIntObjectMap<LayoutNode>()
        populateSemanticsIdToLayoutNodeMap(rootNode, map)
        return map
    }

    /**
     * Recursively traverses the [LayoutNode] tree starting from the given [node],
     * and populates the provided [map] with a mapping from the semantics ID of each node
     * to the node itself. This creates a quick lookup table that can be used to find a
     * [LayoutNode] by its [SemanticsNode] ID, avoiding repeated tree traversals.
     *
     * @param node The starting [LayoutNode] for the traversal.
     * @param map The mutable map to populate with `semanticsId` to `LayoutNode` pairs.
     */
    private fun populateSemanticsIdToLayoutNodeMap(
        node: LayoutNode,
        map: MutableIntObjectMap<LayoutNode>,
    ) {
        if (node.semanticsId != 0) {
            map[node.semanticsId] = node
        }
        node.zSortedChildren.forEach {
            populateSemanticsIdToLayoutNodeMap(it, map)
        }
    }

    @OptIn(ExperimentalComposeUiApi::class, InternalComposeUiApi::class)
    private fun SemanticsNode.visit(window: ComposeWindow) {
        // Filtered with takeIf rather than compared with null: LayoutNode is internal to Compose, and
        // the Bazel build cannot resolve `equals` on it
        val layoutNode =
            window.layoutNodes[this.id]?.takeIf { it.isPlaced && it.isAttached } ?: run {
                window.replayCaptureMetrics.composeViewCount += 1
                return
            }
        // this is a somewhat expensive call, so avoid calling it multiple times
        val config = this.config
        val captureIgnoreSubTree = config.getOrNull(CaptureModifier.CaptureIgnore)
        if (captureIgnoreSubTree == true) {
            // short-circuit the entire sub-tree
            window.replayCaptureMetrics.composeViewCount += 1
            return
        }
        val semanticType =
            if (captureIgnoreSubTree == false) {
                // just ignore this one element
                ReplayType.Ignore
            } else if (config.contains(SemanticsProperties.InvisibleToUser)) {
                ReplayType.TransparentView
            } else {
                config.toReplayType()
            }

        // Handle hybrid interop AndroidViews inside Compose elements. Must test the semantic type:
        // in an overlay window the adjusted type is TransparentView, and gating on that would drop
        // the embedded view's entire subtree.
        val interopAndroidView = layoutNode.getInteropView()
        if (semanticType == ReplayType.View && interopAndroidView != null) {
            window.visitInteropView(interopAndroidView)
            return
        }

        window.replayCaptureMetrics.composeViewCount += 1
        val nodeBounds = this.unclippedGlobalBounds
        window.result.add(
            ReplayRect(
                type = semanticType.occlusionAdjustedFor(window, config),
                // Add window offset to translate from window-relative to screen coordinates
                x = nodeBounds.left.toInt() + window.offsetX,
                y = nodeBounds.top.toInt() + window.offsetY,
                width = nodeBounds.width.toInt(),
                height = nodeBounds.height.toInt(),
            ),
        )
        this.children.fastForEach { it.visit(window) }
    }

    private fun SemanticsConfiguration.toReplayType(): ReplayType {
        val role = this.getOrNull(SemanticsProperties.Role)
        return if (this.contains(SemanticsProperties.Text)) {
            ReplayType.Label
        } else if (this.contains(SemanticsActions.SetText)) {
            ReplayType.TextInput
        } else if (role == Role.Button) {
            ReplayType.Button
        } else if (role == Role.Image) {
            ReplayType.Image
        } else if (role == Role.Checkbox) {
            if (this.getOrNull(SemanticsProperties.ToggleableState) == ToggleableState.On) {
                ReplayType.SwitchOn
            } else {
                ReplayType.SwitchOff
            }
        } else {
            ReplayType.View
        }
    }

    /**
     * Whether this window is a floating overlay, judged from its root's background rather than by
     * scanning the semantics tree for IsDialog/IsPopup. An activity window paints an opaque
     * backdrop; a Dialog, Popup or ModalBottomSheet window does not.
     *
     * This reads the entire View background instead of walking every node.
     */
    private fun View.isOverlayWindowRoot(): Boolean = BackgroundOpacity.paintedType(this) != ReplayType.View

    /**
     * Downgrades a generic container that does not paint, so that it does not hide what is under it. It
     * can be there only for a test tag or other semantics.
     *
     * Before Compose 1.10.0 a container that paints cannot be told apart from one that does not. It is
     * then assumed to paint, except in an overlay window, where it could hide every window beneath.
     */
    private fun ReplayType.occlusionAdjustedFor(
        window: ComposeWindow,
        config: SemanticsConfiguration,
    ): ReplayType =
        if (this == ReplayType.View && !config.paintsSurface && (reportsShapes || window.isOverlay)) {
            ReplayType.TransparentView
        } else {
            this
        }

    /**
     * Whether this node paints a surface of its own. This is a best-effort guess.
     *
     * It uses SemanticsProperties.Shape as a proxy for painting, which is normally set via
     * `Modifier.background`, `border` and `clip`. Note that this is populated only from Compose 1.10.0.
     * Below that it is always absent and every node reads as non-painting.
     *
     */
    private val SemanticsConfiguration.paintsSurface: Boolean
        // TODO(@murki): Migrate to using strongly-typed [SemanticsProperties.Shape] check when updating compose-ui to >= 1.10.0
        // TODO(@murki): Consider using [SemanticsProperties.BackgroundColor] 1.13.0 stable, keeping `Shape` as the fallback below that.
        // Matched by key name because `SemanticsProperties.Shape` is not available until compose-ui v1.10.0+
        // `SemanticsProperties.BackgroundColor` answers directly, alpha included, from compose-ui
        get() = any { it.key.name == SHAPE_KEY }

    /** State fixed for the duration of one [parse] call. */
    private class ComposeWindow(
        val offsetX: Int,
        val offsetY: Int,
        val layoutNodes: MutableIntObjectMap<LayoutNode>,
        val isOverlay: Boolean,
        val replayCaptureMetrics: ReplayCaptureMetrics,
        val result: MutableList<ReplayRect>,
        val visitInteropView: (View) -> Unit,
    )

    private val SemanticsNode.unclippedGlobalBounds: Rect
        get() {
            return Rect(positionInWindow, size.toSize())
        }
}
