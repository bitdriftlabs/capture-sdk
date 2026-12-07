// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands.settings

import android.content.Context
import io.bitdrift.capture.commands.BuiltinCommandType
import io.bitdrift.capture.commands.CommandResult
import io.bitdrift.capture.commands.CommandScope
import io.bitdrift.capture.commands.UserSettingsRemoveArguments

internal class SettingsRemoveCommand(
    context: Context,
) : SettingsCommand(context) {
    override val type: BuiltinCommandType = BuiltinCommandType.USER_SETTINGS_REMOVE

    override suspend fun execute(scope: CommandScope): CommandResult {
        val arguments = type.parse(scope) as UserSettingsRemoveArguments
        getSharedPreferences(arguments.fileName).edit().remove(arguments.key).apply()
        return CommandResult.Success()
    }
}
