// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture

import com.google.common.util.concurrent.MoreExecutors
import com.nhaarman.mockitokotlin2.mock
import io.bitdrift.capture.network.ICaptureNetwork
import io.bitdrift.capture.network.okhttp.OkHttpCaptureStream
import io.bitdrift.capture.providers.Field
import io.bitdrift.capture.threading.CaptureDispatchers
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import org.assertj.core.api.Assertions.assertThat
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.Date

class CaptureLoggerNetworkTest {
    init {
        CaptureJniLibrary.load()
    }

    @Rule
    @JvmField
    var directory = TemporaryFolder()

    private var pingIdleTimeout: Int = -1
    private var streamTimeoutSeconds: Long = 1
    private var logger: Long? = null
    private var testServerPort: Int? = null
    private val okHttpClient = OkHttpClient()

    class TestMetadataProvider :
        ITimestampProvider,
        ICustomFieldsProvider {
        override fun timestamp(): Long = Date().time

        override fun customFields(): Array<Field> = emptyArray()
    }

    companion object {
        val loggerBridge: TestMetadataProvider = TestMetadataProvider()
    }

    @Before
    fun setUp() {
        CaptureDispatchers.setTestExecutorService(MoreExecutors.newDirectExecutorService())
    }

    @After
    fun tearDown() {
        if (testServerPort != null) {
            CaptureTestJniLibrary.stopTestApiServer()
        }
        if (logger != null) {
            CaptureJniLibrary.destroyLogger(logger!!)
        }
    }

    private fun createLogger(initialLabels: Map<String, String>? = null): Long {
        testServerPort = CaptureTestJniLibrary.startTestApiServer(pingIdleTimeout)

        val network =
            OkHttpCaptureStream(
                apiBaseUrl = testServerUrl(testServerPort!!),
                timeoutSeconds = streamTimeoutSeconds,
                okHttpClient = okHttpClient,
            )

        val logger = createNativeLogger(network, initialLabels = initialLabels)
        CaptureJniLibrary.startLogger(logger)
        return logger
    }

    private fun createNativeLogger(
        network: ICaptureNetwork,
        preferences: IPreferences = mock(),
        initialLabels: Map<String, String>? = null,
    ): Long =
        CaptureJniLibrary.createLogger(
            sdkDirectory = directory.newFolder().path,
            apiKey = "abc123",
            targetDomain = "https://api.bitdrift.io:443",
            initialSessionId = null,
            inactivityTimeoutMilliseconds = -1L,
            sessionCallback = null,
            timestampProvider = loggerBridge,
            customFieldsProvider = loggerBridge,
            initialOotbFields = emptyArray(),
            resourceUtilizationTarget = mock(),
            sessionReplayTarget = mock(),
            eventsListenerTarget = mock(),
            applicationId = "test",
            applicationVersion = "test",
            osVersion = "14",
            manufacturer = "Google",
            model = "test",
            appVersionCode = 0L,
            osApiLevel = 0,
            architecture = "test",
            network = network,
            preferences = preferences,
            errorReporter = mock(),
            startInSleepMode = false,
            issueCallbackConfiguration = null,
            initialLabels = initialLabels,
        )

    @Test
    fun `application labels use native validation`() {
        val loggerId = createLogger(initialLabels = mapOf("restaurant_id" to "123"))
        logger = loggerId
        val streamId = CaptureTestJniLibrary.awaitNextApiStream()
        assertThat(CaptureTestJniLibrary.awaitApiServerReceivedHandshake(streamId)).isTrue

        assertThat(CaptureJniLibrary.setLabel(loggerId, "location", "ca")).isTrue
        assertThat(CaptureJniLibrary.setLabel(loggerId, "é".repeat(33), "too long")).isFalse
        assertThat(CaptureJniLibrary.removeLabel(loggerId, "location")).isTrue
        assertThat(CaptureJniLibrary.replaceLabels(loggerId, mapOf("restaurant_id" to "456"))).isTrue
        assertThat(CaptureJniLibrary.replaceLabels(loggerId, emptyMap())).isTrue
    }

    @Test
    fun `okhttp happy path with timeout`() {
        createLogger()

        val streamId = CaptureTestJniLibrary.awaitNextApiStream()
        assertThat(streamId).isNotEqualTo(-1)

        assertThat(CaptureTestJniLibrary.awaitApiServerReceivedHandshake(streamId)).isTrue

        // Wait for the idle timeout to hit, after which we should get
        // another handshake due to the stream being reestablished.
        assertThat(CaptureTestJniLibrary.awaitApiServerStreamClosed(streamId, 5000)).isTrue()

        val secondStreamId = CaptureTestJniLibrary.awaitNextApiStream()
        assertThat(secondStreamId).isNotEqualTo(-1)
        assertThat(CaptureTestJniLibrary.awaitApiServerReceivedHandshake(secondStreamId)).isTrue
    }

    @Test
    fun `okhttp happy path with configuration update`() {
        createLogger()

        val streamId = CaptureTestJniLibrary.awaitNextApiStream()
        assertThat(streamId).isNotEqualTo(-1)

        assertThat(CaptureTestJniLibrary.awaitApiServerReceivedHandshake(streamId)).isTrue

        CaptureTestJniLibrary.sendConfigurationUpdate(streamId)
        CaptureTestJniLibrary.awaitConfigurationAck(streamId, 500)
    }

    @Test
    fun `okhttp happy path with ping keep alive`() {
        // We set up a scenario with a 500ms keep alive interval and a 1,000ms OkHttp idle timeout.
        // In this case the keep alive should be sufficient to maintain the stream way beyond the
        // OkHttp idle timeout.
        pingIdleTimeout = 500

        createLogger()

        val streamId = CaptureTestJniLibrary.awaitNextApiStream()
        assertThat(streamId).isNotEqualTo(-1)

        assertThat(CaptureTestJniLibrary.awaitApiServerReceivedHandshake(streamId)).isTrue

        // Wait for two seconds to see if we hit any idle timeouts - the pings should keep
        // the stream alive so this should not happen.
        assertThat(CaptureTestJniLibrary.awaitApiServerStreamClosed(streamId, 2000)).isFalse
    }

    @Test
    fun `okhttp network server not available`() {
        // We start the logger without starting the test server, so any attempt at connecting
        // to it should immediately fail (connection refused).
        val network =
            OkHttpCaptureStream(
                apiBaseUrl = testServerUrl(50051),
                timeoutSeconds = 1,
                okHttpClient = okHttpClient,
            )
        val loggerId = createNativeLogger(network)
        CaptureJniLibrary.startLogger(loggerId)
        logger = loggerId

        // TODO(snowp): Once we expose some callbacks here we can avoid a blind sleep.
        Thread.sleep(1000)
    }

    @Test
    fun large_upload() {
        val port = CaptureTestJniLibrary.startTestApiServer(500)
        val network =
            OkHttpCaptureStream(
                apiBaseUrl = testServerUrl(port),
                timeoutSeconds = 1,
                okHttpClient = okHttpClient,
            )

        // This test fails if we use a Mockito mock for preferences because JNI invokes it.
        val logger = createNativeLogger(network, preferences = MockPreferences())
        CaptureJniLibrary.startLogger(logger)

        CaptureTestJniLibrary.runLargeUploadTest(logger)

        CaptureJniLibrary.destroyLogger(logger)
    }

    private fun testServerUrl(port: Int): HttpUrl =
        HttpUrl
            .Builder()
            .scheme("http")
            .host("localhost")
            .port(port)
            .build()
}
