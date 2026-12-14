// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/// A deferred built-in operation returned by a custom command. Creating a request does not run it.
/// Return it with `CommandResult(builtin:context:)` to delegate execution and the final result to the SDK.
@_spi(ExperimentalAPI)
public struct BuiltinCommandRequest: Equatable, Sendable {
    let command: BuiltinCommandType
    let arguments: CommandArguments

    init(command: BuiltinCommandType, arguments: CommandArguments = [:]) {
        self.command = command
        self.arguments = arguments
    }
}
