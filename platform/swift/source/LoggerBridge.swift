// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

internal import CaptureLoggerBridge
internal import CapturePassable
import Foundation

typealias LoggerID = Int64

private let pumpRunLoop: @convention(c) () -> Void = {
    RunLoop.current.run(until: Date().addingTimeInterval(0.005))
}

/// Creates the directory we'll use for the SDK's ring buffer and other storage files,
/// and disables file protection on it to prevent the app from crashing with EXEC_BAD_ACCESS
/// when the device is locked. Failing to set the protection policy on the directory will result
/// in a nil logger.
///
/// - parameter path:            The path to be created and/or set to none protection
/// - parameter readProtection:  Reads the file protection class
/// - parameter writeProtection: Sets the file protection class
func makeDirectoryAndDisableProtection(
    at path: String,
    readProtection: (URL) throws -> URLFileProtection? = { try $0.resourceValues(forKeys: [.fileProtectionKey]).fileProtection },
    writeProtection: (URL, URLFileProtection) throws -> Void = { try ($0 as NSURL).setResourceValue($1, forKey: .fileProtectionKey) }
) throws {
    let url = URL(fileURLWithPath: path, isDirectory: true)
    let manager = FileManager.default
    if !manager.fileExists(atPath: path) {
        try manager.createDirectory(atPath: path, withIntermediateDirectories: true)
    }

    if let protection = try readProtection(url), protection != .none {
        // Remove any restrictions from to the top level folder
        try writeProtection(url, .none)
    }

    // We now check if the buffers directory has the right permission, this might not be the case
    // for cases where the app ran before we set the right permissions.
    //
    // TODO(Fz): Having the `buffers` hardcoded here is not ideal and can come and bite us in the
    // future, we should remove this once newer sdk versions are widespread.
    let buffers = url.appendingPathComponent("buffers", isDirectory: true)
    guard manager.fileExists(atPath: buffers.path) else { return }

    // Check if the buffers/ directory has the right permissions, otherwise we'll recursively
    // remove file restrictions (for legacy reasons)
    if try readProtection(buffers) != URLFileProtection.none {
        // Remove any restrictions from the top level buffers directory
        try writeProtection(buffers, .none)

        // Remove any restrictions for buffers/*
        for item in try manager.contentsOfDirectory(at: buffers, includingPropertiesForKeys: []) {
            try writeProtection(item, .none)
        }
    }
}

/// A wrapper around Rust logger ID that makes it possible to call Rust logger methods.
/// It shutdowns underlying Rust logger on release.
final class LoggerBridge: LoggerBridging {
    let loggerID: LoggerID
    private var blockingShutdown = false

    var isTracingActive: Bool {
        capture_is_tracing_active(self.loggerID)
    }

    init?(
        apiKey: String,
        bufferDirectoryPath: String,
        sessionStrategy: SessionStrategy,
        timestampProvider: CaptureLoggerBridge.TimestampProvider?,
        customFieldsProvider: CaptureLoggerBridge.CustomFieldsProvider?,
        initialOotbFields: [CapturePassable.Field],
        resourceUtilizationTarget: CaptureLoggerBridge.ResourceUtilizationTarget,
        sessionReplayTarget: CaptureLoggerBridge.SessionReplayTarget,
        eventsListenerTarget: CaptureLoggerBridge.EventsListenerTarget,
        appID: String,
        releaseVersion: String,
        buildNumber: String,
        osVersion: String,
        model: String,
        targetDomain: String,
        network: Network?,
        errorReporting: RemoteErrorReporting,
        sleepMode: SleepMode,
        initialFields: [CapturePassable.Field],
        initialLabels: [String: String]?,
        issueCallbackConfiguration: IssueCallbackConfiguration?
    ) {
        do {
            try makeDirectoryAndDisableProtection(at: bufferDirectoryPath)
        } catch {
            // To be safe we don't initialize the logger if we can't create the directory or set
            // the file protection policy.
            return nil
        }

        let sessionConfiguration = sessionStrategy.makeSessionConfiguration()
        let loggerID = capture_create_logger(
            bufferDirectoryPath,
            apiKey,
            targetDomain,
            sessionConfiguration.initialSessionID,
            sessionConfiguration.inactivityTimeout ?? -1,
            sessionConfiguration.makeSessionCallbackBridge(),
            timestampProvider,
            customFieldsProvider,
            initialOotbFields,
            resourceUtilizationTarget,
            sessionReplayTarget,
            eventsListenerTarget,
            appID,
            releaseVersion,
            buildNumber,
            osVersion,
            model,
            network,
            errorReporting,
            sleepMode == SleepMode.enabled,
            initialFields,
            initialLabels,
            issueCallbackConfiguration
        )

        if loggerID == -1 {
            return nil
        }

        self.loggerID = loggerID
    }

    deinit {
        // Blocking is needed to ensure that we do not exceed the limit of opened files while running
        // benchmarking tests.
        capture_shutdown_logger(self.loggerID, self.blockingShutdown)
    }

    // MARK: - LoggerBridging

    static func makeLogger(
        apiKey: String,
        bufferDirectoryPath: String,
        sessionStrategy: SessionStrategy,
        timestampProvider: CaptureLoggerBridge.TimestampProvider?,
        customFieldsProvider: CaptureLoggerBridge.CustomFieldsProvider?,
        initialOotbFields: [CapturePassable.Field],
        resourceUtilizationTarget: CaptureLoggerBridge.ResourceUtilizationTarget,
        sessionReplayTarget: CaptureLoggerBridge.SessionReplayTarget,
        eventsListenerTarget: CaptureLoggerBridge.EventsListenerTarget,
        appID: String,
        releaseVersion: String,
        buildNumber: String,
        osVersion: String,
        model: String,
        targetDomain: String,
        network: Network?,
        errorReporting: RemoteErrorReporting,
        sleepMode: SleepMode,
        initialFields: [CapturePassable.Field],
        initialLabels: [String: String]?,
        issueCallbackConfiguration: IssueCallbackConfiguration?
    ) -> LoggerBridging? {
        return LoggerBridge(
            apiKey: apiKey,
            bufferDirectoryPath: bufferDirectoryPath,
            sessionStrategy: sessionStrategy,
            timestampProvider: timestampProvider,
            customFieldsProvider: customFieldsProvider,
            initialOotbFields: initialOotbFields,
            resourceUtilizationTarget: resourceUtilizationTarget,
            sessionReplayTarget: sessionReplayTarget,
            eventsListenerTarget: eventsListenerTarget,
            appID: appID,
            releaseVersion: releaseVersion,
            buildNumber: buildNumber,
            osVersion: osVersion,
            model: model,
            targetDomain: targetDomain,
            network: network,
            errorReporting: errorReporting,
            sleepMode: sleepMode,
            initialFields: initialFields,
            initialLabels: initialLabels,
            issueCallbackConfiguration: issueCallbackConfiguration
        )
    }

    func start() {
        capture_start_logger(self.loggerID)
    }

    func registerCommand(key: String, target: AnyObject) {
        capture_register_command(self.loggerID, key, target)
    }

    func registerBuiltinCommand(
        type: Int32, key: String, artifactType: String, timeoutMilliseconds: Int64?, target: AnyObject
    ) -> Bool {
        capture_register_builtin_command(self.loggerID, type, key, artifactType, timeoutMilliseconds ?? 0, target)
    }

    func unregisterCommand(key: String) {
        capture_unregister_command(self.loggerID, key)
    }

    func log(
        level: LogLevel,
        message: @autoclosure () -> String,
        fields: [CapturePassable.Field]?,
        matchingFields: [CapturePassable.Field]?,
        type: Capture.Logger.LogType,
        blockingBehavior: LogBlockingBehavior,
        occurredAtOverride: Date?
    ) {
        capture_write_log(
            self.loggerID,
            level.rawValue,
            type.rawValue,
            message(),
            fields,
            matchingFields,
            occurredAtOverride.map { Int64($0.timeIntervalSince1970 * 1_000) } ?? 0
        )
        if case .blocking = blockingBehavior {
            self.flush(blocking: true)
        }
    }

    func logSessionReplayScreen(fields: [CapturePassable.Field], duration: TimeInterval) {
        capture_write_session_replay_screen_log(self.loggerID, fields, duration)
    }

    func logResourceUtilization(fields: [CapturePassable.Field], duration: TimeInterval) {
        capture_write_resource_utilization_log(self.loggerID, fields, duration)
    }

    func logSDKStart(fields: [CapturePassable.Field], duration: TimeInterval) {
        capture_write_sdk_start_log(self.loggerID, fields, duration)
    }

    func shouldLogAppUpdate(
        appVersion: String,
        buildNumber: String
    ) -> Bool {
        return capture_should_write_app_update_log(self.loggerID, appVersion, buildNumber)
    }

    func logAppUpdate(
        appVersion: String,
        buildNumber: String,
        appSizeBytes: UInt64,
        duration: TimeInterval
    ) {
        capture_write_app_update_log(self.loggerID, appVersion, buildNumber, appSizeBytes, duration)
    }

    func logAppLaunchTTI(_ duration: TimeInterval) {
        capture_write_app_launch_tti_log(self.loggerID, duration)
    }

    func logScreenView(screenName: String) {
        capture_write_screen_view_log(self.loggerID, screenName)
    }

    func startNewSession(sessionID: String?) {
        capture_start_new_session(self.loggerID, sessionID)
    }

    func getSessionID() -> String {
        capture_get_session_id(self.loggerID)
    }

    func getDeviceID() -> String {
        capture_get_device_id(self.loggerID)
    }

    func getSdkStatus() -> SdkStatus {
        let ffi = capture_get_sdk_status(self.loggerID)
        return SdkStatus.from(ffi: ffi)
    }

    func addField(withKey key: String, value: String) {
        capture_add_log_field(self.loggerID, key, value)
    }

    func updateOotbField(withKey key: String, value: String) {
        capture_update_ootb_log_field(self.loggerID, key, value)
    }

    func removeField(withKey key: String) {
        capture_remove_log_field(self.loggerID, key)
    }

    func flush(blocking: Bool) {
        if blocking && runtimeValue(.flushRunLoopPumping) {
            capture_flush(self.loggerID, true, pumpRunLoop)
        } else {
            capture_flush(self.loggerID, blocking, nil)
        }
    }

    func setFeatureFlagExposure(withName flag: String, variant: String) {
        capture_set_feature_flag_exposure(self.loggerID, flag, variant)
    }

    func notifyMemoryPressure(level: MemoryPressureLevel) {
        capture_notify_memory_pressure(self.loggerID, level.rawValue)
    }

    func previousMemoryPressureLevel() -> MemoryPressureLevel {
        MemoryPressureLevel(rawValue: capture_get_previous_memory_pressure_level(self.loggerID)) ?? .unknown
    }

    func setEntityID(_ entityID: String) {
        capture_set_entity_id(self.loggerID, entityID)
    }

    func setLabel(_ key: String, value: String) -> Bool {
        capture_set_label(self.loggerID, key, value)
    }

    func removeLabel(_ key: String) -> Bool {
        capture_remove_label(self.loggerID, key)
    }

    func replaceLabels(_ labels: [String: String]) -> Bool {
        capture_replace_labels(self.loggerID, labels)
    }

    func clearEntityID() {
        capture_clear_entity_id(self.loggerID)
    }

    func runtimeValue<T: RuntimeValue>(_ variable: RuntimeVariable<T>) -> T {
        return variable.load(loggerID: self.loggerID)
    }

    func handleError(context: String, error: Error) {
        capture_report_error(
            "swift layer: \(context): \(String(describing: error)); \(error.localizedDescription)"
        )
    }

    func enableBlockingShutdown() {
        self.blockingShutdown = true
    }

    func setSleepMode(_ mode: SleepMode) {
        capture_set_sleep_mode(self.loggerID, mode == .enabled)
    }

    func processIssueReports(reportProcessingSession: ReportProcessingSession) {
        capture_process_issue_reports(self.loggerID, reportProcessingSession.rawValue)
    }
}
