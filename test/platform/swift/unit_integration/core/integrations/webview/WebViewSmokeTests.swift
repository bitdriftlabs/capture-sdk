// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@testable import Capture
import CaptureMocks
import WebKit
import XCTest

@MainActor
final class WebViewSmokeTests: XCTestCase {
    private static let server = LocalHTTPServer { path in
        if path == "/probe" {
            return ("text/plain", Data("ok".utf8))
        }
        return ("text/html", Data(Fixture.html.utf8))
    }

    private let bridge = MockLoggerBridging()
    private var webView: WKWebView?

    override func setUp() {
        super.setUp()
        WebViewIntegration.shared.disableWebViewSwizzling()
    }

    override func tearDown() {
        self.webView?.stopLoading()
        self.webView = nil
        WebViewIntegration.shared.disableWebViewSwizzling()
        super.tearDown()
    }

    func testAutomaticInstrumentationDeliversDocumentStartEvents() throws {
        let logger = try self.makeLogger()
        Integration.webView().start(with: logger, disableSwizzling: false)
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())

        try self.loadAndAssert(view)
    }

    func testManualInstrumentationDeliversOneSetOfEventsPerDocument() throws {
        let logger = try self.makeLogger()
        Integration.webView().start(with: logger, disableSwizzling: true)
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        logger.instrument(webView: view)
        logger.instrument(webView: view)

        let offset = try self.loadAndAssert(view)
        view.reload()
        let reloaded = try self.waitForDocument(startingAt: offset)
        try self.assertPageEvents(reloaded, path: "/next")
    }

    func testAutomaticInstrumentationCapturesAllQueryParameters() throws {
        try self.assertQueryCapture(.all, expectedQuery: Fixture.query, manual: false)
    }

    func testAutomaticInstrumentationCapturesAllowedQueryParameters() throws {
        try self.assertQueryCapture(.allowList(["page"]), expectedQuery: "page=1", manual: false)
    }

    func testManualInstrumentationCapturesAllQueryParameters() throws {
        try self.assertQueryCapture(.all, expectedQuery: Fixture.query, manual: true)
    }

    func testManualInstrumentationCapturesAllowedQueryParameters() throws {
        try self.assertQueryCapture(.allowList(["page"]), expectedQuery: "page=1", manual: true)
    }

    func testInjectedConfigurationDisablesConsoleCapture() throws {
        let logger = try self.makeLogger()
        let configuration = WKWebViewConfiguration()
        WebViewInstrumenter.make(
            loggingProvider: WebViewLoggingProvider(logger: logger),
            instrumentationConfig: WebViewScriptConfiguration(captureConsoleLogs: false)
        ).captureInstrument(configuration)
        let view = WKWebView(frame: .zero, configuration: configuration)

        try self.loadAndAssert(view, captureConsole: false)
    }

    private func makeLogger() throws -> Logger {
        try Logger.testLogger(loggerBridgingFactoryProvider: MockLoggerBridgingFactory(logger: self.bridge))
    }

    private func assertQueryCapture(
        _ policy: WebViewQueryParameters,
        expectedQuery: String,
        manual: Bool
    ) throws {
        let logger = try self.makeLogger()
        Integration.webView(captureQueryParameters: policy).start(with: logger, disableSwizzling: manual)
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        if manual {
            logger.instrument(webView: view)
        }
        try self.loadAndAssert(view, capturedQuery: expectedQuery)
    }

    @discardableResult
    private func loadAndAssert(
        _ view: WKWebView,
        captureConsole: Bool = true,
        capturedQuery: String? = nil
    ) throws -> Int {
        self.webView = view
        let offset = self.bridge.logs.count
        view.load(URLRequest(url: Self.server.url(path: "/start", query: Fixture.query)))
        let logs = try self.waitForDocument(startingAt: offset)
        try self.assertPageEvents(logs, path: "/start", captureConsole: captureConsole, capturedQuery: capturedQuery)
        return offset + logs.count
    }

    private func waitForDocument(startingAt offset: Int) throws -> [MockLoggerBridging.Log] {
        let bridge = self.bridge
        let completed = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                bridge.logs.dropFirst(offset).contains { $0.message == Fixture.doneMessage }
            },
            object: nil
        )
        XCTAssertEqual(
            XCTWaiter.wait(for: [completed], timeout: 20),
            .completed,
            "WebView fixture did not complete"
        )
        let logs = bridge.logs.dropFirst(offset)
        let end = try XCTUnwrap(logs.firstIndex { $0.message == Fixture.doneMessage })
        return Array(logs[...end])
    }

    private func assertPageEvents(
        _ logs: [MockLoggerBridging.Log],
        path: String,
        captureConsole: Bool = true,
        capturedQuery: String? = nil
    ) throws {
        let url = Self.server.url(path: path, query: capturedQuery).absoluteString
        let initialized = logs.indices.filter { logs[$0].message == "webview.initialized" }
        XCTAssertEqual(initialized.count, 1)
        let readyIndex = try XCTUnwrap(initialized.first)
        let ready = logs[readyIndex]
        XCTAssertEqual(ready.field("_url"), url)
        XCTAssertEqual(ready.field("_query"), capturedQuery)
        let config = try XCTUnwrap(ready.field("_config"))
        let flags = try JSONSerialization.jsonObject(with: Data(config.utf8)) as? [String: Any]
        XCTAssertEqual(flags?["captureConsoleLogs"] as? Bool, captureConsole)

        let initialPage = try XCTUnwrap(logs.first { $0.isPageView("start", url: url) })
        let initialSpan = try XCTUnwrap(initialPage.field("_span_id"))
        let inlineLogs = logs.indices.filter {
            logs[$0].message == "webview.console" && logs[$0].field("_message") == Fixture.inlineMessage
        }
        XCTAssertEqual(inlineLogs.count, captureConsole ? 1 : 0)
        if captureConsole {
            let inlineIndex = try XCTUnwrap(inlineLogs.first)
            XCTAssertLessThan(readyIndex, inlineIndex)
            XCTAssertEqual(logs[inlineIndex].field("_span_parent_id"), initialSpan)
        }

        // The fetch wrapper keeps the relative URL. Resource Timing entries use an absolute URL.
        let fetchIndices = logs.indices.filter {
            logs[$0].field("_path") == "/probe" && logs[$0].field("_host") == nil
        }
        let requests = fetchIndices.filter { logs[$0].message == "HTTPRequest" }
        let responses = fetchIndices.filter { logs[$0].message == "HTTPResponse" }
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(responses.count, 1)
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(logs[request].field("_span_parent_id"), initialSpan)
        XCTAssertEqual(logs[request].field("_query"), capturedQuery)
        let response = try XCTUnwrap(responses.first)
        XCTAssertEqual(logs[response].field("_span_parent_id"), initialSpan)
        XCTAssertEqual(logs[response].field("_status_code"), "200")

        if path == "/start" {
            let nextURL = Self.server.url(path: "/next").absoluteString
            let next = try XCTUnwrap(logs.firstIndex { $0.isPageView("start", url: nextURL) })
            let ended = try XCTUnwrap(logs.firstIndex {
                $0.field("_span_type") == "end" && $0.field("_span_id") == initialSpan
            })
            XCTAssertNotEqual(logs[next].field("_span_id"), initialSpan)
            XCTAssertLessThan(ended, next)
            XCTAssertLessThan(next, request)
        }
    }
}

private extension MockLoggerBridging.Log {
    func field(_ name: String) -> String? {
        self.fields?.first { $0.key == name }?.data as? String
    }

    func isPageView(_ type: String, url: String) -> Bool {
        self.field("_span_name") == "webview.pageView"
            && self.field("_span_type") == type
            && self.field("_url") == url
    }
}

private enum Fixture {
    static let inlineMessage = "webview fixture first inline script"
    static let doneMessage = "webview fixture complete"
    static let query = "page=1&token=private"
    static let html = """
    <!doctype html><html><head><script>
    console.info('\(inlineMessage)');
    const loaded = new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
    const response = fetch('/probe?\(query)', { cache: 'no-store' }).then(result => result.text());
    if (location.pathname === '/start') history.pushState({}, '', '/next');
    Promise.all([loaded, response]).then(() => {
        window.bitdrift.log('info', '\(doneMessage)', {});
    });
    </script></head><body></body></html>
    """
}
