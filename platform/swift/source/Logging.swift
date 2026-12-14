// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import Foundation

/// A Capture SDK logger interface.
public protocol Logging {
    /// Retrieves the session ID.
    var sessionID: String { get }

    /// Retrieves the session URL.
    var sessionURL: String { get }

    /// Initializes a new session with an SDK-created ID within the currently configured logger.
    func startNewSession()

    /// Initializes a new session with an optional app-provided ID within the currently configured
    /// logger.
    ///
    /// - parameter sessionID: The optional non-empty ID for the new session.
    func startNewSession(sessionID: String?)

    /// A canonical identifier for a device that remains consistent as long as an application
    /// is not reinstalled.
    ///
    /// The value of this property is different for apps from the same vendor running on
    /// the same device.
    var deviceID: String { get }

    /// Whether workflow-controlled tracing is currently active for this session.
    var isTracingActive: Bool { get }

    /// Returns a point-in-time snapshot of the SDK's operational status.
    ///
    /// - returns: The current SDK status.
    func getSdkStatus() -> SdkStatus

    /// Logs a message at a specified level to the default logger instance.
    ///
    /// - parameter level:    The severity of the log.
    /// - parameter message:  The message to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    /// - parameter fields:   The extra fields to send with the log.
    /// - parameter error:    The error to log.
    func log(
        level: LogLevel,
        message: @autoclosure () -> String,
        file: String?,
        line: Int?,
        function: String?,
        fields: Fields?,
        error: Error?
    )

    /// Logs information about a network request.
    ///
    /// - parameter request:  The request to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    func log(
        _ request: HTTPRequestInfo,
        file: String?,
        line: Int?,
        function: String?
    )

    /// Logs information about a network response.
    ///
    /// - parameter response: The response to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    func log(
        _ response: HTTPResponseInfo,
        file: String?,
        line: Int?,
        function: String?
    )

    /// Adds a field to all logs emitted by the logger from this point forward.
    /// If a field with a given key has already been registered with the logger, its value is
    /// replaced with the new one.
    ///
    /// Fields added with this method take precedence over fields provided by registered `FieldProvider`s
    /// and are overwritten by fields provided with custom logs.
    ///
    /// - parameter key:   The name of the field to add.
    /// - parameter value: The value of the field to add.
    func addField(withKey key: String, value: FieldValue)

    /// Removes a field with a given key. This operation has no effect if a field with the given key
    /// is not registered with the logger.
    ///
    /// - parameter key: The name of the field to remove.
    func removeField(withKey key: String)

    /// Records a feature flag exposure with a variant. Use this method to track when
    /// a user is exposed to a specific feature flag variant in your application. The exposure
    /// is recorded with a timestamp and tracked for the duration of the process.
    ///
    /// - parameter name:    The name of the flag being exposed
    /// - parameter variant: The variant of the flag being exposed
    func setFeatureFlagExposure(withName name: String, variant: String)

    /// Records a feature flag exposure with a boolean variant. Use this method to track when
    /// a user is exposed to a specific feature flag variant in your application. The exposure
    /// is recorded with a timestamp and tracked for the duration of the process.
    ///
    /// - parameter name:    The name of the flag being exposed
    /// - parameter variant: The boolean variant of the flag being exposed
    func setFeatureFlagExposure(withName name: String, variant: Bool)

    /// Sets an entity identifier for backend correlation with device identifier.
    /// The value is hashed for storage and the exact value is never persisted.
    ///
    /// - parameter entityID: Entity identifier.
    func setEntityID(_ entityID: String)

    /// Sets a connection label.
    ///
    /// - parameter key:   Label key.
    /// - parameter value: Label value.
    ///
    /// - returns: Whether the SDK accepted the change locally, not saved or applied it.
    func setLabel(_ key: String, value: String) -> Bool

    /// Removes a connection label.
    ///
    /// - parameter key: Label key.
    ///
    /// - returns: Whether the SDK accepted the change locally.
    func removeLabel(_ key: String) -> Bool

    /// Replaces all connection labels.
    ///
    /// - parameter labels: New labels. An empty dictionary clears them.
    ///
    /// - returns: Whether the SDK accepted the change locally.
    func replaceLabels(_ labels: [String: String]) -> Bool

    /// Clears the current entity identifier used for backend correlation with device identifier.
    func clearEntityID()

    /// Creates a temporary device code that can be fed into bitdrift `bd` CLI tools to stream logs from a
    /// given device in real-time fashion. The creation of the device code requires communication with
    /// the bitdrift remote service.
    ///
    /// - parameter completion: The closure that is called when the operation is complete. Called on the
    ///                         main queue.
    func createTemporaryDeviceCode(completion: @escaping (Result<String, Error>) -> Void)

    /// Starts debug operations if needed. This is typically called once during app launch and will
    /// start debug operations (such as creating a device code) if the heuristics indicate that the app is
    /// running in a debug-like environment.
    func startDebugOperationsAsNeeded()

    // MARK: - Predefined logs

    /// Writes an app launch TTI log event. This event should be logged only once per Logger configuration.
    /// Consecutive calls have no effect.
    ///
    /// - parameter duration: The time between a user's intent to launch the app and when the app becomes
    ///                       interactive. Calls with a negative duration are ignored.
    func logAppLaunchTTI(_ duration: TimeInterval)

    /// Logs a screen view event.
    ///
    /// - parameter screenName: The name of the screen.
    func logScreenView(screenName: String)

    // MARK: - Sleep mode

    /// Sets the operation mode of the logger, where activating sleep mode
    /// reduces activity to a minimal level
    ///
    /// - parameter mode: the mode to use
    func setSleepMode(_ mode: SleepMode)

    // MARK: - Spans

    /// Signals that an operation has started at this point in time. Each operation consists of start and
    /// end event logs. The start event is emitted immediately upon calling the `startSpan(...)` method,
    /// while the corresponding end event is emitted when the `end(...)` method is called on the `Span`
    /// returned from the method. Refer to `Span` for more details.
    ///
    /// - parameter name:              The name of the operation.
    /// - parameter level:             The severity of the log to use when emitting logs for the operation.
    /// - parameter file:              The unique file identifier that has the form module/file.
    /// - parameter line:              The line number where the log is emitted.
    /// - parameter function:          The name of the function from which the log is emitted.
    /// - parameter fields:            The extra fields to send as part of start and end logs for the
    ///                                operation.
    /// - parameter startTimeInterval: An optional custom start time in milliseconds since the Unix epoch.
    ///                                This can be
    ///                                used to override the default start time of the span. If provided, it
    ///                                needs
    ///                                to be used in combination with an `endTimeMs`. Providing one and not
    ///                                the other is
    ///                                considered an error and in that scenario, the default clock will be
    ///                                used instead.
    /// - parameter parentSpanID:      An optional ID of the parent span, used to build span hierarchies. A
    ///                                span without a
    ///                                parentSpanID is considered a root span.
    ///
    /// - returns: A span that can be used to signal the end of the operation if the Capture SDK has been
    ///            configured.
    func startSpan(
        name: String, level: LogLevel, file: String?, line: Int?, function: String?,
        fields: Fields?, startTimeInterval: TimeInterval?, parentSpanID: UUID?
    ) -> Span
}

/// Internal span creation support for integrations that receive a span ID from another runtime.
protocol InternalSpanIDLogging: Logging {
    func startSpan(
        name: String, level: LogLevel, file: String?, line: Int?, function: String?,
        fields: Fields?, startTimeInterval: TimeInterval?, parentSpanID: UUID?, spanID: UUID
    ) -> Span
}

extension Logging {
    /// Logs a message at a specified level to the default logger instance. Provides default values for
    /// `file`, `line`, and `function` parameters.
    ///
    /// - parameter level:    The severity of the log.
    /// - parameter message:  The message to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    /// - parameter fields:   The extra fields to send with the log.
    /// - parameter error:    The error to log.
    func log(
        level: LogLevel,
        message: @autoclosure () -> String,
        file: String? = #file,
        line: Int? = #line,
        function: String? = #function,
        fields: Fields? = nil,
        error: Error? = nil
    ) {
        self.log(
            level: level,
            message: message(),
            file: file,
            line: line,
            function: function,
            fields: fields,
            error: error
        )
    }

    /// Logs a trace level message to the default logger instance.
    ///
    /// - parameter message:  The message to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    /// - parameter fields:   The extra fields to send with the log.
    /// - parameter error:    The error to log.
    public func logTrace(
        _ message: @autoclosure () -> String,
        file: String? = #file,
        line: Int? = #line,
        function: String? = #function,
        fields: Fields? = nil,
        error: Error? = nil
    ) {
        self.log(
            level: .trace,
            message: message(),
            file: file,
            line: line,
            function: function,
            fields: fields,
            error: error
        )
    }

    /// Logs a debug level message to the default logger instance.
    ///
    /// - parameter message:  The message to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    /// - parameter fields:   The extra fields to send with the log.
    /// - parameter error:    The error to log.
    public func logDebug(
        _ message: @autoclosure () -> String,
        file: String? = #file,
        line: Int? = #line,
        function: String? = #function,
        fields: Fields? = nil,
        error: Error? = nil
    ) {
        self.log(
            level: .debug,
            message: message(),
            file: file,
            line: line,
            function: function,
            fields: fields,
            error: error
        )
    }

    /// Logs an info level message to the default logger instance.
    ///
    /// - parameter message:  The message to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    /// - parameter fields:   The extra fields to send with the log.
    /// - parameter error:    The error to log.
    public func logInfo(
        _ message: @autoclosure () -> String,
        file: String? = #file,
        line: Int? = #line,
        function: String? = #function,
        fields: Fields? = nil,
        error: Error? = nil
    ) {
        self.log(
            level: .info,
            message: message(),
            file: file,
            line: line,
            function: function,
            fields: fields,
            error: error
        )
    }

    /// Logs a warning level message to the default logger instance.
    ///
    /// - parameter message:  The message to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    /// - parameter fields:   The extra fields to send with the log.
    /// - parameter error:    The error to log.
    public func logWarning(
        _ message: @autoclosure () -> String,
        file: String? = #file,
        line: Int? = #line,
        function: String? = #function,
        fields: Fields? = nil,
        error: Error? = nil
    ) {
        self.log(
            level: .warning,
            message: message(),
            file: file,
            line: line,
            function: function,
            fields: fields,
            error: error
        )
    }

    /// Logs an error level message to the default logger instance.
    ///
    /// - parameter message:  The message to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    /// - parameter fields:   The extra fields to send with the log.
    /// - parameter error:    The error to log.
    public func logError(
        _ message: @autoclosure () -> String,
        file: String? = #file,
        line: Int? = #line,
        function: String? = #function,
        fields: Fields? = nil,
        error: Error? = nil
    ) {
        self.log(
            level: .error,
            message: message(),
            file: file,
            line: line,
            function: function,
            fields: fields,
            error: error
        )
    }

    /// Logs a critical level message to the default logger instance.
    ///
    /// - parameter message:  The message to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number where the log is emitted.
    /// - parameter function: The name of the function from which the log is emitted.
    /// - parameter fields:   The extra fields to send with the log.
    /// - parameter error:    The error to log.
    public func logCritical(
        _ message: @autoclosure () -> String,
        file: String? = #file,
        line: Int? = #line,
        function: String? = #function,
        fields: Fields? = nil,
        error: Error? = nil
    ) {
        self.log(
            level: .critical,
            message: message(),
            file: file,
            line: line,
            function: function,
            fields: fields,
            error: error
        )
    }

    /// Logs information about a network request. Provides default values for
    /// `file`, `line`, and `function` parameters.
    ///
    /// - parameter request:  The request to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number on which the log is emitted.
    /// - parameter function: The name of the declaration from within which the log is emitted.
    public func log(
        _ request: HTTPRequestInfo,
        file: String? = #file,
        line: Int? = #line,
        function: String? = #function
    ) {
        self.log(request, file: file, line: line, function: function)
    }

    /// Logs information about a network response. Provides default values for
    /// `file`, `line`, and `function` parameters.
    ///
    /// - parameter response: The response to log.
    /// - parameter file:     The unique file identifier that has the form module/file.
    /// - parameter line:     The line number on which the log is emitted.
    /// - parameter function: The name of the declaration from within which the log is emitted.
    public func log(
        _ response: HTTPResponseInfo,
        file: String? = #file,
        line: Int? = #line,
        function: String? = #function
    ) {
        self.log(response, file: file, line: line, function: function)
    }

    /// Starts debug operations if needed. This is typically called once during app launch and will
    /// start debug operations (such as creating a device code) if the heuristics indicate that the app is
    /// running in a debug-like environment.
    ///
    /// This implementation does nothing and can be overridden by conforming types.
    public func startDebugOperationsAsNeeded() {}
}

public extension Logging {
    func setLabel(_ key: String, value: String) -> Bool { false }
    func removeLabel(_ key: String) -> Bool { false }
    func replaceLabels(_ labels: [String: String]) -> Bool { false }

    /// Clears all connection labels.
    ///
    /// - returns: Whether the SDK accepted the change locally.
    func clearLabels() -> Bool { self.replaceLabels([:]) }
}
