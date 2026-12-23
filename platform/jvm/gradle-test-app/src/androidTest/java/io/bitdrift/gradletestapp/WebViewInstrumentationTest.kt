// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")

package io.bitdrift.gradletestapp

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewFeature
import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import io.bitdrift.capture.Capture
import io.bitdrift.capture.CaptureJniLibrary
import io.bitdrift.capture.CaptureResult
import io.bitdrift.capture.CaptureRuntimeProvider
import io.bitdrift.capture.Configuration
import io.bitdrift.capture.IBridge
import io.bitdrift.capture.IRuntimeProvider
import io.bitdrift.capture.LoggerImpl
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.experimental.ExperimentalBitdriftApi
import io.bitdrift.capture.providers.session.SessionConfiguration
import io.bitdrift.capture.providers.session.SessionStrategy
import io.bitdrift.capture.webview.WebViewCapture
import io.bitdrift.capture.webview.WebViewCaptureInternals
import io.bitdrift.capture.webview.WebViewInstrumentationMode
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 29)
class WebViewInstrumentationTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val bridge = RecordingBridge()
    private lateinit var logger: LoggerImpl
    private var webView: WebView? = null

    @Before
    fun startCapture() {
        // The API 35 CI run must fail if the emulator cannot exercise document-start injection.
        var supportsDocumentStart = false
        instrumentation.runOnMainSync {
            supportsDocumentStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        }
        assertWithMessage("The emulator WebView must support document-start scripts").that(supportsDocumentStart).isTrue()
        Capture.Logger.start(
            apiKey = "webview-instrumentation-test",
            sessionStrategy = SessionStrategy.Configuration(SessionConfiguration()),
            configuration = Configuration(sessionReplayConfiguration = null, enableFatalIssueReporting = false),
            apiUrl = "http://127.0.0.1:1".toHttpUrl(),
            bridge = bridge,
            context = ApplicationProvider.getApplicationContext(),
        ) { result ->
            if (result is CaptureResult.Success) {
                logger = result.value as LoggerImpl
            }
        }
        check(::logger.isInitialized) { "Capture failed to start for the WebView instrumentation test" }
    }

    @After
    fun stopCapture() {
        instrumentation.runOnMainSync {
            webView?.destroy()
        }
        if (::logger.isInitialized) {
            logger.shutdown()
        }
        Capture.Logger.resetShared()
    }

    @Test
    fun automaticInstrumentationDeliversDocumentStartEvents() {
        openPage()
        assertPageEvents(bridge.readDocument(), expectedUrl = START_URL, mode = "automatic_full")
    }

    @Test
    @OptIn(ExperimentalBitdriftApi::class)
    fun manualInstrumentationDeliversOneSetOfEventsPerDocument() {
        openPage { view ->
            WebViewCapture.instrument(view)
            WebViewCapture.instrument(view)
        }
        assertPageEvents(bridge.readDocument(), expectedUrl = START_URL, mode = "manual")

        instrumentation.runOnMainSync { checkNotNull(webView).reload() }
        assertPageEvents(bridge.readDocument(), expectedUrl = NEXT_URL, mode = "manual", navigates = false)
    }

    @Test
    fun injectedConfigurationDisablesConsoleCapture() {
        openPage { view ->
            val runtime = object : IRuntimeProvider by CaptureRuntimeProvider {
                override fun isRuntimeFeatureEnabled(feature: RuntimeFeature): Boolean =
                    feature != RuntimeFeature.WEBVIEW_CONSOLE_LOGS && CaptureRuntimeProvider.isRuntimeFeatureEnabled(feature)
            }
            WebViewCaptureInternals.instrumentInternally(view, logger, runtime, WebViewInstrumentationMode.MANUAL)
        }
        assertPageEvents(bridge.readDocument(), expectedUrl = START_URL, mode = "manual", captureConsole = false)
    }

    private fun openPage(beforeLoad: (WebView) -> Unit = {}) {
        instrumentation.runOnMainSync {
            val view = WebView(ApplicationProvider.getApplicationContext())
            webView = view
            view.webViewClient =
                object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView,
                        request: WebResourceRequest,
                    ): WebResourceResponse {
                        val body = if (request.isForMainFrame) PAGE else "ok"
                        val mimeType = if (request.isForMainFrame) "text/html" else "text/plain"
                        return WebResourceResponse(mimeType, "UTF-8", body.byteInputStream())
                    }
                }
            beforeLoad(view)
            loadWebViewTestPage(view, START_URL)
        }
    }

    private fun assertPageEvents(
        logs: List<NativeLog>,
        expectedUrl: String,
        mode: String,
        captureConsole: Boolean = true,
        navigates: Boolean = true,
    ) {
        val initialized = logs.requireLog("bridgeReady") { it.message == "webview.initialized" }
        assertThat(initialized.fields["_url"]).isEqualTo(expectedUrl)
        assertThat(initialized.fields["_instrumentation_mode"]).isEqualTo(mode)
        assertThat(JSONObject(initialized.fields.getValue("_config")).getBoolean("captureConsoleLogs")).isEqualTo(captureConsole)

        val initialPage = logs.requireLog("initial page view") { it.isPageView("start", expectedUrl) }
        val initialSpan = initialPage.fields.getValue("_span_id")
        val inlineLogs = logs.filter { it.message == "webview.console" && it.fields["_message"] == INLINE_MESSAGE }
        assertThat(inlineLogs).hasSize(if (captureConsole) 1 else 0)
        if (captureConsole) {
            val inline = inlineLogs.single()
            assertThat(logs.indexOf(initialized)).isLessThan(logs.indexOf(inline))
            assertThat(inline.fields["_span_parent_id"]).isEqualTo(initialSpan)
        }

        // The fetch wrapper keeps the relative URL. Resource Timing entries use an absolute URL.
        val request = logs.requireLog("intercepted fetch request") {
            it.message == "HTTPRequest" && it.isFixtureFetch()
        }
        val response = logs.requireLog("intercepted fetch response") {
            it.message == "HTTPResponse" && it.isFixtureFetch()
        }
        assertThat(request.fields["_span_parent_id"]).isEqualTo(initialSpan)
        assertThat(response.fields["_span_parent_id"]).isEqualTo(initialSpan)
        assertThat(response.fields["_status_code"]).isEqualTo("200")
        if (navigates) {
            val ended = logs.requireLog("end of the initial page view") {
                it.fields["_span_type"] == "end" && it.fields["_span_id"] == initialSpan
            }
            val next = logs.requireLog("page view after navigation") { it.isPageView("start", NEXT_URL) }
            assertThat(next.fields["_span_id"]).isNotEqualTo(initialSpan)
            assertThat(logs.indexOf(ended)).isLessThan(logs.indexOf(next))
            assertThat(logs.indexOf(next)).isLessThan(logs.indexOf(request))
        }
    }

    private fun List<NativeLog>.requireLog(
        description: String,
        matches: (NativeLog) -> Boolean,
    ): NativeLog {
        val matchingLogs = filter(matches)
        assertWithMessage("Expected one %s log. Received: %s", description, this).that(matchingLogs).hasSize(1)
        return matchingLogs.single()
    }

    private data class NativeLog(val message: String, val fields: Map<String, String>) {
        fun isFixtureFetch(): Boolean = fields["_path"] == "/probe" && fields["_host"] == null

        fun isPageView(type: String, url: String): Boolean =
            fields["_span_name"] == "webview.pageView" && fields["_span_type"] == type && fields["_url"] == url
    }

    private class RecordingBridge : IBridge by CaptureJniLibrary {
        private val webViewLogs = LinkedBlockingQueue<NativeLog>()

        override fun writeLog(
            loggerId: Long,
            logType: Int,
            logLevel: Int,
            log: String,
            fieldKeys: Array<String>?,
            fieldValues: Array<String>?,
            matchingFieldKeys: Array<String>?,
            matchingFieldValues: Array<String>?,
            usePreviousProcessSessionId: Boolean,
            overrideOccurredAtUnixMilliseconds: Long,
        ) {
            val fields = fieldKeys.orEmpty().zip(fieldValues.orEmpty()).toMap()
            if (fields["_source"] == "webview" || log == DONE_MESSAGE) {
                webViewLogs.add(NativeLog(log, fields))
            }
            CaptureJniLibrary.writeLog(
                loggerId,
                logType,
                logLevel,
                log,
                fieldKeys,
                fieldValues,
                matchingFieldKeys,
                matchingFieldValues,
                usePreviousProcessSessionId,
                overrideOccurredAtUnixMilliseconds,
            )
        }

        fun readDocument(): List<NativeLog> =
            buildList {
                val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
                while (true) {
                    val log = checkNotNull(webViewLogs.poll(deadline - System.nanoTime(), TimeUnit.NANOSECONDS)) {
                        "WebView fixture did not complete. Received logs: $this"
                    }
                    if (log.message == DONE_MESSAGE) break
                    add(log)
                }
            }
    }

    private companion object {
        const val START_URL = "https://webview-smoke.test/start"
        const val NEXT_URL = "https://webview-smoke.test/next"
        const val INLINE_MESSAGE = "webview fixture first inline script"
        const val DONE_MESSAGE = "webview fixture complete"
        val PAGE = """
            <!doctype html><html><head><script>
            console.info('$INLINE_MESSAGE');
            const loaded = new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
            const response = fetch('/probe', { cache: 'no-store' }).then(result => result.text());
            if (location.pathname === '/start') history.pushState({}, '', '/next');
            Promise.all([loaded, response]).then(() => {
                window.bitdrift.log('info', '$DONE_MESSAGE', {});
            });
            </script></head><body></body></html>
        """.trimIndent()
    }
}
