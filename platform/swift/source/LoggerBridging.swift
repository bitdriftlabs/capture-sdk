// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

internal import CaptureLoggerBridge
internal import CapturePassable
import Foundation

typealias InternalFields = [CapturePassable.Field]

/// An abstraction around Rust logger calls. It's main purpose is to help with dependency injection so that
/// tests do not call into Rust methods.
protocol LoggerBridging {
    var isTracingActive: Bool { get }

    func registerCommand(key: String, target: AnyObject)

    func registerBuiltinCommand(
        type: Int32, key: String, artifactType: String, timeoutMilliseconds: Int64?, target: AnyObject
    ) -> Bool

    func unregisterCommand(key: String)

    func log(
        level: LogLevel,
        message: @autoclosure () -> String,
        fields: InternalFields?,
        matchingFields: InternalFields?,
        type: Capture.Logger.LogType,
        blockingBehavior: LogBlockingBehavior,
        occurredAtOverride: Date?
    )

    func logSessionReplayScreen(fields: InternalFields, duration: TimeInterval)

    func logResourceUtilization(fields: InternalFields, duration: TimeInterval)

    func logSDKStart(fields: [CapturePassable.Field], duration: TimeInterval)

    func shouldLogAppUpdate(
        appVersion: String,
        buildNumber: String
    ) -> Bool

    func logAppUpdate(
        appVersion: String,
        buildNumber: String,
        appSizeBytes: UInt64,
        duration: TimeInterval
    )

    func logAppLaunchTTI(_ duration: TimeInterval)

    func logScreenView(screenName: String)

    func start()

    func startNewSession(sessionID: String?)

    func getSessionID() -> String

    func getDeviceID() -> String

    func getSdkStatus() -> SdkStatus

    func addField(withKey key: String, value: String)

    func updateOotbField(withKey key: String, value: String)

    func removeField(withKey key: String)

    /// Flushes logger's state to disk.
    ///
    /// - parameter blocking: Whether the method should return only after the flushing completes.
    ///                       When blocking is true and the `flushRunLoopPumping` runtime flag is
    ///                       enabled, the flush will pump the run loop to prevent blocking the
    ///                       main thread's event processing.
    func flush(blocking: Bool)

    /// Sets a feature flag exposure with a variant.
    ///
    /// - parameter name:    The name of the flag exposure to set
    /// - parameter variant: The variant of the flag exposure to set
    func setFeatureFlagExposure(withName name: String, variant: String)

    /// Notifies the logger of a memory pressure event for crash report enrichment.
    ///
    /// - parameter level: The memory pressure level.
    func notifyMemoryPressure(level: MemoryPressureLevel)

    /// Fetches the memory pressure level recorded during the previous session,
    /// or `.unknown` if no memory pressure event was recorded.
    ///
    /// - returns: The memory pressure level from the previous session.
    func previousMemoryPressureLevel() -> MemoryPressureLevel

    /// Sets an entity identifier for backend correlation with device identifier.
    /// The value is hashed for storage and the exact value is never persisted.
    ///
    /// - parameter entityID: Entity identifier.
    func setEntityID(_ entityID: String)

    func setLabel(_ key: String, value: String) -> Bool
    func removeLabel(_ key: String) -> Bool
    func replaceLabels(_ labels: [String: String]) -> Bool

    func clearEntityID()

    /// Retrieves a given runtime variable.
    ///
    /// - parameter feature: The runtime variable.
    ///
    /// - returns: The value of a runtime variable.
    func runtimeValue<T>(_ feature: RuntimeVariable<T>) -> T

    /// Handles a given error.
    ///
    /// - parameter context: Context information that  may be helpful when debugging a given error.
    /// - parameter error:   The error to report.
    func handleError(context: String, error: Error)

    /// Enables blocking shutdown operation. In practice, it makes the receiver's deinit wait for the complete
    /// shutdown of the underlying logger.
    ///
    /// For tests/profiling purposes only.
    func enableBlockingShutdown()

    /// Enables or disables sleep mode
    ///
    /// - parameter mode: the mode to use
    func setSleepMode(_ mode: SleepMode)

    /// Process pending crash reports
    ///
    /// - parameter reportProcessingSession: The report processing session type
    func processIssueReports(reportProcessingSession: ReportProcessingSession)
}
