// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@_spi(ExperimentalAPI)
@testable import Capture
import CaptureLoggerBridge
import CaptureMocks
import Foundation
import XCTest

final class StackProfileCommandTests: XCTestCase {
    func testBuiltinUsesTheSharedIdentityAndExplicitTimeout() {
        let builtin = StackProfileCommand().builtin
        XCTAssertEqual(builtin.type, BuiltinCommandType.stackSamplingTrace.rawValue)
        XCTAssertEqual(builtin.command.key, "stack_sampling_trace")
        XCTAssertEqual(builtin.artifactType, "stack_sampling_trace")
        XCTAssertEqual(builtin.timeoutMilliseconds, 90_000)
    }

    func testBuiltinIsAnnouncedWithoutRegisteringCustomStackCommands() async throws {
        let bridge = MockLoggerBridging()
        let logger = try Logger.testLogger(
            loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: bridge)
        )
        XCTAssertEqual(bridge.commandRegistrationEvents, ["start"])
        XCTAssertEqual(bridge.builtinRegistrationAttempts.filter { $0 == 3 }.count, 1)
        XCTAssertEqual(bridge.builtinRegistrationTimeouts[3], 90_000)
        for key in ["ios_stack_snapshot", "ios_stack_profile"] {
            guard case let .failure(error) = await logger.executeCommand(key: key, arguments: arguments) else {
                return XCTFail("legacy custom commands must not be registered")
            }
            XCTAssertEqual(error.code, CommandError.notFound.code)
        }
        withExtendedLifetime(logger) {}
    }

    func testBuiltinDispatchesSignedArgumentsToTheProfiler() async throws {
        let bridge = ProfileBridgeStub { frequency, duration, budget, _ in
            XCTAssertEqual(frequency, 100)
            XCTAssertEqual(duration, 3000)
            XCTAssertEqual(budget, 2048)
            return .failure(CommandError(message: "profile invoked"))
        }
        let builtin = StackProfileCommand(makeBridge: { bridge }).builtin
        let registry = CommandRegistry(builtins: [builtin])
        let result = await registry.execute(key: builtin.command.key, arguments: [
            "frequency_hz": .int64(100), "duration_ms": .int64(3000), "buffer_size_kb": .int64(2048),
        ], builtinType: builtin.type)
        guard case let .failure(error) = result else {
            return XCTFail("expected fixture result")
        }
        XCTAssertEqual(error.message, "profile invoked")
    }

    func testBridgeCreatedBeforeMainThreadRegistrationExportsItsLateIdentity() async throws {
        #if arch(arm64)
        capture_stack_set_main_thread_id(0)
        let bridge = StackCaptureBridge()
        await MainActor.run { StackCaptureBridge.prepareMainThreadID() }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        try await Task.detached {
            _ = try bridge.profile(frequencyHz: 20, durationMs: 100, bufferSizeKb: 2048, to: url).get()
            let bytes = try Data(contentsOf: url)
            XCTAssertNotNil(bytes.range(of: Data("Main Thread".utf8)))
        }.value
        #endif
    }

    func testAttachmentReturnedAfterCancellationIsDeleted() async throws {
        let started = expectation(description: "worker started")
        let finish = DispatchSemaphore(value: 0)
        defer { finish.signal() }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let fileManager = ProfileFileManager(directory: directory)
        let bridge = ProfileBridgeStub { _, _, _, url in
            XCTAssertEqual(url.deletingLastPathComponent().path, directory.path)
            started.fulfill()
            finish.wait()
            do { try Data("late result".utf8).write(to: url) } catch { return .failure(CommandError(message: "fixture could not be written")) }
            return .success(StackProfileSummary(native: capture_stack_profile_summary()))
        }
        let command = StackProfileCommand(fileManager: fileManager, makeBridge: { bridge }).make()
        let task = Task { await command.handler(arguments) }
        await fulfillment(of: [started], timeout: 5)
        task.cancel()
        finish.signal()
        guard case let .failure(error) = await task.value else {
            return XCTFail("expected cancellation")
        }
        XCTAssertEqual(error.message, "cancelled")
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty)
        XCTAssertEqual(fileManager.removals, 1)
    }

    func testSummarySeparatesMissingUserContextFromFailedSamples() {
        var native = capture_stack_profile_summary()
        native.failed_samples = 2
        native.no_user_context_samples = 3
        let summary = StackProfileSummary(native: native)
        XCTAssertEqual(summary.context["failed_samples"], "2")
        XCTAssertEqual(summary.context["no_user_context_samples"], "3")
    }

    private let arguments: CommandArguments = [
        "frequency_hz": .uint64(20), "duration_ms": .uint64(500), "buffer_size_kb": .uint64(256),
    ]

    func testValidatesParametersBeforeCreatingTheBridge() async {
        let command = StackProfileCommand(makeBridge: {
            XCTFail("invalid parameters must not construct the bridge")
            return StackCaptureBridge()
        }).make()
        var cases: [CommandArguments] = [[:]]
        for key in ["frequency_hz", "duration_ms", "buffer_size_kb"] {
            let invalidValues: [CommandArgument] = [
                .uint64(0), .int64(-1), .double(1), .string("1"), .uint64(UInt64(UInt32.max) + 1),
            ]
            for invalid in invalidValues {
                var value = arguments
                value[key] = invalid
                cases.append(value)
            }
            var missing = arguments
            missing.removeValue(forKey: key)
            cases.append(missing)
        }
        var excessiveFrequency = arguments
        excessiveFrequency["frequency_hz"] = .uint64(1_000_000_001)
        cases.append(excessiveFrequency)
        for duration: UInt64 in [30_001, UInt64(UInt32.max)] {
            var excessiveDuration = arguments
            excessiveDuration["duration_ms"] = .uint64(duration)
            cases.append(excessiveDuration)
        }
        var extra = arguments
        extra["extra"] = .bool(true)
        cases.append(extra)
        for value in cases {
            guard case let .failure(error) = await command.handler(value) else {
                return XCTFail("expected invalid arguments")
            }
            XCTAssertEqual(error.code, CommandError.invalidArguments().code)
        }
    }

    func testPassesFrequencyDurationAndPositiveBudgetWithoutClamping() async {
        let bridge = ProfileBridgeStub { frequency, duration, budget, _ in
            XCTAssertEqual(frequency, 20)
            XCTAssertEqual(duration, 500)
            return .failure(CommandError(message: String(budget)))
        }
        let command = StackProfileCommand(makeBridge: { bridge }).make()
        for budget: UInt64 in [1, 15, 16385, UInt64(UInt32.max)] {
            var value = arguments
            value["buffer_size_kb"] = .uint64(budget)
            guard case let .failure(error) = await command.handler(value) else {
                return XCTFail("expected fixture result")
            }
            XCTAssertEqual(error.message, String(budget))
        }
    }

    func testMaximumDurationIsPassedToTheProfilerWithoutClamping() async {
        let bridge = ProfileBridgeStub { _, duration, _, _ in
            XCTAssertEqual(duration, 30_000)
            return .failure(CommandError(message: "maximum duration accepted"))
        }
        var value = arguments
        value["duration_ms"] = .int64(30_000)
        let command = StackProfileCommand(makeBridge: { bridge }).make()
        guard case let .failure(error) = await command.handler(value) else {
            return XCTFail("expected fixture result")
        }
        XCTAssertEqual(error.message, "maximum duration accepted")
    }

    func testProfilesShareTheSlotUntilCancelledWorkerFinishes() async {
        let started = expectation(description: "profile started")
        let cancelled = expectation(description: "profile cancelled")
        let finish = DispatchSemaphore(value: 0)
        defer { finish.signal() }
        let bridge = ProfileBridgeStub(profile: { _, _, _, _ in
            started.fulfill()
            finish.wait()
            return .failure(CommandError(message: "fixture finished"))
        }, cancel: { cancelled.fulfill() })
        let profile = StackProfileCommand(makeBridge: { bridge }).make()
        let blockedProfile = StackProfileCommand(makeBridge: {
            XCTFail("busy profile must reject before bridge creation")
            return bridge
        }).make()
        let task = Task { await profile.handler(arguments) }
        await fulfillment(of: [started], timeout: 5)
        for cancel in [false, true] {
            if cancel {
                task.cancel()
                await fulfillment(of: [cancelled], timeout: 5)
            }
            guard case let .failure(error) = await blockedProfile.handler(arguments) else {
                finish.signal()
                _ = await task.value
                return XCTFail("expected busy rejection")
            }
            XCTAssertEqual(error.code, CommandError.alreadyExecuting.code)
        }
        finish.signal()
        guard case let .failure(error) = await task.value else {
            return XCTFail("expected cancellation")
        }
        XCTAssertEqual(error.message, "cancelled")
        // Use a fresh nonblocking bridge to verify the shared slot was released.
        let released = StackProfileCommand(makeBridge: { ProfileBridgeStub { _, _, _, _ in
            .failure(CommandError(message: "released"))
        } }).make()
        guard case let .failure(nextError) = await released.handler(arguments) else {
            return XCTFail("expected fixture result")
        }
        XCTAssertEqual(nextError.message, "released")
    }

    func testCancelledRequestDoesNotConstructTheBridge() async {
        let command = StackProfileCommand(makeBridge: {
            XCTFail("cancelled request must not construct the bridge")
            return StackCaptureBridge()
        }).make()
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await command.handler(arguments)
        }
        guard case let .failure(error) = await task.value else {
            return XCTFail("expected cancellation")
        }
        XCTAssertEqual(error.message, "cancelled")
    }

    func testPeriodicAttachmentContainsMultipleSamplesAndSummary() async throws {
        let builtin = StackProfileCommand().builtin
        let registry = CommandRegistry(builtins: [builtin])
        let outcome = await registry.execute(
            key: builtin.command.key, arguments: arguments, builtinType: builtin.type
        )
        #if !arch(arm64)
        let result = outcome
        guard case let .failure(error) = result else {
            return XCTFail("expected unsupported architecture")
        }
        XCTAssertEqual(error.message, "unsupported")
        #else
        let result = try outcome.get()
        let attachment = try XCTUnwrap(result.attachment)
        defer { attachment.discardOwnedFile() }
        let url = try XCTUnwrap(attachment.fileURL)
        XCTAssertEqual(attachment.mimeType, "application/vnd.bitdrift.stack-profile")
        XCTAssertEqual(url.pathExtension, "pb")
        let bytes = try Data(contentsOf: url)
        XCTAssertFalse(bytes.isEmpty)
        XCTAssertThrowsError(try JSONSerialization.jsonObject(with: bytes))
        let rounds = try XCTUnwrap(result.context["capture_rounds"].flatMap(Int.init))
        XCTAssertGreaterThan(rounds, 1)
        XCTAssertNotNil(result.context["no_user_context_samples"])
        #endif
    }
}

private final class ProfileBridgeStub: StackProfileBridging, @unchecked Sendable {
    private let onProfile: @Sendable (
        UInt32, UInt32, UInt32, URL
    ) -> Result<StackProfileSummary, CommandError>
    private let onCancel: @Sendable () -> Void

    init(
        profile: @escaping @Sendable (
            UInt32, UInt32, UInt32, URL
        ) -> Result<StackProfileSummary, CommandError>,
        cancel: @escaping @Sendable () -> Void = {}
    ) {
        onProfile = profile
        onCancel = cancel
    }

    func profile(frequencyHz: UInt32, durationMs: UInt32, bufferSizeKb: UInt32, to url: URL)
    -> Result<StackProfileSummary, CommandError> {
        onProfile(frequencyHz, durationMs, bufferSizeKb, url)
    }

    func cancel() { onCancel() }
}

private final class ProfileFileManager: FileManager, @unchecked Sendable {
    private let directory: URL
    private(set) var removals = 0

    init(directory: URL) {
        self.directory = directory
        super.init()
    }

    override var temporaryDirectory: URL { directory }

    override func removeItem(at url: URL) throws {
        removals += 1
        try super.removeItem(at: url)
    }
}
