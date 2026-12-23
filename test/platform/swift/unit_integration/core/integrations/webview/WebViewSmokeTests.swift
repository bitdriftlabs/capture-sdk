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
    private let bridge = MockLoggerBridging()
    private var server: LocalHTTPServer!
    private var webView: WKWebView?

    override func setUp() {
        super.setUp()
        WebViewIntegration.shared.disableWebViewSwizzling()
        self.server = LocalHTTPServer { path in
            if path == "/probe" {
                return ("text/plain", Data("ok".utf8))
            }
            return ("text/html", Data(Fixture.html.utf8))
        }
    }

    override func tearDown() {
        self.webView?.stopLoading()
        self.webView = nil
        self.server = nil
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
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        logger.instrument(webView: view)
        logger.instrument(webView: view)

        let offset = try self.loadAndAssert(view)
        view.reload()
        let reloaded = try self.waitForDocument(startingAt: offset)
        try self.assertPageEvents(reloaded, path: "/next")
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

    @discardableResult
    private func loadAndAssert(_ view: WKWebView, captureConsole: Bool = true) throws -> Int {
        self.webView = view
        let offset = self.bridge.logs.count
        view.load(URLRequest(url: self.server.url(path: "/start")))
        let logs = try self.waitForDocument(startingAt: offset)
        try self.assertPageEvents(logs, path: "/start", captureConsole: captureConsole)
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
        captureConsole: Bool = true
    ) throws {
        let url = self.server.url(path: path).absoluteString
        let initialized = logs.indices.filter { logs[$0].message == "webview.initialized" }
        XCTAssertEqual(initialized.count, 1)
        let readyIndex = try XCTUnwrap(initialized.first)
        let ready = logs[readyIndex]
        XCTAssertEqual(ready.field("_url"), url)
        let config = try XCTUnwrap(ready.field("_config"))
        let flags = try JSONDecoder().decode([String: Bool].self, from: Data(config.utf8))
        XCTAssertEqual(flags["captureConsoleLogs"], captureConsole)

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
        let response = try XCTUnwrap(responses.first)
        XCTAssertEqual(logs[response].field("_span_parent_id"), initialSpan)
        XCTAssertEqual(logs[response].field("_status_code"), "200")

        if path == "/start" {
            let nextURL = self.server.url(path: "/next").absoluteString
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
    static let html = """
    <!doctype html><html><head><script>
    console.info('\(inlineMessage)');
    const loaded = new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
    const response = fetch('/probe', { cache: 'no-store' }).then(result => result.text());
    if (location.pathname === '/start') history.pushState({}, '', '/next');
    Promise.all([loaded, response]).then(() => {
        window.bitdrift.log('info', '\(doneMessage)', {});
    });
    </script></head><body></body></html>
    """
}
