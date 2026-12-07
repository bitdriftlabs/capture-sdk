// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import Capture
import Flutter
import UIKit

public class CaptureFlutterPlugin: NSObject, FlutterPlugin {
    public static func register(with registrar: FlutterPluginRegistrar) {
        let channel = FlutterMethodChannel(
            name: "io.bitdrift.capture_flutter",
            binaryMessenger: registrar.messenger()
        )
        let instance = CaptureFlutterPlugin()
        registrar.addMethodCallDelegate(instance, channel: channel)
    }

    private var activeSpans: [String: Any] = [:]
    private var sessionInitCallback: FlutterResult?
    private lazy var methods: [String: (FlutterMethodCall, @escaping FlutterResult) -> Void] = [
        "addField": addField,
        "awaitSessionUpdate": awaitSessionUpdate,
        "clearEntityId": clearEntityId,
        "createTemporaryDeviceCode": createTemporaryDeviceCode,
        "endSpan": endSpan,
        "getDeviceId": getDeviceId,
        "getPreviousRunInfo": getPreviousRunInfo,
        "getSdkStatus": getSdkStatus,
        "getSessionId": getSessionId,
        "getSessionUrl": getSessionUrl,
        "log": log,
        "logAppLaunchTTI": logAppLaunchTTI,
        "logNetworkRequest": logNetworkRequest,
        "logNetworkResponse": logNetworkResponse,
        "logScreenView": logScreenView,
        "removeField": removeField,
        "setEntityId": setEntityId,
        "setFeatureFlagExposure": setFeatureFlagExposure,
        "setSleepMode": setSleepMode,
        "start": start,
        "startNewSession": startNewSession,
        "startSpan": startSpan,
        "updateReplayRects": updateReplayRects,
    ]

    public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let method = methods[call.method] else {
            result(FlutterMethodNotImplemented)
            return
        }
        method(call, result)
    }

    private func start(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let apiKey = args["apiKey"] as? String else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing apiKey", details: nil))
            return
        }
        let apiUrlString = args["apiUrl"] as? String ?? "https://api.bitdrift.io"
        guard let apiUrl = URL(string: apiUrlString) else {
            result(FlutterError(code: "INVALID_ARGS", message: "Invalid apiUrl", details: nil))
            return
        }
        let enableSessionReplay = args["enableSessionReplay"] as? Bool ?? false
        let sessionReplayConfiguration = enableSessionReplay
            ? SessionReplayConfiguration(categorizers: ["FlutterView": AnnotatedView(.ignore)])
            : nil
        let configuration = Configuration(
            sessionReplayConfiguration: sessionReplayConfiguration,
            sleepMode: Self.sleepMode(args["sleepMode"] as? String),
            enableFatalIssueReporting: args["enableFatalIssueReporting"] as? Bool ?? true,
            apiURL: apiUrl
        )
        let initialFields = (args["initialFields"] as? [String: String]) ?? [:]

        Logger.start(
            withAPIKey: apiKey,
            sessionConfiguration: SessionConfiguration(
                initialSessionID: args["initialSessionId"] as? String,
                inactivityTimeout: args["inactivityTimeout"] as? TimeInterval,
                onSessionIDChanged: { sessionID in
                    self.sessionInitCallback?(sessionID)
                },
                ),
            configuration: configuration,
            initialFields: initialFields
        )
        result(true)
    }

    private func log(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let message = args["message"] as? String,
              let levelStr = args["level"] as? String else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing params", details: nil))
            return
        }
        let fields = (args["fields"] as? [String: String]) ?? [:]
        switch levelStr {
        case "trace": Logger.logTrace(message, fields: fields)
        case "debug": Logger.logDebug(message, fields: fields)
        case "info": Logger.logInfo(message, fields: fields)
        case "warning": Logger.logWarning(message, fields: fields)
        case "error": Logger.logError(message, fields: fields)
        default: Logger.logInfo(message, fields: fields)
        }
        result(nil)
    }

    // Caches a future which will be completed the next time a session is created
    private func awaitSessionUpdate(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        sessionInitCallback = result
    }

    private func createTemporaryDeviceCode(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        Logger.createTemporaryDeviceCode { deviceCodeResult in
            switch deviceCodeResult {
            case .success(let deviceCode):
                result(deviceCode)
            case .failure(let error):
                result(FlutterError(code: "DEVICE_CODE_ERROR", message: error.localizedDescription, details: nil))
            }
        }
    }

    private func logScreenView(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let screenName = args["screenName"] as? String else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing screenName", details: nil))
            return
        }
        Logger.logScreenView(screenName: screenName)
        result(nil)
    }

    private func startSpan(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let name = args["name"] as? String else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing name", details: nil))
            return
        }
        let levelStr = args["level"] as? String ?? "info"
        let level: Capture.LogLevel
        switch levelStr {
        case "trace": level = .trace
        case "debug": level = .debug
        case "warning": level = .warning
        case "error": level = .error
        default: level = .info
        }
        let fields = (args["fields"] as? [String: String]) ?? [:]
        if let span = Logger.startSpan(name: name, level: level, fields: fields) {
            let spanId = "\(ObjectIdentifier(span as AnyObject).hashValue)"
            activeSpans[spanId] = span
            result(spanId)
        } else {
            result(nil)
        }
    }

    private func endSpan(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let spanId = args["spanId"] as? String else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing spanId", details: nil))
            return
        }
        if let span = activeSpans.removeValue(forKey: spanId) as? Span {
            let success = args["success"] as? Bool ?? true
            if success {
                span.end(.success)
            } else {
                span.end(.failure)
            }
        }
        result(nil)
    }

    private func updateReplayRects(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let rectsData = args["rects"] as? FlutterStandardTypedData else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing rects", details: nil))
            return
        }

        let values: [Int32] = rectsData.data.withUnsafeBytes { Array($0.bindMemory(to: Int32.self)) }
        var rects: [(frame: CGRect, type: ViewType)] = []
        rects.reserveCapacity(values.count / 5)
        var index = 0
        while index + 4 < values.count {
            if let type = ViewType(rawValue: UInt8(truncatingIfNeeded: values[index])) {
                let frame = CGRect(
                    x: CGFloat(values[index + 1]),
                    y: CGFloat(values[index + 2]),
                    width: CGFloat(values[index + 3]),
                    height: CGFloat(values[index + 4])
                )
                rects.append((frame, type))
            }
            index += 5
        }

        let windows = UIApplication.shared.connectedScenes.flatMap { ($0 as? UIWindowScene)?.windows ?? [] }
        FlutterReplayOverlayView.attached(in: windows)?.update(rects: rects)
        result(nil)
    }

    private func getSessionId(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        result(Logger.sessionID)
    }

    private func getSessionUrl(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        result(Logger.sessionURL)
    }

    private func getDeviceId(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        result(Logger.deviceID)
    }

    private func startNewSession(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        Logger.startNewSession()
        result(nil)
    }

    private func getSdkStatus(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        let status = Logger.getSdkStatus()
        let stateName: String
        switch status.initializationState {
        case .notStarted: stateName = "NOT_STARTED"
        case .loaded: stateName = "LOADED"
        case .running: stateName = "RUNNING"
        case .disabled: stateName = "DISABLED"
        @unknown default: stateName = "UNKNOWN"
        }
        result([
            "initializationState": stateName,
            "lastHandshakeTime": status.lastHandshakeTime?.timeIntervalSince1970,
            "lastConfigDeliveryTime": status.lastConfigDeliveryTime?.timeIntervalSince1970,
        ] as [String: Any?])
    }

    private func addField(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let key = args["key"] as? String,
              let value = args["value"] as? String else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing key/value", details: nil))
            return
        }
        Logger.addField(withKey: key, value: value)
        result(nil)
    }

    private func removeField(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let key = args["key"] as? String else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing key", details: nil))
            return
        }
        Logger.removeField(withKey: key)
        result(nil)
    }

    private func setEntityId(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let entityId = args["entityId"] as? String else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing entityId", details: nil))
            return
        }
        Logger.setEntityID(entityId)
        result(nil)
    }

    private func clearEntityId(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        Logger.clearEntityID()
        result(nil)
    }

    private func logAppLaunchTTI(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let durationMs = args["durationMs"] as? NSNumber else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing durationMs", details: nil))
            return
        }
        Logger.logAppLaunchTTI(durationMs.doubleValue / 1000)
        result(nil)
    }

    private func logNetworkRequest(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any] else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing request", details: nil))
            return
        }
        Logger.shared?.log(Self.httpRequestInfo(args), file: nil, line: nil, function: nil)
        result(nil)
    }

    private func logNetworkResponse(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let request = args["request"] as? [String: Any] else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing response", details: nil))
            return
        }
        Logger.shared?.log(
            Self.httpResponseInfo(args, request: Self.httpRequestInfo(request)),
            file: nil,
            line: nil,
            function: nil
        )
        result(nil)
    }

    private func getPreviousRunInfo(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        result(Logger.previousRunInfo.map { info in
            [
                "hasFatallyTerminated": info.hasFatallyTerminated,
                "terminationReason": String(describing: info.terminationReason),
            ] as [String: Any]
        })
    }

    private func setSleepMode(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        let args = call.arguments as? [String: Any]
        Logger.setSleepMode(Self.sleepMode(args?["mode"] as? String))
        result(nil)
    }

    private func setFeatureFlagExposure(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        guard let args = call.arguments as? [String: Any],
              let name = args["name"] as? String else {
            result(FlutterError(code: "INVALID_ARGS", message: "Missing name", details: nil))
            return
        }
        if let variant = args["variant"] as? Bool {
            Logger.setFeatureFlagExposure(withName: name, variant: variant)
        } else {
            Logger.setFeatureFlagExposure(withName: name, variant: "\(args["variant"] ?? "")")
        }
        result(nil)
    }

    private static func sleepMode(_ name: String?) -> SleepMode {
        name == "enabled" ? .enabled : .disabled
    }

    private static func httpRequestInfo(_ args: [String: Any]) -> HTTPRequestInfo {
        let path = (args["path"] as? String).map {
            HTTPURLPath(value: $0, template: args["pathTemplate"] as? String)
        }
        return HTTPRequestInfo(
            method: args["method"] as? String ?? "GET",
            host: args["host"] as? String,
            path: path,
            query: args["query"] as? String,
            headers: args["headers"] as? [String: String],
            bytesExpectedToSendCount: (args["bytesExpectedToSendCount"] as? NSNumber)?.int64Value,
            spanID: args["spanId"] as? String ?? UUID().uuidString,
            extraFields: args["extraFields"] as? [String: String]
        )
    }

    private static func httpResponseInfo(_ args: [String: Any], request: HTTPRequestInfo) -> HTTPResponseInfo {
        let result: HTTPResponse.HTTPResult
        switch args["result"] as? String {
        case "success": result = .success
        case "canceled": result = .canceled
        default: result = .failure
        }

        var extraFields: Fields = [:]
        let optionalFields: [(String, Any?)] = [
            ("_error_type", args["errorType"]),
            ("_error_message", args["errorMessage"]),
            ("_request_body_bytes_sent_count", args["requestBodyBytesSentCount"]),
            ("_response_body_bytes_received_count", args["responseBodyBytesReceivedCount"]),
        ]
        for case let (key, value?) in optionalFields where !(value is NSNull) {
            extraFields[key] = "\(value)"
        }
        for (key, value) in (args["extraFields"] as? [String: String]) ?? [:] {
            extraFields[key] = value
        }

        return HTTPResponseInfo(
            requestInfo: request,
            response: HTTPResponse(
                result: result,
                headers: args["headers"] as? [String: String],
                statusCode: (args["statusCode"] as? NSNumber)?.intValue,
                error: nil
            ),
            duration: ((args["durationMs"] as? NSNumber)?.doubleValue ?? 0) / 1000,
            extraFields: extraFields
        )
    }
}
