// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.replay.internal.mappers

import android.view.View
import androidx.core.view.isVisible
import io.bitdrift.capture.replay.SessionReplayConfiguration
import io.bitdrift.capture.replay.internal.ReplayRect
import io.bitdrift.capture.replay.internal.ViewTypeResolver

internal class ViewMapper(
    sessionReplayConfiguration: SessionReplayConfiguration,
    private val viewTypeResolver: ViewTypeResolver = ViewTypeResolver(sessionReplayConfiguration),
    private val buttonMapper: ButtonMapper = ButtonMapper(),
    private val textMapper: TextMapper = TextMapper(),
    private val backgroundMapper: BackgroundMapper = BackgroundMapper(),
) {
    // Reused across views: mapping only ever runs on the main thread.
    private val location = IntArray(2)

    fun viewIsVisible(view: View): Boolean = view.isVisible && view.width > 0 && view.height > 0

    /**
     * Matches an Android view to the corresponding Bitdrift Type and appends the resulting rects
     * onto [list].
     */
    fun mapView(
        view: View,
        list: MutableList<ReplayRect>,
    ) = view.viewToReplayRect(list)

    private fun View.viewToReplayRect(list: MutableList<ReplayRect>) {
        val type = viewTypeResolver.resolve(this.javaClass.simpleName, this)
        this.getLocationOnScreen(location)
        val x = location[0]
        val y = location[1]
        if (type == null) {
            // Try to use generic mapper
            buttonMapper.map(this, x, y, list)
            textMapper.map(this, x, y, list)
            backgroundMapper.map(this, x, y, list)
        } else {
            list.add(ReplayRect(type, x, y, this.width, this.height))
        }
    }
}
