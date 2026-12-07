// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@_spi(ExperimentalAPI) @testable import Capture
import CaptureMocks
import CapturePassable
import Foundation
import XCTest

final class LoggerTests: XCTestCase {
    private var mockCoreLogging: MockCoreLogging!

    func testPropertiesReturnsCorrectValues() throws {
        let logger = try Logger.testLogger(withAPIKey: "test_api_key")

        XCTAssertEqual(36, logger.sessionID.count)
        XCTAssertEqual(36, logger.deviceID.count)
    }

    // Basic test to ensure we can create a logger and call log.
    func testLogger() throws {
        let logger = try Logger.testLogger(withAPIKey: "test_api_key")

        logger.log(level: .debug, message: "test with fields", fields: ["hello": "world"], type: .normal)
        logger.log(level: .debug, message: "test nil fields", fields: nil, type: .normal)
        logger.log(level: .debug, message: "test no fields", type: .normal)
    }

    func testInitialCommandsKeepTheLastDuplicateAndRegisterBeforeStartingTheBridge() async throws {
        let bridge = MockLoggerBridging()
        let logger = try Logger.testLogger(
            commands: [
                Command(key: "sample_command") { _ in .success(CommandResult(context: ["source": "first"])) },
                Command(key: "sample_command") { _ in .success(CommandResult(context: ["source": "second"])) },
            ],
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )

        XCTAssertEqual(
            bridge.commandRegistrationEvents,
            ["register:sample_command", "register:ios_stack_snapshot", "register:ios_stack_profile", "start"]
        )
        let result = await logger.executeCommand(key: "sample_command", arguments: [:])
        let commandResult = try result.get()
        XCTAssertEqual(commandResult.context["source"], "second")
        XCTAssertEqual(commandDuplicateKeys(from: bridge), "sample_command")

        withExtendedLifetime(logger) {}
    }

    private func commandDuplicateKeys(from bridge: MockLoggerBridging) -> String? {
        bridge.startLog.load()?.0.first(where: { $0.key == "_duplicated_commands" })?.data as? String
    }

    func testBuiltinRegistrationFailureDoesNotPreventLoggerStartup() async throws {
        let bridge = MockLoggerBridging()
        bridge.rejectedBuiltinTypes = [BuiltinCommandType.takeScreenshot.rawValue]
        let logger = try Logger.testLogger(
            commands: [Command(key: "app") { _ in .success(CommandResult()) }],
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )

        XCTAssertEqual(bridge.builtinRegistrationAttempts, [
            BuiltinCommandType.takeScreenshot.rawValue,
            BuiltinCommandType.stackSamplingTrace.rawValue,
            BuiltinCommandType.memoryDump.rawValue,
            BuiltinCommandType.userSettingsClear.rawValue,
            BuiltinCommandType.userSettingsGet.rawValue,
            BuiltinCommandType.userSettingsRemove.rawValue,
            BuiltinCommandType.userSettingsSet.rawValue,
            BuiltinCommandType.fileClear.rawValue,
            BuiltinCommandType.fileDelete.rawValue,
            BuiltinCommandType.fileList.rawValue,
            BuiltinCommandType.fileSize.rawValue,
        ])
        XCTAssertEqual(bridge.commandRegistrationEvents, ["register:app", "register:ios_stack_snapshot", "register:ios_stack_profile", "start"])
        XCTAssertEqual(
            bridge.startLog.load()?.0.first(where: { $0.key == "_failed_builtin_commands" })?.data as? String,
            BuiltinCommandType.takeScreenshot.key
        )
        let result = await logger.executeCommand(key: "app", arguments: [:])
        _ = try result.get()
        withExtendedLifetime(logger) {}
    }

    func testSelectedBuiltinsAreNotRegisteredOrReportedAsFailures() async throws {
        let bridge = MockLoggerBridging()
        bridge.rejectedBuiltinTypes = [BuiltinCommandType.takeScreenshot.rawValue, BuiltinCommandType.fileSize.rawValue]
        var configuration = Configuration.testConfiguration
        configuration.disabledBuiltinCommands = [.takeScreenshot, .fileDelete, .dumpDeviceBuffer, .heapProfileTrace, .systemTrace]
        let logger = try Logger.testLogger(
            configuration: configuration,
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )

        let disabledTypes = Set(configuration.disabledBuiltinCommands.map(\.rawValue))
        XCTAssertTrue(Set(bridge.builtinRegistrationAttempts).isDisjoint(with: disabledTypes))
        XCTAssertTrue(bridge.builtinRegistrationAttempts.contains(BuiltinCommandType.fileSize.rawValue))
        XCTAssertEqual(
            bridge.startLog.load()?.0.first(where: { $0.key == "_failed_builtin_commands" })?.data as? String,
            BuiltinCommandType.fileSize.key
        )
        let result = await logger.commandRegistry.execute(
            key: BuiltinCommandType.takeScreenshot.key,
            arguments: [:],
            builtinType: BuiltinCommandType.takeScreenshot.rawValue
        )
        guard case let .failure(error) = result else {
            return XCTFail("Expected the disabled built-in to be absent from the registry")
        }
        XCTAssertEqual(error, .notFound)
        withExtendedLifetime(logger) {}
    }

    func testDisablingAllPlatformBuiltinsStillRegistersCustomCommands() async throws {
        let bridge = MockLoggerBridging()
        var configuration = Configuration.testConfiguration
        configuration.disabledBuiltinCommands = Set(BuiltinCommandType.allCases)
        let screenshotKey = BuiltinCommandType.takeScreenshot.key
        let logger = try Logger.testLogger(
            commands: [Command(key: screenshotKey) { _ in .success(CommandResult()) }],
            configuration: configuration,
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )

        XCTAssertTrue(bridge.builtinRegistrationAttempts.isEmpty)
        XCTAssertEqual(bridge.commandRegistrationEvents, ["register:take_screenshot", "register:ios_stack_snapshot", "register:ios_stack_profile", "start"])
        XCTAssertNil(bridge.startLog.load()?.0.first(where: { $0.key == "_failed_builtin_commands" }))
        _ = try await logger.executeCommand(key: screenshotKey, arguments: [:]).get()
        withExtendedLifetime(logger) {}
    }

    func testObjectiveCConfigurationCanDisableBuiltinCommands() {
        let configuration = CAPConfiguration(enableFatalIssueReporting: false, enableURLSessionIntegration: false)
        XCTAssertTrue(configuration.underlyingConfig.disabledBuiltinCommands.isEmpty)

        configuration.disableBuiltinCommand(.takeScreenshot)
        configuration.disableBuiltinCommand(.fileDelete)
        configuration.disableBuiltinCommand(.takeScreenshot)

        XCTAssertEqual(configuration.underlyingConfig.disabledBuiltinCommands, [.takeScreenshot, .fileDelete])
    }

    func testRegisteringCommandBeforeLoggerStartsReturnsNil() async {
        Logger.resetShared()
        defer { Logger.resetShared() }

        let handle = await Logger.registerCommand(key: "sample_command") { _ in .success(CommandResult()) }

        XCTAssertNil(handle)
    }

    func testOotbFieldsArePassedToBridgeAndLocaleUpdatesReachIt() throws {
        let bridge = MockLoggerBridging()
        let factory = MockLoggerBridgingFactory(logger: bridge)
        let logger = try Logger.testLogger(loggerBridgingFactoryProvider: factory)

        let initialFields = Dictionary(
            uniqueKeysWithValues: factory.initialOotbFields.compactMap { field in
                (field.data as? String).map { (field.key, $0) }
            }
        )
        XCTAssertTrue(["0", "1"].contains(initialFields["foreground"]))
        XCTAssertEqual(initialFields["_locale"], Locale.current.identifier)
        XCTAssertNotNil(initialFields["network_type"])
        XCTAssertNotNil(initialFields["radio_type"])

        // `radio_type` is reconciled asynchronously so a telephony callback cannot be overwritten during
        // startup. Its seeded initial value is asserted above; immediate updates are foreground and network.
        let expectedUpdatedKeys = Set(["foreground", "network_type"])
        XCTAssertTrue(expectedUpdatedKeys.isSubset(of: Set(bridge.ootbFieldUpdates.map(\.key))))

        let localeUpdateCount = bridge.ootbFieldUpdates.filter { $0.key == "_locale" }.count
        NotificationCenter.default.post(name: NSLocale.currentLocaleDidChangeNotification, object: nil)
        XCTAssertEqual(bridge.ootbFieldUpdates.filter { $0.key == "_locale" }.count, localeUpdateCount + 1)

        withExtendedLifetime(logger) {}
    }

    // Verifies that we don't end up recursing forever (resulting in a stack overflow) when a provider ends
    // up calling back into the logger.
    func testPreventsLoggingReEntryFromWithinRegisteredProviders() throws {
        var logger: Logger?
        defer {
            logger?.enableBlockingShutdown()
            logger = nil
        }

        let expectation = self.expectation(description: "'SDKConfigured' log is emitted")
        expectation.expectedFulfillmentCount = 1
        let fieldGetterCallCount = Atomic(0)

        logger = try Logger.testLogger(
            withAPIKey: "test_api_key",
            customFieldGetters: [
                { [weak logger] in
                    logger?.log(level: .debug, message: "never_logged", type: .normal)
                    if fieldGetterCallCount.update({ $0 += 1 }) == 1 {
                        expectation.fulfill()
                    }
                    return [:]
                },
            ]
        )

        XCTAssertEqual(.completed, XCTWaiter().wait(for: [expectation], timeout: 1))
    }

    func testRunsProvidersOnCallerThread() throws {
        let dateProvider = MockDateProvider()

        // Verify that test is executed on the main queue.
        dispatchPrecondition(condition: .onQueue(.main))

        let fieldProviderExpectation = self.expectation(
            description: "Field Provider is called on the caller thread"
        )
        // Called once for OOTB "SDK configured" and once for custom emitted log.
        let expectedProviderCalls = 2
        fieldProviderExpectation.expectedFulfillmentCount = expectedProviderCalls
        let fieldProviderCallCount = Atomic(0)

        let dateProviderExpectation = self.expectation(
            description: "Date Provider is called on the caller thread"
        )
        // Called once for OOTB "SDK configured" log and once for custom emitted log.
        dateProviderExpectation.expectedFulfillmentCount = expectedProviderCalls
        let dateProviderCallCount = Atomic(0)

        dateProvider.getDateClosure = {
            let callCount = dateProviderCallCount.update { $0 += 1 }
            guard callCount <= expectedProviderCalls else {
                return Date()
            }

            // Shared Core snapshots dynamic metadata as the log is admitted, preserving the state at
            // emission time. This test runs on the main queue, so its provider runs there too.
            dispatchPrecondition(condition: .onQueue(.main))
            dateProviderExpectation.fulfill()
            return Date()
        }

        var logger: Logger? = try Logger.testLogger(
            withAPIKey: "test_api_key",
            sessionStrategy: .configuration(.init()),
            dateProvider: dateProvider,
            customFieldGetters: [
                {
                    let callCount = fieldProviderCallCount.update { $0 += 1 }
                    guard callCount <= expectedProviderCalls else {
                        return [:]
                    }

                    // Custom fields are captured at log admission on the caller queue.
                    dispatchPrecondition(condition: .onQueue(.main))
                    fieldProviderExpectation.fulfill()
                    return [:]
                },
            ]
        )
        defer {
            logger?.enableBlockingShutdown()
            logger = nil
        }

        let expectations = [
            dateProviderExpectation,
            fieldProviderExpectation,
        ]

        logger?.log(level: .debug, message: "logged", type: .normal)

        XCTAssertEqual(.completed, XCTWaiter().wait(for: expectations, timeout: 1))
    }

    func testFailingEncodableField() throws {
        struct FailingEncodable: Encodable {
            struct Error: Swift.Error {}

            func encode(to _: Encoder) throws {
                throw Error()
            }
        }

        let bridge = MockLoggerBridging()

        let logger = try Logger.testLogger(
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )

        let fields: [String: Encodable] = [
            "foo": FailingEncodable(),
            "bar": "value_bar",
        ]
        logger.log(level: .debug, message: "test", fields: fields, type: .normal)

        XCTAssertEqual(bridge.errors.count, 1)
        XCTAssertEqual(bridge.errors[0].context, "write_log: failed to encode field")
    }

    func testSleepModeChangeFiresOverBridge() throws {
        let bridge = MockLoggerBridging()
        let logger = try Logger.testLogger(
            withAPIKey: "some_key",
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )
        logger.setSleepMode(.enabled)
        XCTAssertEqual(bridge.sleepMode, .enabled)
    }

    func testClearEntityIDFiresOverBridge() throws {
        let bridge = MockLoggerBridging()
        let logger = try Logger.testLogger(
            withAPIKey: "some_key",
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )

        logger.clearEntityID()

        XCTAssertEqual(1, bridge.clearEntityIDCallCount)
    }

    func testErrorLogging() throws {
        struct Error: Swift.Error {}

        let bridge = MockLoggerBridging()

        let logger = try Logger.testLogger(
            withAPIKey: "test_api_key",
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )

        let error = Error()
        logger.log(
            level: .debug,
            message: "test",
            fields: [
                "_error": "should_be_ignored",
                "foo": "bar",
            ],
            error: error,
            type: .normal
        )

        XCTAssertEqual(bridge.logs.count, 1)
        let log = bridge.logs[0]

        var logFields = try XCTUnwrap(log.fields?.toDictionary())
        XCTAssertNotNil(logFields.removeValue(forKey: "_file"))
        XCTAssertNotNil(logFields.removeValue(forKey: "_line"))
        XCTAssertNotNil(logFields.removeValue(forKey: "_function"))

        XCTAssertEqual(log.level, .debug)
        XCTAssertEqual(log.message, "test")
        self.assertEqual(
            [
                "_error": error.localizedDescription,
                "_error_details": String(describing: error),
                "foo": "bar",
            ],
            logFields
        )
    }

    func testErrorLoggingStringConvertibleField() throws {
        struct BonusContext: CustomStringConvertible {
            var description: String = "bonus!"
        }

        let bridge = MockLoggerBridging()

        let logger = try Logger.testLogger(
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )

        let error = NSError(domain: "com.example.err", code: 4099, userInfo: [
            "ctx": BonusContext(),
            "more": "extra stuff",
        ])
        logger.logError("something went wrong", error: error)

        XCTAssertEqual(bridge.errors.count, 0)
        XCTAssertEqual(bridge.logs.count, 1)

        let log = bridge.logs[0]
        var logFields = try XCTUnwrap(log.fields?.toDictionary())
        XCTAssertNotNil(logFields.removeValue(forKey: "_file"))
        XCTAssertNotNil(logFields.removeValue(forKey: "_line"))
        XCTAssertNotNil(logFields.removeValue(forKey: "_function"))

        XCTAssertEqual(log.level, .error)
        XCTAssertEqual(log.message, "something went wrong")
        self.assertEqual(
            [
                "_error": error.localizedDescription,
                "_error_details": String(describing: error),
                "_error_info_more": "extra stuff",
                "_error_info_ctx": "bonus!",
            ],
            logFields
        )
    }

    func testLogRequest() throws {
        let requestInfo = HTTPRequestInfo(
            method: "POST",
            host: "api.bitdrift.io",
            path: .init(value: "/ping/12345"),
            query: "bar",
            extraFields: [
                "_query": "should_be_ignored",
                "foo": "bar",
            ]
        )

        let bridge = MockLoggerBridging()

        let logger = try Logger.testLogger(
            withAPIKey: "test_api_key",
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )
        logger.log(requestInfo)

        XCTAssertEqual(bridge.logs.count, 1)
        let log = bridge.logs[0]

        var logFields = try log.fields?.toDictionary()
        XCTAssertNotNil(logFields?.removeValue(forKey: "_file"))
        XCTAssertNotNil(logFields?.removeValue(forKey: "_line"))
        XCTAssertNotNil(logFields?.removeValue(forKey: "_function"))

        XCTAssertEqual(log.message, "HTTPRequest")
        XCTAssertEqual(log.level, .debug)
        XCTAssertEqual(log.type, .span)
        XCTAssertEqual([
            "_host": "api.bitdrift.io",
            "_method": "POST",
            "_path": "/ping/12345",
            "_span_id": requestInfo.spanID,
            "_span_name": "_http",
            "_span_type": "start",
            "_query": "bar",
            "foo": "bar",
        ], logFields)
        XCTAssertTrue(try XCTUnwrap(log.matchingFields?.toDictionary()).isEmpty)
    }

    // swiftlint:disable:next function_body_length
    func testLogResponse() throws {
        let requestInfo = HTTPRequestInfo(
            method: "POST",
            host: "api.bitdrift.io",
            path: .init(value: "/ping/12345"),
            query: "bar",
            extraFields: [
                "_query": "should_be_ignored",
                "foo": "bar",
            ]
        )

        let response = HTTPResponse(
            result: .success,
            host: nil,
            path: nil,
            query: nil,
            statusCode: 200,
            error: nil
        )
        let responseInfo = HTTPResponseInfo(requestInfo: requestInfo, response: response)

        let bridge = MockLoggerBridging()

        let logger = try Logger.testLogger(
            withAPIKey: "test_api_key",
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )
        logger.log(responseInfo)

        XCTAssertEqual(bridge.logs.count, 1)
        let log = bridge.logs[0]

        var logFields = try log.fields?.toDictionary()
        XCTAssertNotNil(logFields?.removeValue(forKey: "_file"))
        XCTAssertNotNil(logFields?.removeValue(forKey: "_line"))
        XCTAssertNotNil(logFields?.removeValue(forKey: "_function"))

        XCTAssertEqual(log.message, "HTTPResponse")
        XCTAssertEqual(log.level, .debug)
        XCTAssertEqual(log.type, .span)
        XCTAssertEqual([
            "_duration_ms": "0",
            "_host": "api.bitdrift.io",
            "_method": "POST",
            "_path": "/ping/12345",
            "_result": "success",
            "_span_id": requestInfo.spanID,
            "_span_name": "_http",
            "_span_type": "end",
            "_status_code": "200",
            "_query": "bar",
            "foo": "bar",
        ], logFields)
        XCTAssertEqual([
            "_request.foo": "bar",
            "_request._host": "api.bitdrift.io",
            "_request._method": "POST",
            "_request._path": "/ping/12345",
            "_request._span_id": requestInfo.spanID,
            "_request._span_name": "_http",
            "_request._span_type": "start",
            "_request._query": "bar",
        ], try log.matchingFields?.toDictionary())
    }

    func testSDKDirectoryPermissions() throws {
        let fileManager = FileManager.default
        let root = makeTemporaryLoggerDirectory()
        let newPath = root.appendingPathComponent("newPath")
        let existingWithNone = root.appendingPathComponent("existingWithNone")
        let existingWithComplete = root.appendingPathComponent("existingWithComplete")
        let buffers = root.appendingPathComponent("buffers")
        let bufferFile = buffers.appendingPathComponent("bufferFile")

        try fileManager.createDirectory(at: existingWithNone, withIntermediateDirectories: true)
        addTeardownBlock { try fileManager.removeItem(at: root) }
        try fileManager.createDirectory(at: existingWithComplete, withIntermediateDirectories: false)
        try fileManager.createDirectory(at: buffers, withIntermediateDirectories: false)
        try Data("foobar".utf8).write(to: bufferFile)

        // Keep real directory creation and traversal, but don't depend on simulator data protection.
        var protections = Dictionary(
            uniqueKeysWithValues: [root, newPath, existingWithComplete, buffers, bufferFile].map {
                ($0.path, URLFileProtection.complete)
            }
        )
        func prepareDirectory(_ directory: URL) throws {
            try makeDirectoryAndDisableProtection(
                at: directory.path,
                readProtection: { protections[$0.path] },
                writeProtection: {
                    XCTAssertTrue(fileManager.fileExists(atPath: $0.path))
                    protections[$0.path] = $1
                }
            )
        }

        XCTAssertFalse(fileManager.fileExists(atPath: newPath.path))
        try prepareDirectory(newPath)
        XCTAssertTrue(fileManager.fileExists(atPath: newPath.path))
        XCTAssertEqual(protections[newPath.path], URLFileProtection.none)

        try prepareDirectory(existingWithComplete)
        XCTAssertEqual(protections[existingWithComplete.path], URLFileProtection.none)

        try prepareDirectory(existingWithNone)
        XCTAssertNil(protections[existingWithNone.path])

        try prepareDirectory(root)
        XCTAssertEqual(protections[root.path], URLFileProtection.none)
        XCTAssertEqual(protections[buffers.path], URLFileProtection.none)
        XCTAssertEqual(protections[bufferFile.path], URLFileProtection.none)
    }

    func testLogScreenViewCapturesScreen() throws {
        let logger = try Logger.testLogger(withAPIKey: "test_api_key")

        self.mockCoreLogging = MockCoreLogging()
        let replayController = try XCTUnwrap(logger.sessionReplayController)
        replayController.logger = self.mockCoreLogging

        let expectation = self.expectation(description: "session replay screen log is emitted")
        self.mockCoreLogging.logSessionReplayScreenExpectation = expectation

        logger.logScreenView(screenName: "test_screen")

        XCTAssertEqual(.completed, XCTWaiter().wait(for: [expectation], timeout: 1))
    }
}

extension [Field] {
    func toDictionary() throws -> [String: String] {
        Dictionary(try self.map { field in
            (field.key, try XCTUnwrap(field.data as? String))
        }, uniquingKeysWith: { old, _ in old })
    }
}
