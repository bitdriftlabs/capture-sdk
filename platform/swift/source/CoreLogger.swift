// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

internal import CaptureLoggerBridge
import Foundation

/// A layer of abstraction used as a thin wrapper around Rust logger bridge. It introduces easy-to-use
/// logging methods.
final class CoreLogger {
    private let underlyingLogger: LoggerBridging

    var isTracingActive: Bool {
        self.underlyingLogger.isTracingActive
    }

    /// Initializes a new instance of the logger using provided Rust Logger bridging logger creation closure.
    /// It breaks-down Rust logger initialization process into two separate stages:
    /// initialization and the actual start of the logger. This separation helps us to avoid data race
    /// condition in the Swift layer.
    ///
    /// - parameter logger: The logger.
    init(logger: LoggerBridging) {
        self.underlyingLogger = logger
    }

    func start() {
        self.underlyingLogger.start()
    }
}

extension CoreLogger: CoreLogging {
    func registerBuiltinCommand(
        type: Int32, key: String, artifactType: String, timeoutMilliseconds: Int64?, target: AnyObject
    ) -> Bool {
        self.underlyingLogger.registerBuiltinCommand(
            type: type, key: key, artifactType: artifactType, timeoutMilliseconds: timeoutMilliseconds, target: target
        )
    }

    func registerCommand(key: String, target: AnyObject) {
        self.underlyingLogger.registerCommand(key: key, target: target)
    }

    func unregisterCommand(key: String) {
        self.underlyingLogger.unregisterCommand(key: key)
    }

    func log(
        level: LogLevel,
        message: @autoclosure () -> String,
        file: String? = nil,
        line: Int? = nil,
        function: String? = nil,
        fields: Fields? = nil,
        matchingFields: Fields? = nil,
        error: Error? = nil,
        type: Capture.Logger.LogType,
        blockingBehavior: LogBlockingBehavior = .nonBlocking,
        occurredAtOverride: Date? = nil
    )
    {
        if type == .internalsdk && !self.runtimeValue(.internalLogs) {
            return
        }

        var fields = fields ?? [:]

        if let error {
            fields.mergeOverwritingConflictingKeys(error.toFields())
        }

        if let line {
            fields["_line"] = String(line)
        }

        if let file {
            fields["_file"] = file
        }

        if let function {
            fields["_function"] = function
        }

        let fieldsOrNil: InternalFields? = if fields.isEmpty {
            nil
        } else {
            self.convertFields(fields: fields)
        }

        self.underlyingLogger.log(
            level: level,
            message: message(),
            fields: fieldsOrNil,
            matchingFields: matchingFields.flatMap(self.convertFields),
            type: type,
            blockingBehavior: blockingBehavior,
            occurredAtOverride: occurredAtOverride
        )
    }

    func logSessionReplayScreen(screen: SessionReplayCapture, duration: TimeInterval) {
        self.underlyingLogger.logSessionReplayScreen(
            fields: self.convertFields(fields: ["screen": screen]),
            duration: duration
        )
    }

    func logResourceUtilization(fields: Fields, duration: TimeInterval) {
        self.underlyingLogger.logResourceUtilization(
            fields: self.convertFields(fields: fields),
            duration: duration
        )
    }

    func logSDKStart(fields: Fields, duration: TimeInterval) {
        self.underlyingLogger.logSDKStart(
            fields: self.convertFields(fields: fields),
            duration: duration
        )
    }

    func shouldLogAppUpdate(appVersion: String, buildNumber: String) -> Bool {
        return self.underlyingLogger.shouldLogAppUpdate(appVersion: appVersion, buildNumber: buildNumber)
    }

    func logAppUpdate(
        appVersion: String,
        buildNumber: String,
        appSizeBytes: UInt64,
        duration: TimeInterval
    )
    {
        self.underlyingLogger.logAppUpdate(
            appVersion: appVersion,
            buildNumber: buildNumber,
            appSizeBytes: appSizeBytes,
            duration: duration
        )
    }

    func logAppLaunchTTI(_ duration: TimeInterval) {
        self.underlyingLogger.logAppLaunchTTI(duration)
    }

    func logScreenView(screenName: String) {
        self.underlyingLogger.logScreenView(screenName: screenName)
    }

    func startNewSession(sessionID: String?) {
        self.underlyingLogger.startNewSession(sessionID: sessionID)
    }

    func getSessionID() -> String {
        self.underlyingLogger.getSessionID()
    }

    func getDeviceID() -> String {
        self.underlyingLogger.getDeviceID()
    }

    func getSdkStatus() -> SdkStatus {
        self.underlyingLogger.getSdkStatus()
    }

    func addField(withKey key: String, value: String) {
        self.underlyingLogger.addField(withKey: key, value: value)
    }

    func updateOotbField(withKey key: String, value: String) {
        self.underlyingLogger.updateOotbField(withKey: key, value: value)
    }

    func removeField(withKey key: String) {
        self.underlyingLogger.removeField(withKey: key)
    }

    func flush(blocking: Bool) {
        self.underlyingLogger.flush(blocking: blocking)
    }

    func setFeatureFlagExposure(withName name: String, variant: String) {
        self.underlyingLogger.setFeatureFlagExposure(withName: name, variant: variant)
    }

    func notifyMemoryPressure(level: MemoryPressureLevel) {
        self.underlyingLogger.notifyMemoryPressure(level: level)
    }

    func previousMemoryPressureLevel() -> MemoryPressureLevel {
        self.underlyingLogger.previousMemoryPressureLevel()
    }

    func setEntityID(_ entityID: String) {
        self.underlyingLogger.setEntityID(entityID)
    }

    func setLabel(_ key: String, value: String) -> Bool {
        self.underlyingLogger.setLabel(key, value: value)
    }

    func removeLabel(_ key: String) -> Bool {
        self.underlyingLogger.removeLabel(key)
    }

    func replaceLabels(_ labels: [String: String]) -> Bool {
        self.underlyingLogger.replaceLabels(labels)
    }

    func clearEntityID() {
        self.underlyingLogger.clearEntityID()
    }

    func runtimeValue<T: RuntimeValue>(_ variable: RuntimeVariable<T>) -> T {
        self.underlyingLogger.runtimeValue(variable)
    }

    func handleError(context: String, error: Error) {
        self.underlyingLogger.handleError(context: context, error: error)
    }

    func enableBlockingShutdown() {
        self.underlyingLogger.enableBlockingShutdown()
    }

    func setSleepMode(_ mode: SleepMode) {
        self.underlyingLogger.setSleepMode(mode)
    }

    func processIssueReports(reportProcessingSession: ReportProcessingSession) {
        self.underlyingLogger.processIssueReports(reportProcessingSession: reportProcessingSession)
    }

    private func convertFields(fields: Fields) -> [CapturePassable.Field] {
        fields.compactMap { fieldKeyValue in
            do {
                return try Field.make(keyValue: fieldKeyValue)
            } catch let error {
                self.handleError(
                    context: "write_log: failed to encode field",
                    error: FieldEncodingError(key: fieldKeyValue.key, error: error)
                )
                return nil
            }
        }
    }
}

private struct FieldEncodingError: Error {
    let key: String
    let error: Error
}

extension FieldEncodingError: CustomStringConvertible {
    var description: String {
        // swiftlint:disable:next line_length
        return "failed to encode field with \"\(self.key)\" key: \(self.error.localizedDescription) \(String(describing: self.error))"
    }
}
