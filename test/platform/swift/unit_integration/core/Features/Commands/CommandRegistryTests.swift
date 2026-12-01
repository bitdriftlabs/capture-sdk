// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@_spi(ExperimentalAPI) @testable import Capture
@testable import CaptureMocks
import XCTest

final class CommandRegistryTests: XCTestCase {
    // Built-in wire IDs match workflow_command.proto: 2 = TAKE_SCREENSHOT, 3 = STACK_SAMPLING_TRACE,
    // 12 = MEMORY_DUMP.
    private let logger = MockCoreLogging()
    private var sut: CommandRegistry!
    private var bridge: CommandRegistrationRecorder!
    private var target: CommandsTarget!

    override func setUp() {
        bridge = CommandRegistrationRecorder()
        sut = CommandRegistry(bridge: bridge)
        target = CommandsTarget(registry: sut)
    }

    func testBuiltinCannotBeShadowedOrUnregisteredByMatchingAppName() async throws {
        let registry = CommandRegistry(
            commands: [Command(key: "stack_sampling_trace") { _ in .success(CommandResult(context: ["app": "true"])) }],
            builtins: makeBuiltins()
        )
        let appResult = await registry.execute(key: "stack_sampling_trace", arguments: [:])
        XCTAssertEqual(try appResult.get().context, ["app": "true"])
        let removed = await registry.unregister(key: "stack_sampling_trace")
        XCTAssertTrue(removed)

        let builtinResult = await registry.execute(key: "stack_sampling_trace", arguments: [:], builtinType: 3)
        guard case let .failure(error) = builtinResult else {
            return XCTFail("expected invalid arguments")
        }
        XCTAssertEqual(error.code, CommandError.invalidArguments().code)
    }

    func testScreenshotValidatesArgumentsAndUnavailableProvider() async {
        let registry = CommandRegistry(builtins: makeBuiltins())
        let invalid = await registry.execute(key: "take_screenshot", arguments: ["extra": .bool(true)], builtinType: 2)
        guard case let .failure(error) = invalid else { return XCTFail("expected invalid arguments") }
        XCTAssertEqual(error.code, CommandError.invalidArguments().code)
        let unavailable = await registry.execute(key: "take_screenshot", arguments: [:], builtinType: 2)
        guard case let .failure(error) = unavailable else { return XCTFail("expected unavailable screenshot") }
        XCTAssertEqual(error.message, "screenshot capture unavailable")
    }

    func testBuiltinsShareTheAppConcurrencyLimit() async throws {
        let started = expectation(description: "app entered")
        let gate = AsyncGate()
        let registry = CommandRegistry(
            commands: [Command(key: "app") { _ in
                started.fulfill()
                await gate.wait()
                return .success(CommandResult())
            }, ],
            builtins: makeBuiltins(),
            maxConcurrentExecutions: 1
        )
        async let appResult = registry.execute(key: "app", arguments: [:])
        await fulfillment(of: [started])
        let builtinResult = await registry.execute(key: "take_screenshot", arguments: [:], builtinType: 2)
        guard case let .failure(error) = builtinResult else { return XCTFail("expected shared admission rejection") }
        XCTAssertEqual(error.code, CommandError.maximumConcurrency.code)
        whenOpeningGate(gate)
        _ = try await appResult.get()
    }

    func testMemoryDumpIsABuiltinWithItsArtifactType() async {
        let builtin = makeBuiltins().first { $0.type == 12 }
        XCTAssertEqual(builtin?.command.key, "memory_dump")
        XCTAssertEqual(builtin?.artifactType, "memory_dump")
        XCTAssertEqual(builtin?.timeoutMilliseconds, 15_000)

        let registry = CommandRegistry(builtins: makeBuiltins(memoryDumpEnabled: false))
        let result = await registry.execute(key: "memory_dump", arguments: [:], builtinType: 12)
        guard case let .failure(error) = result else { return XCTFail("expected the disabled memory dump") }
        XCTAssertTrue(error.message.hasPrefix("Memory dump is disabled: Enable "))
    }

    func testFileFactoryPreservesDataApiWithoutReadingTheFile() {
        let bytes = Data([1, 2, 3])
        XCTAssertEqual(CommandAttachment(data: bytes, mimeType: "application/octet-stream").data, bytes)
        let url = URL(fileURLWithPath: ".tmp/missing-command-file", relativeTo: URL(fileURLWithPath: FileManager.default.currentDirectoryPath))
        let attachment = CommandAttachment.file(url: url, mimeType: "application/octet-stream")
        XCTAssertEqual(attachment.data, Data())
        XCTAssertEqual(attachment.fileURL, url.standardizedFileURL)
    }

    func testRegisteringCommandExecutesHandlerWithNamedArguments() async throws {
        let attachment = CommandAttachment(data: Data([0xff, 0x00, 0x80]), mimeType: "application/octet-stream")
        let context = ["filename": "caller-name", "app_id": "caller-app", "_build_number": "caller-build"]
        await givenRegisteredCommand(key: "flip_flag") { arguments in
            var resultContext = context
            resultContext["flag"] = arguments.string(for: "flag") ?? ""
            return .success(CommandResult(attachment: attachment, context: resultContext))
        }

        let result = await whenExecutingCommand(key: "flip_flag", arguments: ["flag": .string("dark_mode")])

        var expectedContext = context
        expectedContext["flag"] = "dark_mode"
        try thenResultIsSuccess(result, context: expectedContext)
        XCTAssertEqual(try result.get().attachment, attachment)
    }

    func testInitialCommandsAreAvailableBeforeAnyDynamicRegistration() async throws {
        sut = CommandRegistry(commands: [
            Command(key: "memory_dump") { _ in .success(CommandResult(context: ["source": "startup"])) }
        ])

        let result = await whenExecutingCommand(key: "memory_dump")

        try thenResultIsSuccess(result, context: ["source": "startup"])
    }

    func testInitialCommandsKeepTheLastHandlerForDuplicateKeys() async throws {
        sut = CommandRegistry(commands: [
            Command(key: "memory_dump") { _ in .success(CommandResult(context: ["source": "first"])) },
            Command(key: "memory_dump") { _ in .success(CommandResult(context: ["source": "second"])) },
        ])

        let result = await whenExecutingCommand(key: "memory_dump")

        try thenResultIsSuccess(result, context: ["source": "second"])
    }

    func testRegisteringDuplicateCommandReplacesOriginalHandler() async throws {
        await givenRegisteredCommand(key: "memory") { _ in
            .success(CommandResult(context: ["source": "first"]))
        }

        _ = await givenRegisteredCommand(key: "memory") { _ in
            .success(CommandResult(context: ["source": "second"]))
        }
        let result = await whenExecutingCommand(key: "memory")

        try thenResultIsSuccess(result, context: ["source": "second"])
        XCTAssertEqual(bridge.registeredKeys, ["memory"])
        XCTAssertEqual(bridge.events, ["register:memory"])
    }

    func testUnregisteringStaleHandleDoesNotUnregisterReplacementCommand() async throws {
        let originalHandle = await givenRegisteredCommand(key: "memory") { _ in
            .success(CommandResult(context: ["source": "original"]))
        }
        _ = await givenRegisteredCommand(key: "memory") { _ in
            .success(CommandResult(context: ["source": "replacement"]))
        }

        await whenUnregistering(originalHandle)
        let result = await whenExecutingCommand(key: "memory")

        try thenResultIsSuccess(result, context: ["source": "replacement"])
        XCTAssertEqual(bridge.registeredKeys, ["memory"])
    }

    func testConcurrentRegistrationAndUnregistrationKeepBridgeInSync() async throws {
        let handle = await givenRegisteredCommand(key: "memory") { _ in .success(CommandResult()) }

        async let unregistration: Void = whenUnregistering(handle)
        async let registration: CommandHandle = whenRegisteringCommand(key: "memory")
        let (_, replacementHandle) = await (unregistration, registration)
        let result = await whenExecutingCommand(key: "memory")

        try thenResultIsSuccess(result)
        XCTAssertEqual(bridge.registeredKeys, ["memory"])
        await whenUnregistering(replacementHandle)
        thenResultIsCommandNotFound(await whenExecutingCommand(key: "memory"))
    }

    func testReplacingCommandDoesNotInterruptAnExecutionThatWasAlreadyAdmitted() async throws {
        let firstExecutionStarted = expectation(description: "first execution started")
        let allowFirstExecutionToFinish = AsyncGate()
        let originalHandle = await givenRegisteredCommand(key: "memory") { _ in
            firstExecutionStarted.fulfill()
            await allowFirstExecutionToFinish.wait()
            return .success(CommandResult(context: ["source": "first"]))
        }

        async let activeResult = whenExecutingCommand(key: "memory")
        await fulfillment(of: [firstExecutionStarted])
        _ = await givenRegisteredCommand(key: "memory") { _ in
            return .success(CommandResult(context: ["source": "second"]))
        }

        thenResultIsBusy(await whenExecutingCommand(key: "memory"))
        whenOpeningGate(allowFirstExecutionToFinish)

        try thenResultIsSuccess(await activeResult, context: ["source": "first"])
        try thenResultIsSuccess(await whenExecutingCommand(key: "memory"), context: ["source": "second"])
        await whenUnregistering(originalHandle)
        try thenResultIsSuccess(await whenExecutingCommand(key: "memory"), context: ["source": "second"])
    }

    func testExecutionsOfDifferentCommandsCanOverlap() async throws {
        let executionsStarted = expectation(description: "both executions started")
        executionsStarted.expectedFulfillmentCount = 2
        let allowExecutionsToFinish = AsyncGate()
        let currentConcurrentExecutions = LockedValue(0)
        let maximumConcurrentExecutions = LockedValue(0)

        let handler: CommandHandler = { _ in
            let current = currentConcurrentExecutions.modify { value in
                value += 1
                return value
            }
            maximumConcurrentExecutions.modify { value in
                value = max(value, current)
            }
            executionsStarted.fulfill()
            await allowExecutionsToFinish.wait()
            currentConcurrentExecutions.modify { $0 -= 1 }
            return .success(CommandResult())
        }
        await givenRegisteredCommand(key: "first", handler: handler)
        await givenRegisteredCommand(key: "second", handler: handler)

        async let first = whenExecutingCommand(key: "first")
        async let second = whenExecutingCommand(key: "second")
        await fulfillment(of: [executionsStarted])

        whenOpeningGate(allowExecutionsToFinish)

        try thenResultIsSuccess(await first)
        try thenResultIsSuccess(await second)
        thenMaximumConcurrentExecutionsIs(maximumConcurrentExecutions, expected: 2)
    }

    func testBusyRejectionDoesNotConsumeAGlobalConcurrencySlot() async throws {
        let firstExecutionStarted = expectation(description: "first execution started")
        let allowFirstExecutionToFinish = AsyncGate()
        let registry = CommandRegistry(maxConcurrentExecutions: 2)
        let target = CommandsTarget(registry: registry)
        _ = await registry.register(key: "first", handler: { _ in
            firstExecutionStarted.fulfill()
            await allowFirstExecutionToFinish.wait()
            return .success(CommandResult())
        }, target: target)
        _ = await registry.register(key: "second", handler: { _ in .success(CommandResult()) }, target: target)

        async let firstExecution = registry.execute(key: "first", arguments: [:])
        await fulfillment(of: [firstExecutionStarted])

        thenResultIsBusy(await registry.execute(key: "first", arguments: [:]))
        try thenResultIsSuccess(await registry.execute(key: "second", arguments: [:]))
        whenOpeningGate(allowFirstExecutionToFinish)
        try thenResultIsSuccess(await firstExecution)
    }

    func testUnregisteringCommandDoesNotInterruptAnExecutionThatWasAlreadyAdmitted() async throws {
        let firstExecutionStarted = expectation(description: "first execution started")
        let allowFirstExecutionToFinish = AsyncGate()
        let handle = await givenRegisteredCommand(key: "serial") { _ in
            firstExecutionStarted.fulfill()
            await allowFirstExecutionToFinish.wait()
            return .success(CommandResult())
        }

        async let activeResult = whenExecutingCommand(key: "serial")
        await fulfillment(of: [firstExecutionStarted])

        await whenUnregistering(handle)
        whenOpeningGate(allowFirstExecutionToFinish)

        try thenResultIsSuccess(await activeResult)
        thenResultIsCommandNotFound(await whenExecutingCommand(key: "serial"))
    }

    func testUnregisteringCommandByKeyPreventsFutureExecutions() async {
        await givenRegisteredCommand(key: "memory") { _ in .success(CommandResult()) }

        let wasUnregistered = await whenUnregisteringCommand(key: "memory")

        XCTAssertTrue(wasUnregistered)
        let result = await whenExecutingCommand(key: "memory")

        thenResultIsCommandNotFound(result)
    }

    func testUnregisteringAnUnknownCommandReportsNoRegistrationWasRemoved() async {
        let wasUnregistered = await whenUnregisteringCommand(key: "missing")

        XCTAssertFalse(wasUnregistered)
    }

    func testExecutionIsRejectedWhenTheGlobalConcurrencyLimitIsReached() async throws {
        let executionsStarted = expectation(description: "maximum executions started")
        executionsStarted.expectedFulfillmentCount = 10
        let allowExecutionsToFinish = AsyncGate()
        let registry = CommandRegistry(maxConcurrentExecutions: 10)
        let target = CommandsTarget(registry: registry)
        for index in 0 ..< 10 {
            _ = await registry.register(key: "command-\(index)", handler: { _ in
                executionsStarted.fulfill()
                await allowExecutionsToFinish.wait()
                return .success(CommandResult())
            }, target: target)
        }
        _ = await registry.register(key: "overflow", handler: { _ in
            .success(CommandResult())
        }, target: target)

        let activeExecutions = (0 ..< 10).map { index in
            Task { await registry.execute(key: "command-\(index)", arguments: [:]) }
        }
        await fulfillment(of: [executionsStarted])

        let result = await registry.execute(key: "overflow", arguments: [:])

        thenResultFails(result, message: "Maximum command concurrency reached")
        whenOpeningGate(allowExecutionsToFinish)
        for execution in activeExecutions {
            try thenResultIsSuccess(await execution.value)
        }
    }

    func testReleasesTheGlobalConcurrencySlotWhenAnExecutionFinishes() async throws {
        let executionStarted = expectation(description: "execution started")
        let allowExecutionToFinish = AsyncGate()
        let registry = CommandRegistry(maxConcurrentExecutions: 1)
        let target = CommandsTarget(registry: registry)
        _ = await registry.register(key: "first", handler: { _ in
            executionStarted.fulfill()
            await allowExecutionToFinish.wait()
            return .success(CommandResult())
        }, target: target)
        _ = await registry.register(key: "second", handler: { _ in .success(CommandResult()) }, target: target)

        async let activeExecution = registry.execute(key: "first", arguments: [:])
        await fulfillment(of: [executionStarted])

        thenResultFails(
            await registry.execute(key: "second", arguments: [:]),
            message: "Maximum command concurrency reached"
        )
        whenOpeningGate(allowExecutionToFinish)
        try thenResultIsSuccess(await activeExecution)
        try thenResultIsSuccess(await registry.execute(key: "second", arguments: [:]))
    }
}

private extension CommandRegistryTests {
    func makeBuiltins(memoryDumpEnabled: Bool = true) -> [CommandRegistry.Builtin] {
        logger.mockRuntimeVariable(.memoryDumpEnabled, with: memoryDumpEnabled)
        return BuiltinCommands.make(screenshot: nil, memoryDump: MemoryDumpCommand(logger: logger))
    }

    @discardableResult
    func givenRegisteredCommand(key: String, handler: @escaping CommandHandler) async -> CommandHandle {
        await sut.register(key: key, handler: handler, target: target)
    }

    func whenRegisteringCommand(key: String) async -> CommandHandle {
        await sut.register(key: key, handler: { _ in .success(CommandResult()) }, target: target)
    }

    func whenExecutingCommand(
        key: String,
        arguments: CommandArguments = [:]
    ) async -> Result<CommandResult, CommandError> {
        await sut.execute(key: key, arguments: arguments)
    }

    func whenUnregistering(_ handle: CommandHandle) async {
        await handle.unregister()
    }

    func whenUnregisteringCommand(key: String) async -> Bool {
        await sut.unregister(key: key)
    }

    func whenOpeningGate(_ gate: AsyncGate) {
        gate.open()
    }

    func thenResultIsSuccess(
        _ result: Result<CommandResult, CommandError>,
        context: [String: String] = [:],
        file: StaticString = #filePath,
        line: UInt = #line
    ) throws {
        let commandResult = try result.get()
        XCTAssertEqual(commandResult.context, context, file: file, line: line)
    }

    func thenResultIsCommandNotFound(_ result: Result<CommandResult, CommandError>) {
        XCTAssertEqual(result, .failure(.notFound))
    }

    func thenResultIsBusy(_ result: Result<CommandResult, CommandError>) {
        XCTAssertEqual(result, .failure(.alreadyExecuting))
    }

    func thenResultFails(_ result: Result<CommandResult, CommandError>, message: String) {
        guard case let .failure(error) = result else {
            return XCTFail("Expected command failure")
        }
        XCTAssertEqual(error.message, message)
    }

    func thenMaximumConcurrentExecutionsIs(_ value: LockedValue<Int>, expected: Int) {
        XCTAssertEqual(value.value, expected)
    }

    func thenInvocationCountIs(_ value: LockedValue<Int>, expected: Int) {
        XCTAssertEqual(value.value, expected)
    }
}

private final class CommandRegistrationRecorder: CommandRegistrationBridging, @unchecked Sendable {
    private let lock = NSLock()
    private var underlyingRegisteredKeys = Set<String>()
    private var underlyingEvents = [String]()

    var registeredKeys: Set<String> {
        lock.lock()
        defer { lock.unlock() }
        return underlyingRegisteredKeys
    }

    var events: [String] {
        lock.lock()
        defer { lock.unlock() }
        return underlyingEvents
    }

    func registerCommand(key: String, target _: CommandsTarget) {
        lock.lock()
        defer { lock.unlock() }
        underlyingRegisteredKeys.insert(key)
        underlyingEvents.append("register:\(key)")
    }

    func unregisterCommand(key: String) {
        lock.lock()
        defer { lock.unlock() }
        underlyingRegisteredKeys.remove(key)
        underlyingEvents.append("unregister:\(key)")
    }
}

private final class LockedValue<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var underlyingValue: Value

    init(_ value: Value) {
        underlyingValue = value
    }

    var value: Value {
        lock.lock()
        defer { lock.unlock() }
        return underlyingValue
    }

    @discardableResult
    func modify<Result>(_ body: (inout Value) -> Result) -> Result {
        lock.lock()
        defer { lock.unlock() }
        return body(&underlyingValue)
    }
}

private actor AsyncGate {
    private var continuations = [CheckedContinuation<Void, Never>]()
    private var isOpen = false

    func wait() async {
        guard !isOpen else {
            return
        }
        await withCheckedContinuation { continuations.append($0) }
    }

    nonisolated func open() {
        Task { await self.openFromTask() }
    }

    private func openFromTask() {
        isOpen = true
        continuations.forEach { $0.resume() }
        continuations.removeAll()
    }
}
