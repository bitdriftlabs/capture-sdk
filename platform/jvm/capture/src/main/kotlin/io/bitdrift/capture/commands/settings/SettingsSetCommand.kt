// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands.settings

import android.content.Context
import io.bitdrift.capture.commands.BuiltinCommand
import io.bitdrift.capture.commands.CommandArgument
import io.bitdrift.capture.commands.CommandArgumentTypeException
import io.bitdrift.capture.commands.CommandResult
import io.bitdrift.capture.commands.CommandScope

internal class SettingsSetCommand(
    context: Context,
) : SettingsCommand(context) {
    override val command = BuiltinCommand.USER_SETTINGS_SET

    override suspend fun execute(scope: CommandScope): CommandResult {
        val arguments = command.parse(scope)
        val key = arguments.key
        with(getSharedPreferences(arguments.fileName).edit()) {
            when (val value = arguments.value) {
                is CommandArgument.Binary -> throw invalidValue(value)
                is CommandArgument.UInt64 -> throw invalidValue(value)
                is CommandArgument.Bool -> putBoolean(key, value.value)
                is CommandArgument.Float64 -> putFloat(key, value.value.toFloat())
                is CommandArgument.Int64 -> putLong(key, value.value)
                is CommandArgument.Text -> putString(key, value.value)
            }
            apply()
        }
        return CommandResult.Success()
    }

    private fun invalidValue(value: CommandArgument): CommandArgumentTypeException =
        CommandArgumentTypeException("value", "bool, (signed) integer, float, or string", value)
}
