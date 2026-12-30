// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.network.okhttp

import com.nhaarman.mockitokotlin2.any
import com.nhaarman.mockitokotlin2.argumentCaptor
import com.nhaarman.mockitokotlin2.mock
import com.nhaarman.mockitokotlin2.verify
import com.nhaarman.mockitokotlin2.whenever
import io.bitdrift.capture.Capture
import io.bitdrift.capture.ILogger
import io.bitdrift.capture.IRuntimeProvider
import io.bitdrift.capture.common.IClock
import io.bitdrift.capture.common.RuntimeStringConfig
import io.bitdrift.capture.network.HttpField
import io.bitdrift.capture.network.HttpRequestInfo
import io.bitdrift.capture.network.HttpResponseInfo
import io.bitdrift.capture.utils.toStringMap
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.Headers.Companion.toHeaders
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.mockito.MockedStatic
import org.mockito.Mockito
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InterruptedIOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.concurrent.TimeUnit

class CaptureOkHttpEventListenerFactoryTest {
    private val endpoint = "https://api.bitdrift.io/my_path/12345?my_query=my_value"
    private val clock: IClock = mock()
    private val logger: ILogger = mock()
    private val runtimeProvider: IRuntimeProvider = mock()

    private val call: Call = mock()

    private lateinit var captureMock: MockedStatic<Capture>

    @Before
    fun setUp() {
        captureMock = Mockito.mockStatic(Capture::class.java)
        captureMock.`when`<Any> { Capture.logger() }.thenReturn(logger)
    }

    @After
    fun tearDown() {
        captureMock.close()
    }

    @Test
    fun testRequestAndResponseReuseCommonInfo() {
        // ARRANGE
        val callStartTimeMs = 100L
        val dnsStartTimeMs = 110L
        val dnsEndTimeMs = 115L
        val connectStartTimeMs = 120L
        val tlsStartTimeMs = 125L
        val tlsEndTimeMs = 130L
        val connectEndTimeMs = 135L
        val requestHeadersEndTimeMs = 140L
        val requestBodyEndTimeMs = 145L
        val responseHeadersStartTimeMs = 150L
        val callEndtimeMs = 155L

        val callDurationMs = callEndtimeMs - callStartTimeMs
        val dnsDurationMs = dnsEndTimeMs - dnsStartTimeMs
        val tlsDurationMs = tlsEndTimeMs - tlsStartTimeMs
        val tcpDurationMs = tlsStartTimeMs - connectStartTimeMs
        val fetchInitDurationMs = dnsStartTimeMs - callStartTimeMs
        val responseLatencyMs = responseHeadersStartTimeMs - requestBodyEndTimeMs
        whenever(clock.elapsedRealtime()).thenReturn(
            callStartTimeMs,
            dnsStartTimeMs,
            dnsEndTimeMs,
            connectStartTimeMs,
            tlsStartTimeMs,
            tlsEndTimeMs,
            connectEndTimeMs,
            requestHeadersEndTimeMs,
            requestBodyEndTimeMs,
            responseHeadersStartTimeMs,
            callEndtimeMs,
        )

        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .header("foo", "bar")
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .header("response_header", "response_header_value")
                .protocol(Protocol.HTTP_1_1)
                .build()

        // ACT
        val factory = createListenerFactory()
        val listener = factory.create(call)

        listener.callStart(call)

        listener.dnsStart(call, "foo.com")
        listener.dnsEnd(call, "foo.com", listOf())

        listener.connectStart(call, InetSocketAddress.createUnresolved("foo.com", 443), Proxy.NO_PROXY)

        listener.secureConnectStart(call)
        listener.secureConnectEnd(call, handshake = null)

        listener.connectEnd(call, InetSocketAddress.createUnresolved("foo.com", 443), Proxy.NO_PROXY, null)

        listener.requestHeadersEnd(call, request)
        listener.requestBodyEnd(call, 4)

        listener.responseHeadersStart(call)
        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 234)

        listener.callEnd(call)

        // ASSERT
        val httpRequestInfoCapture = argumentCaptor<HttpRequestInfo>()
        verify(logger).log(httpRequestInfoCapture.capture())
        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpRequestInfo = httpRequestInfoCapture.firstValue
        val httpResponseInfo = httpResponseInfoCapture.firstValue
        // common request fields
        assertThat(httpRequestInfo.arrayFields["_span_name"].toString()).isEqualTo("_http")
        assertThat(httpRequestInfo.arrayFields["_host"].toString()).isEqualTo("api.bitdrift.io")
        assertThat(httpRequestInfo.arrayFields["_host"].toString())
            .isEqualTo(httpResponseInfo.arrayFields["_host"].toString())
        assertThat(httpRequestInfo.arrayFields["_method"].toString()).isEqualTo("POST")
        assertThat(httpResponseInfo.arrayFields["_method"].toString())
            .isEqualTo(httpRequestInfo.arrayFields["_method"].toString())
        assertThat(httpRequestInfo.arrayFields["_path"].toString()).isEqualTo("/my_path/12345")
        assertThat(httpResponseInfo.arrayFields["_path"].toString())
            .isEqualTo(httpRequestInfo.arrayFields["_path"].toString())
        assertThat(httpRequestInfo.arrayFields["_query"].toString()).isEqualTo("my_query=my_value")
        assertThat(httpResponseInfo.arrayFields["_query"].toString())
            .isEqualTo(httpRequestInfo.arrayFields["_query"].toString())
        assertThat(httpResponseInfo.arrayFields["_span_id"].toString())
            .isEqualTo(httpRequestInfo.arrayFields["_span_id"].toString())
        // request-only fields
        assertThat(httpRequestInfo.arrayFields["_request_body_bytes_expected_to_send_count"].toString()).isEqualTo("4")
        // request matching fields
        assertThat(httpRequestInfo.matchingArrayFields["_headers.foo"].toString()).isEqualTo("bar")
        // response-only fields
        assertThat(httpResponseInfo.arrayFields["_request_body_bytes_expected_to_send_count"]).isNull()
        assertThat(httpResponseInfo.arrayFields["_result"].toString()).isEqualTo("success")
        assertThat(httpResponseInfo.arrayFields["_status_code"].toString()).isEqualTo("200")
        assertThat(httpResponseInfo.arrayFields["_duration_ms"].toString()).isEqualTo(callDurationMs.toString())
        assertThat(httpResponseInfo.arrayFields["_dns_resolution_duration_ms"].toString()).isEqualTo(dnsDurationMs.toString())
        assertThat(httpResponseInfo.arrayFields["_tls_duration_ms"].toString()).isEqualTo(tlsDurationMs.toString())
        assertThat(httpResponseInfo.arrayFields["_tcp_duration_ms"].toString()).isEqualTo(tcpDurationMs.toString())
        assertThat(httpResponseInfo.arrayFields["_fetch_init_duration_ms"].toString()).isEqualTo(fetchInitDurationMs.toString())
        assertThat(httpResponseInfo.arrayFields["_response_latency_ms"].toString()).isEqualTo(responseLatencyMs.toString())
        assertThat(httpResponseInfo.arrayFields["_protocol"].toString()).isEqualTo("http/1.1")

        assertThat(httpResponseInfo.arrayFields["_request_body_bytes_sent_count"].toString()).isEqualTo("4")
        assertThat(httpResponseInfo.arrayFields["_response_body_bytes_received_count"].toString()).isEqualTo("234")

        assertThat(httpResponseInfo.arrayFields["_request_headers_bytes_count"].toString()).isEqualTo("10")
        assertThat(httpResponseInfo.arrayFields["_response_headers_bytes_count"].toString()).isEqualTo("40")
        // response matching fields
        assertThat(httpResponseInfo.matchingArrayFields["_request._headers.foo"].toString()).isEqualTo("bar")
        assertThat(httpResponseInfo.matchingArrayFields["_headers.response_header"].toString()).isEqualTo("response_header_value")
    }

    @Test
    fun testPathTemplateOverride() {
        // ARRANGE
        val requestTimeMs = 100L
        val responseTimeMs = 150L
        whenever(clock.elapsedRealtime()).thenReturn(requestTimeMs, responseTimeMs)

        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .header("foo", "bar")
                .header("x-capture-path-template", "/foo/<id>")
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .header("response_header", "response_header_value")
                .build()

        // ACT
        val factory = createListenerFactory()
        val listener = factory.create(call)

        listener.callStart(call)

        listener.dnsStart(call, "foo.com")
        listener.dnsEnd(call, "foo.com", listOf())

        listener.requestHeadersEnd(call, request)
        listener.requestBodyEnd(call, 4)

        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 234)

        listener.callEnd(call)

        // ASSERT

        val httpRequestInfoCapture = argumentCaptor<HttpRequestInfo>()
        verify(logger).log(httpRequestInfoCapture.capture())
        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpRequestInfo = httpRequestInfoCapture.firstValue
        val httpResponseInfo = httpResponseInfoCapture.firstValue

        assertThat(httpRequestInfo.arrayFields["_path"].toString()).isEqualTo("/my_path/12345")
        assertThat(httpResponseInfo.arrayFields["_path"].toString())
            .isEqualTo(httpRequestInfo.arrayFields["_path"].toString())
        assertThat(httpRequestInfo.arrayFields["_path_template"].toString()).isEqualTo("/foo/<id>")
        assertThat(httpResponseInfo.arrayFields["_path_template"].toString())
            .isEqualTo(httpRequestInfo.arrayFields["_path_template"].toString())
    }

    @Test
    fun testSuccessfulResponseWithNoDNSResolution() {
        // ARRANGE
        val requestTimeMs = 100L
        val responseTimeMs = 150L

        val callDurationMs = responseTimeMs - requestTimeMs

        whenever(clock.elapsedRealtime()).thenReturn(
            requestTimeMs,
            responseTimeMs,
        )

        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .header("foo", "bar")
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .header("response_header", "response_header_value")
                .build()

        // ACT
        val factory = createListenerFactory()
        val listener = factory.create(call)

        listener.callStart(call)

        listener.requestHeadersEnd(call, request)
        listener.requestBodyEnd(call, 4)

        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 234)

        listener.callEnd(call)

        // ASSERT
        val httpRequestInfoCapture = argumentCaptor<HttpRequestInfo>()
        verify(logger).log(httpRequestInfoCapture.capture())
        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpRequestInfo = httpRequestInfoCapture.firstValue
        val httpResponseInfo = httpResponseInfoCapture.firstValue

        assertThat(httpRequestInfo.arrayFields["_request_body_bytes_expected_to_send_count"].toString()).isEqualTo("4")
        assertThat(httpResponseInfo.arrayFields["_duration_ms"].toString()).isEqualTo(callDurationMs.toString())
        assertThat(httpResponseInfo.arrayFields["_dns_resolution_duration_ms"]).isNull()

        assertThat(httpResponseInfo.arrayFields["_request_body_bytes_sent_count"].toString()).isEqualTo("4")
        assertThat(httpResponseInfo.arrayFields["_response_body_bytes_received_count"].toString()).isEqualTo("234")
        assertThat(httpResponseInfo.arrayFields["_request_headers_bytes_count"].toString()).isEqualTo("10")
        assertThat(httpResponseInfo.arrayFields["_response_headers_bytes_count"].toString()).isEqualTo("40")
    }

    @Test
    fun testCacheHitLogsResponse() {
        val request =
            Request
                .Builder()
                .url(endpoint)
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .header("response_header", "response_header_value")
                .build()

        val listener = createListenerFactory().create(call)
        listener.callStart(call)
        listener.cacheHit(call, response)
        listener.callEnd(call)

        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(any<HttpRequestInfo>())
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpResponseInfo = httpResponseInfoCapture.firstValue
        assertThat(httpResponseInfo.arrayFields["_result"].toString()).isEqualTo("success")
        assertThat(httpResponseInfo.arrayFields["_status_code"].toString()).isEqualTo("200")
        assertThat(httpResponseInfo.arrayFields["_protocol"].toString()).isEqualTo("http/1.1")
        assertThat(httpResponseInfo.matchingArrayFields["_headers.response_header"].toString())
            .isEqualTo("response_header_value")
    }

    @Test
    fun testSatisfactionFailureLogsResponse() {
        val request =
            Request
                .Builder()
                .url(endpoint)
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_1_1)
                .code(504)
                .message("Unsatisfiable Request (only-if-cached)")
                .build()

        val listener = createListenerFactory().create(call)
        listener.callStart(call)
        listener.satisfactionFailure(call, response)
        listener.callEnd(call)

        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(any<HttpRequestInfo>())
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpResponseInfo = httpResponseInfoCapture.firstValue
        assertThat(httpResponseInfo.arrayFields["_result"].toString()).isEqualTo("failure")
        assertThat(httpResponseInfo.arrayFields["_status_code"].toString()).isEqualTo("504")
    }

    @Test
    fun testCacheConditionalHitLogsCachedResponse() {
        val request =
            Request
                .Builder()
                .url(endpoint)
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val networkResponse =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(304)
                .message("Not Modified")
                .build()

        val cachedResponse =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("OK")
                .header("response_header", "cached_value")
                .build()

        val listener = createListenerFactory().create(call)
        listener.callStart(call)
        listener.cacheConditionalHit(call, cachedResponse)
        listener.responseHeadersEnd(call, networkResponse)
        listener.cacheHit(call, cachedResponse)
        listener.callEnd(call)

        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(any<HttpRequestInfo>())
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpResponseInfo = httpResponseInfoCapture.firstValue
        assertThat(httpResponseInfo.arrayFields["_result"].toString()).isEqualTo("success")
        assertThat(httpResponseInfo.arrayFields["_status_code"].toString()).isEqualTo("200")
        assertThat(httpResponseInfo.matchingArrayFields["_headers.response_header"].toString())
            .isEqualTo("cached_value")
    }

    @Test
    fun testCacheConditionalHitThenCallFailedDoesNotLeakCachedResponse() {
        val request =
            Request
                .Builder()
                .url(endpoint)
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val cachedResponse =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("OK")
                .build()

        val listener = createListenerFactory().create(call)
        listener.callStart(call)
        listener.cacheConditionalHit(call, cachedResponse)
        listener.callFailed(call, IOException("network error"))

        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(any<HttpRequestInfo>())
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpResponseInfo = httpResponseInfoCapture.firstValue
        assertThat(httpResponseInfo.arrayFields["_result"].toString()).isEqualTo("failure")
        assertThat(httpResponseInfo.arrayFields["_protocol"]).isNull()
    }

    @Test
    fun testRequestAndErrorThrown() {
        // ARRANGE
        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .header("foo", "bar")
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .header("response_header", "response_header_value")
                .build()

        val errorMessage = "test error"
        val err = FileNotFoundException(errorMessage)

        // ACT
        val factory = createListenerFactory()
        val listener = factory.create(call)

        listener.callStart(call)

        listener.requestHeadersEnd(call, request)
        listener.requestBodyEnd(call, 4)

        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 234)

        listener.callFailed(call, err)

        // ASSERT
        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(any<HttpRequestInfo>())
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpResponseInfo = httpResponseInfoCapture.firstValue

        assertThat(httpResponseInfo.arrayFields["_result"].toString()).isEqualTo("failure")
        assertThat(httpResponseInfo.arrayFields["_error_type"].toString()).isEqualTo(err::javaClass.get().simpleName)
        assertThat(httpResponseInfo.arrayFields["_error_message"].toString()).isEqualTo(errorMessage)
    }

    @Test
    fun testRequestFailureBeforeResponseHeadersOmitsProtocol() {
        val request =
            Request
                .Builder()
                .url(endpoint)
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val listener = createListenerFactory().create(call)
        listener.callStart(call)
        listener.callFailed(call, FileNotFoundException("test error"))

        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(httpResponseInfoCapture.capture())

        assertThat(httpResponseInfoCapture.firstValue.arrayFields.toStringMap()).doesNotContainKey("_protocol")
    }

    @Test
    fun testRequestAndErrorThrownCanceled() {
        // ARRANGE
        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .header("foo", "bar")
                .build()
        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .header("response_header", "response_header_value")
                .build()

        val errorMessage = "test error"
        val err = InterruptedIOException(errorMessage)

        // ACT
        val factory = createListenerFactory()
        val listener = factory.create(call)

        listener.callStart(call)

        listener.requestHeadersEnd(call, request)
        listener.requestBodyEnd(call, 4)

        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 234)

        listener.callFailed(call, err)

        // ASSERT
        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(any<HttpRequestInfo>())
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpResponseInfo = httpResponseInfoCapture.firstValue

        assertThat(httpResponseInfo.arrayFields["_result"].toString()).isEqualTo("canceled")
        assertThat(httpResponseInfo.arrayFields["_error_type"].toString()).isEqualTo(err::javaClass.get().simpleName)
        assertThat(httpResponseInfo.arrayFields["_error_message"].toString()).isEqualTo(errorMessage)
    }

    @Test
    fun testCallCanceledByAppIsReportedAsCanceled() {
        val httpResponseInfo =
            executeFailingCall { chain ->
                chain.call().cancel()
                chain.proceed(chain.request())
            }

        assertThat(httpResponseInfo.arrayFields["_result"].toString()).isEqualTo("canceled")
        assertThat(httpResponseInfo.arrayFields["_error_type"].toString()).isEqualTo("IOException")
        assertThat(httpResponseInfo.arrayFields["_error_message"].toString()).isEqualTo("Canceled")
    }

    @Test
    fun testCallTimeoutIsReportedAsFailure() {
        val httpResponseInfo =
            executeFailingCall(callTimeoutMs = 50) { chain ->
                // OkHttp cancels the call by itself once the timeout is exceeded.
                while (!chain.call().isCanceled()) {
                    Thread.sleep(5)
                }
                chain.proceed(chain.request())
            }

        assertThat(httpResponseInfo.arrayFields["_result"].toString()).isEqualTo("failure")
        assertThat(httpResponseInfo.arrayFields["_error_type"].toString()).isEqualTo("InterruptedIOException")
        assertThat(httpResponseInfo.arrayFields["_error_message"].toString()).isEqualTo("timeout")
    }

    @Test
    fun testExtraHeadersSendCustomSpans() {
        // ARRANGE
        val headerFields =
            mapOf(
                "x-capture-span-key" to "gql",
                "x-capture-span-gql-name" to "mySpanName",
                "x-capture-span-gql-field-operation-name" to "myOperationName",
                "x-capture-span-gql-field-operation-id" to "myOperationId",
                "x-capture-span-gql-field-operation-type" to "query",
                "x-capture-path-template" to "gql-myOperationName",
            )
        val expectedSpanName = "_mySpanName"
        val expectedFields =
            mapOf(
                "_operation_name" to "myOperationName",
                "_operation_id" to "myOperationId",
                "_operation_type" to "query",
                "_path_template" to "gql-myOperationName",
            )

        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .headers(headerFields.toHeaders())
                .build()

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .header("response_header", "response_header_value")
                .build()

        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        // ACT
        val factory = createListenerFactory()
        val listener = factory.create(call)

        listener.callStart(call)

        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 234)

        listener.callEnd(call)

        // ASSERT
        val httpRequestInfoCapture = argumentCaptor<HttpRequestInfo>()
        verify(logger).log(httpRequestInfoCapture.capture())
        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpRequestInfo = httpRequestInfoCapture.firstValue
        val httpResponseInfo = httpResponseInfoCapture.firstValue

        assertThat(httpRequestInfo.arrayFields["_span_name"].toString()).isEqualTo(expectedSpanName)
        // validate all the extra headers are present as properly formatted fields
        assertThat(
            httpRequestInfo.arrayFields
                .toStringMap()
                .entries
                .containsAll(expectedFields.entries),
        ).isTrue()
        // validate all request fields are present in response
        assertThat(
            httpResponseInfo.arrayFields
                .toStringMap()
                .entries
                .containsAll(expectedFields.entries),
        ).isTrue()
    }

    @Test
    fun testTraceHeadersBecomeSpanFields() {
        val traceId = "0123456789abcdef0123456789abcdef"
        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .header("x-capture-span-key", "trace")
                .header("x-capture-span-trace-field-trace_id", traceId)
                .build()

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .build()

        whenever(call.request()).thenReturn(request)

        val factory = createListenerFactory()
        val listener = factory.create(call)

        listener.callStart(call)
        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 1)
        listener.callEnd(call)

        val requestInfoCapture = argumentCaptor<HttpRequestInfo>()
        verify(logger).log(requestInfoCapture.capture())
        val responseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(responseInfoCapture.capture())

        val requestInfo = requestInfoCapture.firstValue
        val responseInfo = responseInfoCapture.firstValue

        assertThat(requestInfo.arrayFields[TracePropagation.TRACE_ID_FIELD_KEY].toString()).isEqualTo(traceId)
        assertThat(responseInfo.arrayFields[TracePropagation.TRACE_ID_FIELD_KEY].toString()).isEqualTo(traceId)
    }

    @Test
    fun testDatadogIntakeRequestIsIgnored() {
        val request =
            Request
                .Builder()
                .url("https://app.datadoghq.com/api/v2/spans")
                .post("test".toRequestBody())
                .header("DD-API-KEY", "client-token")
                .header("DD-EVP-ORIGIN", "android")
                .header("DD-REQUEST-ID", "request-id")
                .build()

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(202)
                .message("accepted")
                .build()

        whenever(call.request()).thenReturn(request)

        val factory =
            createListenerFactory(
                propagationMode = TracePropagationMode.DD,
                ignoredRequestPathsCSV = "/api/v2/spans",
                ignoredRequestRequiredHeadersCSV = "DD-EVP-ORIGIN",
            )
        val listener = factory.create(call)

        listener.callStart(call)
        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 1)
        listener.callEnd(call)

        verify(logger, org.mockito.Mockito.never()).log(any<HttpRequestInfo>())
        verify(logger, org.mockito.Mockito.never()).log(any<HttpResponseInfo>())
    }

    @Test
    fun testDatadogModeUsesDatadogLinkableTraceIdForExistingW3CHeaders() {
        val w3cTraceId = "88c131f5a4a41657a4cc039862759571"
        val expectedDatadogTraceId = "11874870270490940785"
        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .header("traceparent", "00-$w3cTraceId-639ec5ab80cb312d-01")
                .build()

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .build()

        whenever(call.request()).thenReturn(request)

        val factory =
            CaptureOkHttpEventListenerFactory(
                targetEventListenerFactory = null,
                clock = clock,
                runtimeProvider =
                    runtimeProvider.also {
                        whenever(
                            it.getRuntimeStringConfigValue(RuntimeStringConfig.TRACE_PROPAGATION_MODE),
                        ).thenReturn(TracePropagationMode.DD.value)
                        whenever(
                            it.getRuntimeStringConfigValue(RuntimeStringConfig.NETWORK_REQUEST_IGNORE_PATHS_CSV),
                        ).thenReturn("")
                        whenever(
                            it.getRuntimeStringConfigValue(RuntimeStringConfig.NETWORK_REQUEST_IGNORE_REQUIRED_HEADERS_CSV),
                        ).thenReturn("")
                    },
                requestFieldProvider = OkHttpRequestFieldProvider { emptyMap() },
                responseFieldProvider = OkHttpResponseFieldProvider { emptyMap() },
            )
        val listener = factory.create(call)

        listener.callStart(call)
        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 1)
        listener.callEnd(call)

        val requestInfoCapture = argumentCaptor<HttpRequestInfo>()
        verify(logger).log(requestInfoCapture.capture())
        val responseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(responseInfoCapture.capture())

        val requestInfo = requestInfoCapture.firstValue
        val responseInfo = responseInfoCapture.firstValue

        assertThat(requestInfo.arrayFields[TracePropagation.TRACE_ID_FIELD_KEY].toString()).isEqualTo(expectedDatadogTraceId)
        assertThat(responseInfo.arrayFields[TracePropagation.TRACE_ID_FIELD_KEY].toString()).isEqualTo(expectedDatadogTraceId)
    }

    @Test
    fun testApolloHeadersSendGraphQlSpans() {
        // ARRANGE
        val headerFields =
            mapOf(
                "X-APOLLO-OPERATION-NAME" to "myOperationName",
                "X-APOLLO-OPERATION-ID" to "myOperationId",
                "X-APOLLO-OPERATION-TYPE" to "query",
            )
        val expectedSpanName = "_graphql"
        val expectedFields =
            mapOf(
                "_operation_name" to "myOperationName",
                "_operation_id" to "myOperationId",
                "_operation_type" to "query",
                "_path_template" to "gql-myOperationName",
            )

        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .headers(headerFields.toHeaders())
                .build()

        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .header("response_header", "response_header_value")
                .build()

        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        // ACT
        val factory = createListenerFactory()
        val listener = factory.create(call)

        listener.callStart(call)

        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 234)

        listener.callEnd(call)

        // ASSERT
        val httpRequestInfoCapture = argumentCaptor<HttpRequestInfo>()
        verify(logger).log(httpRequestInfoCapture.capture())
        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(httpResponseInfoCapture.capture())

        val httpRequestInfo = httpRequestInfoCapture.firstValue
        val httpResponseInfo = httpResponseInfoCapture.firstValue

        assertThat(httpRequestInfo.arrayFields["_span_name"].toString()).isEqualTo(expectedSpanName)
        // validate all the extra headers are present as properly formatted fields
        assertThat(
            httpRequestInfo.arrayFields
                .toStringMap()
                .entries
                .containsAll(expectedFields.entries),
        ).isTrue()
        // validate all request fields are present in response
        assertThat(
            httpResponseInfo.arrayFields
                .toStringMap()
                .entries
                .containsAll(expectedFields.entries),
        ).isTrue()
    }

    @Test
    fun testCustomFieldProviderAddsExtraFields() {
        // ARRANGE
        val requestMetadata = "1234"
        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .tag(requestMetadata)
                .build()
        val response =
            Response
                .Builder()
                .request(request)
                .protocol(Protocol.HTTP_2)
                .code(200)
                .message("message")
                .header("response_header", "response_header_value")
                .build()

        val call: Call = mock()
        whenever(call.request()).thenReturn(request)
        val requestFieldProvider =
            OkHttpRequestFieldProvider {
                mapOf("requestMetadata" to it.tag() as String)
            }
        val responseFieldProvider =
            OkHttpResponseFieldProvider { resp ->
                mapOf("responseMetadata" to resp.code.toString())
            }

        // ACT
        val factory =
            CaptureOkHttpEventListenerFactory(
                targetEventListenerFactory = null,
                clock = clock,
                runtimeProvider =
                    runtimeProvider.also {
                        whenever(
                            it.getRuntimeStringConfigValue(RuntimeStringConfig.TRACE_PROPAGATION_MODE),
                        ).thenReturn(TracePropagationMode.W3C.value)
                        whenever(
                            it.getRuntimeStringConfigValue(RuntimeStringConfig.NETWORK_REQUEST_IGNORE_PATHS_CSV),
                        ).thenReturn("")
                        whenever(
                            it.getRuntimeStringConfigValue(RuntimeStringConfig.NETWORK_REQUEST_IGNORE_REQUIRED_HEADERS_CSV),
                        ).thenReturn("")
                    },
                requestFieldProvider = requestFieldProvider,
                responseFieldProvider = responseFieldProvider,
            )
        val listener = factory.create(call)
        listener.callStart(call)
        listener.responseHeadersEnd(call, response)
        listener.responseBodyEnd(call, 234)
        listener.callEnd(call)

        // ASSERT
        val httpRequestInfoCapture = argumentCaptor<HttpRequestInfo>()
        verify(logger).log(httpRequestInfoCapture.capture())
        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(httpResponseInfoCapture.capture())
        val httpRequestInfo = httpRequestInfoCapture.firstValue
        assertThat(httpRequestInfo.arrayFields["requestMetadata"].toString()).isEqualTo(requestMetadata)
        val httpResponseInfo = httpResponseInfoCapture.firstValue
        assertThat(httpResponseInfo.arrayFields["responseMetadata"].toString()).isEqualTo("200")
    }

    @Test
    fun requestPathTemplateProvider_provides_path() {
        // ARRANGE
        val request =
            Request
                .Builder()
                .url(endpoint)
                .post("test".toRequestBody())
                .build()

        val call: Call = mock()
        whenever(call.request()).thenReturn(request)

        val templatedPath = "/my_path/{id}"

        // ACT
        val factory =
            createListenerFactory(
                requestFieldProvider = { mapOf(HttpField.PATH_TEMPLATE to templatedPath) },
            )
        val listener = factory.create(call)

        listener.callStart(call)

        // ASSERT
        val httpRequestInfoCapture = argumentCaptor<HttpRequestInfo>()
        verify(logger).log(httpRequestInfoCapture.capture())
        val httpRequestInfo = httpRequestInfoCapture.firstValue

        assertThat(httpRequestInfo.path?.template).isEqualTo(templatedPath)
    }

    @Test
    fun create_withNullLoggerAndNullTargetListener_shouldReturnNoOpListener() {
        whenever(call.request()).thenReturn(Request.Builder().url(endpoint).build())
        val factory = createListenerFactory(logger = null)

        val noOpEventListener = factory.create(call)

        assertThat(noOpEventListener).isInstanceOf(EventListener.NONE::class.java)
    }

    @Test
    fun create_withNullLogAndValidTargetListener_returnsTargetListener() {
        whenever(call.request()).thenReturn(Request.Builder().url(endpoint).build())
        val targetEventListener: EventListener = mock()
        val factory =
            createListenerFactory(
                targetEventListenerCreator = { targetEventListener },
                logger = null,
            )

        val listener = factory.create(call)

        assertThat(listener).isSameAs(targetEventListener)
    }

    @Test
    fun constructorSignatures_requiredForBytecodeInstrumentation_exist() {
        val noArgConstructor =
            CaptureOkHttpEventListenerFactory::class.java.constructors.find {
                it.parameterCount == 0
            }
        assertThat(noArgConstructor)
            .describedAs("No-arg constructor must exist for bytecode instrumentation")
            .isNotNull()

        val singleFactoryArgConstructor =
            CaptureOkHttpEventListenerFactory::class.java.constructors.find {
                it.parameterCount == 1 && it.parameterTypes[0] == EventListener.Factory::class.java
            }
        assertThat(singleFactoryArgConstructor)
            .describedAs("Single EventListener.Factory arg constructor must exist")
            .isNotNull()
    }

    private fun executeFailingCall(
        callTimeoutMs: Long = 0,
        interceptor: Interceptor,
    ): HttpResponseInfo {
        val client =
            OkHttpClient
                .Builder()
                .eventListenerFactory(createListenerFactory())
                .callTimeout(callTimeoutMs, TimeUnit.MILLISECONDS)
                .addInterceptor(interceptor)
                .build()
        val request = Request.Builder().url(endpoint).build()

        assertThatThrownBy { client.newCall(request).execute() }.isInstanceOf(IOException::class.java)

        val httpResponseInfoCapture = argumentCaptor<HttpResponseInfo>()
        verify(logger).log(httpResponseInfoCapture.capture())
        return httpResponseInfoCapture.firstValue
    }

    private fun createListenerFactory(
        targetEventListenerCreator: EventListener.Factory? = null,
        logger: ILogger? = this.logger,
        propagationMode: TracePropagationMode = TracePropagationMode.W3C,
        ignoredRequestPathsCSV: String = "",
        ignoredRequestRequiredHeadersCSV: String = "",
        requestFieldProvider: OkHttpRequestFieldProvider =
            OkHttpRequestFieldProvider {
                emptyMap()
            },
        responseFieldProvider: OkHttpResponseFieldProvider =
            OkHttpResponseFieldProvider {
                emptyMap()
            },
    ): CaptureOkHttpEventListenerFactory {
        captureMock.`when`<Any> { Capture.logger() }.thenReturn(logger)
        return CaptureOkHttpEventListenerFactory(
            targetEventListenerFactory = targetEventListenerCreator,
            clock = clock,
            runtimeProvider =
                runtimeProvider.also {
                    whenever(it.getRuntimeStringConfigValue(RuntimeStringConfig.TRACE_PROPAGATION_MODE)).thenReturn(propagationMode.value)
                    whenever(
                        it.getRuntimeStringConfigValue(RuntimeStringConfig.NETWORK_REQUEST_IGNORE_PATHS_CSV),
                    ).thenReturn(ignoredRequestPathsCSV)
                    whenever(
                        it.getRuntimeStringConfigValue(RuntimeStringConfig.NETWORK_REQUEST_IGNORE_REQUIRED_HEADERS_CSV),
                    ).thenReturn(ignoredRequestRequiredHeadersCSV)
                },
            requestFieldProvider = requestFieldProvider,
            responseFieldProvider = responseFieldProvider,
        )
    }
}
