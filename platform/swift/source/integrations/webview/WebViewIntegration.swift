// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import Foundation
import WebKit

private extension Logging {
    func startWebViewSpan(
        name: String, level: LogLevel, fields: Fields?,
        startTimeInterval: TimeInterval?, parentSpanID: UUID?, spanID: UUID
    ) -> Span {
        if let spanIDLogger = self as? InternalSpanIDLogging {
            return spanIDLogger.startSpan(
                name: name, level: level, file: nil, line: nil, function: nil,
                fields: fields, startTimeInterval: startTimeInterval,
                parentSpanID: parentSpanID, spanID: spanID
            )
        }

        return startSpan(
            name: name, level: level, file: nil, line: nil, function: nil,
            fields: fields, startTimeInterval: startTimeInterval,
            parentSpanID: parentSpanID
        )
    }
}

extension Integration {
    /// - parameter disableSwizzling: Overrides the global swizzling setting, to disable swizzling in
    ///                               favor of manual instrumentation without affecting other
    ///                               integrations. Defaults to `nil`, which falls back to the global
    ///                               setting.
    ///
    /// - returns: The webview integration.
    public static func webView(disableSwizzling: Bool? = nil) -> Integration {
        webView(disableSwizzling: disableSwizzling, captureQueryParameters: .none)
    }

    /// Configures automatic URL collection for WebViews instrumented by Capture.
    ///
    /// - parameter disableSwizzling:       Overrides the global swizzling setting for this integration.
    /// - parameter captureQueryParameters: The query parameters to include in captured URLs.
    ///
    /// - returns: The WebView integration.
    public static func webView(
        disableSwizzling: Bool? = nil,
        captureQueryParameters: WebViewQueryParameters
    ) -> Integration {
        .init { logger, globalDisableSwizzling, _ in
            WebViewIntegration.shared.start(
                logger: logger,
                disableSwizzling: disableSwizzling ?? globalDisableSwizzling,
                captureQueryParameters: captureQueryParameters
            )
        }
    }
}

final class WebViewIntegration {
    private var hasBeenConfigured = Atomic(false)
    private let configuration = Atomic<(logger: Logging, script: WebViewScriptConfiguration)?>(nil)

    static let shared: WebViewIntegration = .init()

    func start(
        logger: Logging,
        disableSwizzling: Bool,
        captureQueryParameters: WebViewQueryParameters = .none
    ) {
        configuration.update { storedConfiguration in
            storedConfiguration = (
                logger,
                .init(captureQueryParameters: captureQueryParameters == .none ? nil : captureQueryParameters)
            )
        }

        hasBeenConfigured.update { hasSwizzled in
            guard !hasSwizzled, !disableSwizzling, logger.runtimeValue(.webviewSwizzling) else {
                return
            }

            hasSwizzled = true
            exchangeInstanceMethod(
                class: WKWebView.getClass(),
                selector: #selector(WKWebView.init(frame:configuration:)),
                with: #selector(WKWebView.cap_init(frame:configuration:))
            )
        }
    }

    func getLogger() -> Logging? {
        configuration.load()?.logger
    }

    func getScriptConfiguration() -> WebViewScriptConfiguration {
        configuration.load()?.script ?? .init()
    }
}

extension WebViewIntegration {
    /// Exchanging the method twice should in theory restore the original implementation.
    /// Note: This should only be used in tests.
    func disableWebViewSwizzling() {
        hasBeenConfigured.update { hasSwizzled in
            guard hasSwizzled else {
                return
            }

            hasSwizzled = false
            exchangeInstanceMethod(
                class: WKWebView.getClass(),
                selector: #selector(WKWebView.init(frame:configuration:)),
                with: #selector(WKWebView.cap_init(frame:configuration:))
            )
        }
    }
}

extension WKWebView {
    @objc
    func cap_init(frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        WebViewInstrumenter
            .make(
                loggingProvider: WebViewLoggingProvider(),
                instrumentationConfig: WebViewIntegration.shared.getScriptConfiguration()
            )
            .captureInstrument(configuration)

        let webView = cap_init(frame: frame, configuration: configuration)
        #if DEBUG
        if #available(iOS 16.4, *) {
            webView.isInspectable = true
        }
        #endif
        return webView
    }

    static func getClass() -> AnyClass {
        return WKWebView.self
    }
}

class ScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private static let maxRetainedPageViewSpanIDs = 256

    private let processingQueue: DispatchQueue
    private var loggingProvider: LoggingProvider?
    private var currentPageViewSpanID: String?
    private var activePageViewSpans = [String: Span]()
    private var nativePageViewSpanIDs = [String: UUID]()
    private var retainedPageViewSpanIDOrder = [String]()

    init(
        loggingProvider: LoggingProvider,
        processingQueue: DispatchQueue = DispatchQueue(label: "io.bitdrift.capture.webview.processing")
    ) {
        self.loggingProvider = loggingProvider
        self.processingQueue = processingQueue
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        let body = message.body
        processingQueue.async {
            do {
                guard let decodedMessage = try WebViewMessageParser.decode(from: body)
                        as? any WebViewLoggableMessage
                else {
                    return
                }

                let context = WebViewLoggingContext(
                    currentPageViewSpanID: self.currentPageViewSpanID,
                    nativePageViewSpanIDs: self.nativePageViewSpanIDs
                )

                if let action = decodedMessage.makeLoggingAction(context: context) {
                    self.execute(action: action)
                }
            } catch let exception {
                print(exception.localizedDescription)
            }
        }
    }

    // The switch intentionally keeps all bridge action dispatch in one place.
    // swiftlint:disable:next function_body_length
    private func execute(action: WebViewLoggingAction) {
        guard let logger = loggingProvider?.getLogging() else {
            return
        }

        switch action {
        case .log(let level, let message, let fields, let type):
            if let logger = logger as? Logger {
                logger.log(level: level, message: message, fields: fields, type: type)
            } else {
                logger.log(level: level, message: message, fields: fields)
            }
        case .network(let request, let response):
            logger.log(request, file: nil, line: nil, function: nil)
            logger.log(response, file: nil, line: nil, function: nil)
        case .startSpan(let id, let name, let level, let fields, let startTimeInterval, let parentSpanID):
            guard let spanID = UUID(uuidString: id) else {
                return
            }

            let span = logger.startWebViewSpan(
                name: name,
                level: level,
                fields: fields,
                startTimeInterval: startTimeInterval,
                parentSpanID: parentSpanID,
                spanID: spanID
            )
            activePageViewSpans[id] = span
            currentPageViewSpanID = id
            if span.id != spanID {
                if nativePageViewSpanIDs.updateValue(span.id, forKey: id) == nil {
                    retainedPageViewSpanIDOrder.append(id)
                }
                if retainedPageViewSpanIDOrder.count > Self.maxRetainedPageViewSpanIDs {
                    nativePageViewSpanIDs.removeValue(forKey: retainedPageViewSpanIDOrder.removeFirst())
                }
            }
        case .endSpan(let id, let result, let fields, let endTimeInterval):
            activePageViewSpans.removeValue(forKey: id)?.end(
                result,
                file: nil,
                line: nil,
                function: nil,
                fields: fields,
                endTimeInterval: endTimeInterval
            )

            if currentPageViewSpanID == id {
                currentPageViewSpanID = nil
            }
        case .completeSpan(
            let name,
            let level,
            let fields,
            let startTimeInterval,
            let endTimeInterval,
            let parentSpanID,
            let result
        ):
            logger.startSpan(
                name: name,
                level: level,
                file: nil,
                line: nil,
                function: nil,
                fields: fields,
                startTimeInterval: startTimeInterval,
                parentSpanID: parentSpanID
            ).end(
                result,
                file: nil,
                line: nil,
                function: nil,
                fields: fields,
                endTimeInterval: endTimeInterval
            )
        }
    }
}
