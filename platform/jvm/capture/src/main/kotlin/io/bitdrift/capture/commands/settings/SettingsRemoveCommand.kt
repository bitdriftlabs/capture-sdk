// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands.settings

import android.content.Context
import io.bitdrift.capture.commands.BuiltinCommand
import io.bitdrift.capture.commands.CommandResult
import io.bitdrift.capture.commands.CommandScope

internal class SettingsRemoveCommand(
    context: Context,
) : SettingsCommand(context) {
    override val command = BuiltinCommand.USER_SETTINGS_REMOVE

    override suspend fun execute(scope: CommandScope): CommandResult {
        val arguments = command.parse(scope)
        getSharedPreferences(arguments.fileName).edit().remove(arguments.key).apply()
        return CommandResult.Success()
    }
}
