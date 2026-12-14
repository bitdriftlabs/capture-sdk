// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@testable import Capture
import CaptureLoggerBridge
import Foundation
import XCTest

public final class MockLoggerBridging {
    public struct OotbFieldUpdate {
        public let key: String
        public let value: String
    }

    public struct HandledError {
        public let context: String
        public let error: Error
    }

    public struct Log {
        public let level: LogLevel
        public let message: String
        public let fields: InternalFields?
        public let matchingFields: InternalFields?
        public let type: Capture.Logger.LogType
        public let blockingBehavior: LogBlockingBehavior
        public let occurredAtOverride: Date?
    }

    public private(set) var mockedRuntimeVariables = [String: Any]()

    public private(set) var underlyingLogs = Atomic([Log]())
    public var logs: [Log] {
        return self.underlyingLogs.load()
    }

    public private(set) var startLog: Atomic<([Field], TimeInterval)?> = Atomic(nil)

    public private(set) var errors: [HandledError] = []

    public private(set) var sleepMode: SleepMode = .disabled

    public private(set) var setEntityIDs = [String]()

    public private(set) var clearEntityIDCallCount = 0

    public private(set) var ootbFieldUpdates = [OotbFieldUpdate]()

    public private(set) var commandRegistrationEvents = [String]()
    public private(set) var builtinRegistrationAttempts = [Int32]()
    public private(set) var builtinRegistrationTimeouts = [Int32: Int64]()
    public var rejectedBuiltinTypes = Set<Int32>()

    public var shouldLogAppUpdateEvent = false

    public var tracingActive = true

    public var logAppUpdateExpectation: XCTestExpectation?

    public init() {}

    public func mockRuntimeVariable<T: RuntimeValue>(_ variable: RuntimeVariable<T>, with value: T) {
        let values = [variable.name: value]
        self.mockedRuntimeVariables.mergeOverwritingConflictingKeys(values)
    }
}

extension MockLoggerBridging: LoggerBridging {
    public var isTracingActive: Bool { self.tracingActive }

    public func registerCommand(key: String, target _: AnyObject) {
        self.commandRegistrationEvents.append("register:\(key)")
    }

    public func unregisterCommand(key _: String) {}

    public func registerBuiltinCommand(
        type: Int32, key _: String, artifactType _: String, timeoutMilliseconds: Int64?, target _: AnyObject
    ) -> Bool {
        builtinRegistrationAttempts.append(type)
        builtinRegistrationTimeouts[type] = timeoutMilliseconds ?? 0
        return !rejectedBuiltinTypes.contains(type)
    }

    public func start() {
        self.commandRegistrationEvents.append("start")
    }

    public func getSessionID() -> String { "foo" }

    public func startNewSession(sessionID _: String?) {}

    public func getDeviceID() -> String { "deviceID" }

    public func getSdkStatus() -> SdkStatus {
        SdkStatus(initializationState: .notStarted, lastHandshakeTime: nil, lastConfigDeliveryTime: nil)
    }

    public func log(
        level: LogLevel,
        message: @autoclosure () -> String,
        fields: InternalFields?,
        matchingFields: InternalFields?,
        type: Capture.Logger.LogType,
        blockingBehavior: LogBlockingBehavior,
        occurredAtOverride: Date?
    ) {
        self.underlyingLogs.update {
            $0.append(
                Log(
                    level: level,
                    message: message(),
                    fields: fields,
                    matchingFields: matchingFields,
                    type: type,
                    blockingBehavior: blockingBehavior,
                    occurredAtOverride: occurredAtOverride
                )
            )
        }
    }

    public func logSessionReplayScreen(fields _: [Field], duration _: TimeInterval) {}

    public func logResourceUtilization(fields _: [Field], duration _: TimeInterval) {}

    public func logSDKStart(fields: [Field], duration: TimeInterval) {
        startLog.update({ log in log = (fields, duration) })
    }

    public func shouldLogAppUpdate(appVersion _: String, buildNumber _: String) -> Bool {
        self.shouldLogAppUpdateEvent
    }

    public func logAppUpdate(
        appVersion _: String,
        buildNumber _: String,
        appSizeBytes _: UInt64,
        duration _: TimeInterval
    ) {
        self.logAppUpdateExpectation?.fulfill()
    }

    public func logAppLaunchTTI(_: TimeInterval) {}

    public func logScreenView(screenName _: String) {}

    public func addField(withKey _: String, value _: String) {}

    public func updateOotbField(withKey key: String, value: String) {
        self.ootbFieldUpdates.append(OotbFieldUpdate(key: key, value: value))
    }

    public func removeField(withKey _: String) {}

    public func flush(blocking _: Bool) {}

    public func runtimeValue<T: RuntimeValue>(_ variable: RuntimeVariable<T>) -> T {
        if let value = self.mockedRuntimeVariables[variable.name] {
            // swiftlint:disable:next force_cast
            value as! T
        } else {
            variable.defaultValue
        }
    }

    public func handleError(context: String, error: Error) {
        self.errors.append(HandledError(context: context, error: error))
    }

    public func enableBlockingShutdown() {}

    public func setSleepMode(_ mode: Capture.SleepMode) {
        sleepMode = mode
    }

    public func processIssueReports(reportProcessingSession: ReportProcessingSession) {}

    public func setFeatureFlagExposure(withName flag: String, variant: String) {}

    public func setEntityID(_ entityID: String) {
        self.setEntityIDs.append(entityID)
    }

    public func setLabel(_ key: String, value: String) -> Bool { false }
    public func removeLabel(_ key: String) -> Bool { false }
    public func replaceLabels(_ labels: [String: String]) -> Bool { false }

    public func clearEntityID() {
        self.clearEntityIDCallCount += 1
    }

    public func notifyMemoryPressure(level: MemoryPressureLevel) {}

    public func previousMemoryPressureLevel() -> MemoryPressureLevel { .unknown }
}
