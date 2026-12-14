// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@testable import Capture
import CaptureMocks
import CapturePassable
import CaptureTestBridge
import Foundation
import XCTest

extension UploadedLog {
    func assertFieldsContain(_ fields: [String: any Encodable]) {
        for expectedField in fields.map(UploadedField.fromKeyValue) {
            XCTAssertEqual(self.field(withKey: expectedField.key), expectedField)
        }
    }

    func assertFieldsContain(keys: Set<String>) {
        XCTAssertTrue(keys.isSubset(of: Set(self.fields.map(\.key))))
    }

    func field(withKey: String) -> UploadedField? {
        self.fields.first(where: { $0.key == withKey })
    }
}

extension Field {
    override public var description: String {
        return "(\(self.key), \(self.data as? String ?? (self.data as? Data)?.base64EncodedString() ?? "nil")"
    }
}

private struct MockEncodable: Encodable {
    struct Error: Swift.Error {}

    func encode(to _: Encoder) throws {
        throw Error()
    }
}

final class CaptureE2ENetworkTests: XCTestCase {
    private var logger: Logger!
    private var storage: StorageProvider!
    private var server: TestApiServer!

    override func tearDown() {
        // Ensure logger fully shuts down before releasing to avoid test interference
        self.logger?.enableBlockingShutdown()
        self.logger = nil
        self.storage = nil
        self.server = nil
    }

    private func setUpLogger(
        customFieldGetters: [CustomFieldsProviderController.FieldGetter]? = nil,
        initialFields: Fields = [:],
        initialLabels: [String: String]? = nil
    ) throws -> Logger {
        self.storage = MockStorageProvider()

        // Use instance-based server for test isolation
        self.server = try TestApiServer()

        let logger = try XCTUnwrap(
            Logger(
                withAPIKey: "test!",
                remoteErrorReporter: MockRemoteErrorReporter(),
                configuration: .init(
                    apiURL: self.server.baseURL,
                    rootFileURL: NetworkTestEnvironment.makeSDKDirectory(),
                    initialLabels: initialLabels
                ),
                sessionStrategy: .configuration(SessionConfiguration(initialSessionID: "mock-group-id")),
                dateProvider: MockDateProvider(),
                customFieldGetters: customFieldGetters ?? [
                    {
                        [
                            "field_provider": "mock_field_provider",
                        ]
                    },
                ],
                initialFields: initialFields,
                storageProvider: self.storage,
                timeProvider: SystemTimeProvider(),
                networkDelegateQueue: NetworkTestEnvironment.makeNetworkDelegateQueue(testName: self.name)
            )
        )

        self.logger = logger

        return logger
    }

    func testReleasingLoggerReleasesItsCoreLogger() throws {
        weak var coreLogger: CoreLogging?
        try autoreleasepool {
            let logger = try self.setUpLogger()
            coreLogger = logger.resourceUtilizationTarget.logger
            XCTAssertNotNil(coreLogger)
            self.logger = nil
        }

        let released = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in coreLogger == nil },
            object: nil
        )
        XCTAssertEqual(.completed, XCTWaiter().wait(for: [released], timeout: 5))
    }

    func testApplicationLabelsUseNativeValidation() async throws {
        let logger = try self.setUpLogger(initialLabels: ["restaurant_id": "123"])
        _ = try await self.server.waitForStream(testName: #function)

        XCTAssertTrue(logger.setLabel("location", value: "ca"))
        XCTAssertFalse(logger.setLabel(String(repeating: "é", count: 33), value: "too long"))
        XCTAssertFalse(logger.setLabel("location\0" + String(repeating: "a", count: 56), value: "too long"))
        XCTAssertTrue(logger.removeLabel("location"))
        XCTAssertTrue(logger.replaceLabels(["restaurant_id": "456"]))
        XCTAssertTrue(logger.clearLabels())
    }

    func testSessionReplay() async throws {
        _ = try self.setUpLogger()

        let streamID = try await self.server.waitForStream(testName: #function)
        try await self.server.configureAggressiveUploads(streamId: streamID)

        // Collect logs until we've seen all expected initial logs.
        // The SDK generates SDKConfigured, resource utilization, and screen capture logs
        // but the exact count may vary.
        let logs = await self.server.collectLogsMatching([
            { $0.message == "SDKConfigured" && $0.sessionID == "mock-group-id" },
            { $0.message.isEmpty && $0.sessionID == "mock-group-id" },
            {
                $0.message == "Screen captured"
                    && $0.logType == Capture.Logger.LogType.replay.rawValue
                    && $0.logLevel == UInt32(LogLevel.info.rawValue)
                    && $0.field(withKey: "screen")?.type == .data
            },
        ])

        XCTAssertEqual(logs.count, 3, "Did not find all expected initial logs")
        for log in logs {
            XCTAssertEqual(
                log.field(withKey: "foreground")?.value as? String,
                "1",
                "Expected foreground on \(log.message)"
            )
        }
    }

    func testInitialFieldsAreIncludedInLogs() async throws {
        // `substring` splits the emoji's UTF-16 surrogate pair, so this NSString cannot be
        // converted to UTF-8. The Rust bridge must use its lossy fallback rather than reject
        // all initial fields.
        let invalidUTF8String = ("abc💇‍♀️" as NSString).substring(with: NSRange(location: 0, length: 4))
        let logger = try self.setUpLogger(initialFields: [
            "initial_field": "initial_value",
            "invalid_utf": invalidUTF8String,
        ])

        let streamID = try await self.server.waitForStream(testName: #function)
        try await self.server.configureAggressiveUploads(streamId: streamID)

        logger.log(level: .debug, message: "initial fields")
        let initialFieldsLog = await self.server.nextUploadedLogMatching { $0.message == "initial fields" }
        let uploadedInitialFieldsLog = try XCTUnwrap(initialFieldsLog, "Did not receive initial fields log")

        XCTAssertEqual(uploadedInitialFieldsLog.field(withKey: "initial_field")?.value as? String, "initial_value")
        XCTAssertEqual(uploadedInitialFieldsLog.field(withKey: "invalid_utf")?.value as? String, "abc?")

        logger.addField(withKey: "initial_field", value: "updated_value")
        logger.log(level: .debug, message: "updated initial fields")

        let updatedFieldsLog = await self.server.nextUploadedLogMatching { $0.message == "updated initial fields" }
        let uploadedUpdatedFieldsLog = try XCTUnwrap(updatedFieldsLog, "Did not receive updated initial fields log")

        XCTAssertEqual(uploadedUpdatedFieldsLog.field(withKey: "initial_field")?.value as? String, "updated_value")
    }

    // swiftlint:disable:next function_body_length
    func testLoggerE2E() async throws {
        let logger = try self.setUpLogger()

        // Add a valid field, it should be present.
        logger.addField(withKey: "foo", value: "value_foo")

        // Add and override fields, only its latest version should be present.
        logger.addField(withKey: "bar", value: "value_to_be_overridden")
        logger.addField(withKey: "bar", value: "value_bar")

        // Add and remove field - it should not be present.
        logger.addField(withKey: "car", value: "value_car")
        logger.removeField(withKey: "car")

        // Add a field prefixed with "_", it should be dropped and not present.
        logger.addField(withKey: "_dar", value: "value_dar")

        let streamID = try await self.server.waitForStream(testName: #function)
        try await self.server.configureAggressiveUploads(streamId: streamID)

        // TODO(Augustyniak): Do `replayScreenshotLog.hasFields` in here after figuring out how to figure out
        // what the expected value for "screen" key should be (depends on the simulator type).
        let invalidUTF8String = ("abc💇‍♀️" as NSString).substring(with: NSRange(location: 0, length: 4))

        logger.log(level: .debug, message: "hello world", fields: ["invalid_utf": invalidUTF8String],
                   error: nil)

        // Drain logs until we find the "hello world" log. The SDK generates several initial logs
        // (SDKConfigured, resource utilization, screen captures) whose count can vary.
        let helloWorldLogOpt = await self.server.nextUploadedLogMatching { $0.message == "hello world" }
        let helloWorldLog: UploadedLog = try XCTUnwrap(helloWorldLogOpt, "Did not receive 'hello world' log")

        XCTAssertEqual(helloWorldLog.logLevel, UInt32(LogLevel.debug.rawValue))
        XCTAssertEqual(helloWorldLog.logType, Capture.Logger.LogType.normal.rawValue)
        XCTAssertEqual(helloWorldLog.message, "hello world")
        XCTAssertEqual(helloWorldLog.sessionID, "mock-group-id")

        helloWorldLog.assertFieldsContain([
            "bar": "value_bar",
            "field_provider": "mock_field_provider",
            "foo": "value_foo",
            "invalid_utf": "abc?",
        ])
        helloWorldLog.assertFieldsContain(keys: [
            "app_id",
            "app_version",
            "os",
            "os_version",
            "_build_number",
            "model",
            "foreground",
            "_locale",
            "network_type",
            "radio_type",
        ])
        XCTAssertEqual(helloWorldLog.field(withKey: "os")?.value as? String, "iOS")
        XCTAssertTrue(["0", "1"].contains(helloWorldLog.field(withKey: "foreground")?.value as? String))
        XCTAssertEqual(helloWorldLog.field(withKey: "_locale")?.value as? String, Locale.current.identifier)
        XCTAssertNil(helloWorldLog.field(withKey: "car"))
        XCTAssertNil(helloWorldLog.field(withKey: "_dar"))
        XCTAssertFalse((helloWorldLog.field(withKey: "model")?.value as? String ?? "").isEmpty)

        let fields: [String: Encodable] = [
            "field": "passed_in",
            "screen_replay": try XCTUnwrap(
                SessionReplayCapture(data: try XCTUnwrap(
                    "hello".data(using: .utf8)
                ))
            ),
            "data_field": try XCTUnwrap("test".data(using: .utf8)),
            "date_field": Date(timeIntervalSince1970: 0),
            "failing_to_convert_and_should_be_skipped_field": MockEncodable(),
        ]
        logger.log(level: .debug, message: "second log", fields: fields)

        // Find "second log" - there may be other logs interleaved
        let secondLogOpt = await self.server.nextUploadedLogMatching { $0.message == "second log" }
        let secondLog: UploadedLog = try XCTUnwrap(secondLogOpt, "Did not receive 'second log'")

        let expectedFields: [String: Encodable] = [
            "bar": "value_bar",
            "field_provider": "mock_field_provider",
            "field": "passed_in",
            "foo": "value_foo",
            "screen_replay": try XCTUnwrap("hello".data(using: .utf8)),
            "data_field": "dGVzdA==",
            "date_field": "1970-01-01T00:00:00.000Z",
        ]

        XCTAssertEqual(secondLog.logType, Capture.Logger.LogType.normal.rawValue)
        XCTAssertEqual(secondLog.logLevel, UInt32(LogLevel.debug.rawValue))
        XCTAssertEqual(secondLog.message, "second log")
        XCTAssertEqual(secondLog.sessionID, "mock-group-id")
        secondLog.assertFieldsContain(expectedFields)

        // Issue a second log and verify that we see it uploaded. This explicitly validates
        // that the recursion check is cleared out between log calls. Here we also verify
        // that a non-default log type is plumbed through.
        logger.log(
            level: .debug,
            message: "alternate type log",
            fields: fields,
            error: nil,
            type: Capture.Logger.LogType.device,
            blockingBehavior: .nonBlocking
        )

        // Find "alternate type log" - there may be other logs interleaved
        let thirdLogOpt = await self.server.nextUploadedLogMatching { $0.message == "alternate type log" }
        let thirdLog: UploadedLog = try XCTUnwrap(thirdLogOpt, "Did not receive 'alternate type log'")

        XCTAssertEqual(thirdLog.logType, Capture.Logger.LogType.device.rawValue)
        XCTAssertEqual(thirdLog.logLevel, UInt32(LogLevel.debug.rawValue))
        XCTAssertEqual(thirdLog.message, "alternate type log")
        XCTAssertEqual(thirdLog.sessionID, "mock-group-id")

        thirdLog.assertFieldsContain(expectedFields)
    }

    func testCustomFieldEncodingFailureIsHandledGracefully() async throws {
        // Set up logger with custom fields that include a failing encodable.
        let customFieldGetters: [CustomFieldsProviderController.FieldGetter] = [
            {
                [
                    "valid_field": "valid_value",
                    "failing_field": MockEncodable(),
                ]
            },
        ]

        _ = try self.setUpLogger(customFieldGetters: customFieldGetters)

        let streamID = try await self.server.waitForStream(testName: #function)
        try await self.server.configureAggressiveUploads(streamId: streamID)

        self.logger.log(level: .debug, message: "test field provider failure")

        let log = await self.server.nextUploadedLogMatching { $0.message == "test field provider failure" }
        let uploadedLog = try XCTUnwrap(log, "Did not receive test log")

        // Verify valid field from provider is included
        XCTAssertNotNil(uploadedLog.field(withKey: "valid_field"))
        XCTAssertEqual(uploadedLog.field(withKey: "valid_field")?.value as? String, "valid_value")

        // Verify failing field is excluded (not present, not null)
        XCTAssertNil(uploadedLog.field(withKey: "failing_field"))
    }
}

private extension UploadedField {
    static func fromKeyValue(keyValue: (key: String, value: any Encodable)) -> UploadedField {
        let type: FieldType = if keyValue.value is NSString {
            .string
        } else if keyValue.value is NSData {
            .data
        } else {
            {
                assertionFailure("unknown value type \(keyValue.value)")
                return .data
            }()
        }

        return UploadedField(key: keyValue.key, value: keyValue.value as AnyObject, type: type)
    }
}
