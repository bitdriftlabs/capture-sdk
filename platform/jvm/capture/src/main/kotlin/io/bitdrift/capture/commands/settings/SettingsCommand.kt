// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands.settings

import android.content.Context
import android.content.SharedPreferences
import io.bitdrift.capture.commands.IBuiltinCommand
import io.bitdrift.capture.commands.MissingCommandArgumentException

internal abstract class SettingsCommand(
    private val context: Context,
) : IBuiltinCommand {
    override val artifactType: String = "settings"
    override val timeoutMs: Long? = 100

    /** Android has no default preferences file, so [fileName] is required here. */
    fun getSharedPreferences(fileName: String?): SharedPreferences =
        context.getSharedPreferences(fileName ?: throw MissingCommandArgumentException("file_name"), 0)
}
