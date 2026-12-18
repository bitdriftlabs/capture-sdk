// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.commands.file

import android.content.Context
import io.bitdrift.capture.commands.BuiltinCommand
import io.bitdrift.capture.commands.CommandResult
import io.bitdrift.capture.commands.CommandScope

internal class FileDeleteCommand(
    context: Context,
) : FileCommand(context) {
    override val command = BuiltinCommand.FILE_DELETE

    override suspend fun execute(scope: CommandScope): CommandResult {
        val arguments = command.parse(scope)
        val path = subpath(arguments.path) ?: return CommandResult.Error("file does not exist")
        if (path.isFile && path.delete()) {
            return CommandResult.Success()
        } else if (path.isDirectory) {
            val recursive =
                arguments.recursive ?: return CommandResult.Error(
                    "did not delete file: declining to delete directory without recursive set to true",
                )
            if (recursive && path.deleteRecursively()) {
                return CommandResult.Success()
            }
        }
        return CommandResult.Error("failed to delete file")
    }
}
