// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay.internal.compose

import androidx.compose.foundation.background
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.SemanticsModifierNode
import androidx.compose.ui.semantics.SemanticsConfiguration
import io.bitdrift.capture.replay.ReplayType
import io.bitdrift.capture.replay.internal.mappers.BackgroundOpacity

/**
 * Decides whether a Compose container hides what is behind it, as [BackgroundOpacity] does for a view.
 *
 * A container can be in the semantics tree only for a test tag, so being there does not mean that it
 * paints. From Compose 1.10.0 one with a background says so, by its shape.
 */
internal object ComposeBackgroundOpacity {
    // Matched by name: SemanticsProperties.Shape is newer than the Compose this is compiled with.
    // TODO(@murki): Consider using SemanticsProperties.BackgroundColor from Compose 1.13.0, which also
    // gives the alpha, keeping the shape as the fallback below that.
    private val SemanticsConfiguration.hasShape: Boolean
        get() = any { it.key.name == "Shape" }

    /**
     * Whether backgrounds say that they are there, found out by asking one. The version of Compose does
     * not tell: 1.9 has the property but never sets it, and compose-foundation, where backgrounds are,
     * can be older than compose-ui.
     */
    private val backgroundsAreReported: Boolean by lazy(LazyThreadSafetyMode.PUBLICATION) {
        try {
            val background = (Modifier.background(Color.Black) as ModifierNodeElement<*>).create()
            val semantics = SemanticsConfiguration()
            (background as? SemanticsModifierNode)?.run { semantics.applySemantics() }
            semantics.hasShape
        } catch (_: Throwable) {
            // compose-foundation is optional, or no longer works this way
            false
        }
    }

    /**
     * The type that the container with [semantics] paints as. When it is not known whether it paints,
     * it is assumed to, except in an overlay window, where it could hide every window beneath.
     */
    fun paintedType(
        semantics: SemanticsConfiguration,
        isInOverlay: Boolean,
    ): ReplayType =
        when {
            semantics.hasShape -> ReplayType.View
            backgroundsAreReported || isInOverlay -> ReplayType.TransparentView
            else -> ReplayType.View
        }
}
