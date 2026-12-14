// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/// Handles a registered command. For a direct invocation, the SDK may run the handler on dispatch
/// without a separate server acknowledgement. Side effects are not rolled back if the result
/// cannot be accepted or delivered.
@_spi(ExperimentalAPI) public typealias CommandHandler = @Sendable (CommandArguments) async -> Result<CommandResult, CommandError>
