// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@_spi(ExperimentalAPI) public struct CommandResult: Equatable, Sendable {
    // A result either supplies a payload or delegates to a built-in, never both.
    private enum Output: Equatable, Sendable {
        case attachment(CommandAttachment?)
        case builtin(BuiltinCommandRequest)
    }

    private let output: Output

    /// The completed payload, or nil for a fields-only result or a deferred built-in request.
    public var attachment: CommandAttachment? {
        guard case let .attachment(attachment) = output else { return nil }
        return attachment
    }

    /// The deferred operation, or nil when the handler supplies its result directly.
    public var builtin: BuiltinCommandRequest? {
        guard case let .builtin(request) = output else { return nil }
        return request
    }

    /// Fields to report with the successful command. Command outcome logs reserve `_result`,
    /// `_duration_ms`, and keys starting with `_command_`, `_workflow_command_`, or `_span_`.
    public let context: [String: String]

    public init(
        attachment: CommandAttachment? = nil,
        context: [String: String] = [:]
    ) {
        self.output = .attachment(attachment)
        self.context = context
    }

    /// Delegates execution and the final result to a built-in after this handler returns.
    /// The parent command fails if the built-in fails. Context fields override built-in fields.
    /// The handler and built-in have independent execution timeouts.
    ///
    /// - parameter builtin: The operation to execute after the handler returns successfully.
    /// - parameter context: Fields to combine with the built-in result.
    public init(
        builtin: BuiltinCommandRequest,
        context: [String: String] = [:]
    ) {
        self.output = .builtin(builtin)
        self.context = context
    }
}
