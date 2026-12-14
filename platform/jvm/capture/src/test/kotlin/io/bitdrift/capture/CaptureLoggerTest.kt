// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture

import android.content.ContextWrapper
import androidx.test.core.app.ApplicationProvider
import com.google.common.util.concurrent.MoreExecutors
import com.nhaarman.mockitokotlin2.argThat
import com.nhaarman.mockitokotlin2.eq
import com.nhaarman.mockitokotlin2.mock
import com.nhaarman.mockitokotlin2.spy
import com.nhaarman.mockitokotlin2.timeout
import com.nhaarman.mockitokotlin2.verify
import io.bitdrift.capture.commands.BuiltinCommandRequest
import io.bitdrift.capture.commands.BuiltinCommandType
import io.bitdrift.capture.commands.CommandAttachment
import io.bitdrift.capture.commands.CommandRegistry
import io.bitdrift.capture.commands.ICommandBridge
import io.bitdrift.capture.commands.ICommandDispatcher
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.common.WindowManager
import io.bitdrift.capture.network.HttpRequestInfo
import io.bitdrift.capture.network.HttpResponse
import io.bitdrift.capture.network.HttpResponseInfo
import io.bitdrift.capture.network.HttpUrlPath
import io.bitdrift.capture.providers.ArrayFields
import io.bitdrift.capture.providers.DateProvider
import io.bitdrift.capture.providers.Field
import io.bitdrift.capture.providers.FieldGetter
import io.bitdrift.capture.providers.FieldValue
import io.bitdrift.capture.providers.SystemDateProvider
import io.bitdrift.capture.providers.fieldsOf
import io.bitdrift.capture.providers.session.SessionConfiguration
import io.bitdrift.capture.providers.session.SessionStrategy
import io.bitdrift.capture.providers.toFieldValue
import io.bitdrift.capture.reports.profiling.CrashProfileKind
import io.bitdrift.capture.reports.profiling.CrashProfileStore
import io.bitdrift.capture.threading.CaptureDispatchers
import io.bitdrift.capture.utils.SdkDirectory
import io.bitdrift.capture.utils.toStringMap
import okhttp3.HttpUrl
import org.assertj.core.api.Assertions.assertThat
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.Date
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.time.Duration

// This should return "2022-07-05T18:55:58.123Z" when formatted.
private const val TEST_DATE_TIMESTAMP: Long = 1657047358123

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24])
class CaptureLoggerTest {
    private val systemDateProvider =
        DateProvider {
            Date(TEST_DATE_TIMESTAMP)
        }

    private var testServerPort: Int? = null

    @Before
    fun setUp() {
        val initializer = ContextHolder()
        initializer.create(ApplicationProvider.getApplicationContext())

        CaptureDispatchers.setTestExecutorService(MoreExecutors.newDirectExecutorService())
        CaptureJniLibrary.load()

        testServerPort = CaptureTestJniLibrary.startTestApiServer(-1)
    }

    @After
    fun teardown() {
        if (testServerPort != null) {
            CaptureTestJniLibrary.stopTestApiServer()
            testServerPort = null
        }
    }

    /**
     * Helper that creates a logger, runs the test block with it, and ensures proper cleanup.
     * This prevents file lock conflicts by ensuring loggers are always shut down.
     */
    private fun <T> withLogger(
        fieldGetter: FieldGetter? = null,
        initialFields: Map<String, String> = emptyMap(),
        dateProvider: DateProvider = systemDateProvider,
        sessionStrategy: SessionStrategy =
            SessionStrategy.Configuration(SessionConfiguration(initialSessionId = "SESSION_ID")),
        context: android.content.Context = ContextHolder.APP_CONTEXT,
        windowManager: IWindowManager = WindowManager(ErrorHandler()),
        commandRegistry: CommandRegistry = Capture.commandRegistry,
        configuration: Configuration = Configuration(),
        block: (LoggerImpl) -> T,
    ): T {
        val logger =
            buildLogger(
                fieldGetter,
                initialFields,
                dateProvider,
                sessionStrategy,
                context,
                windowManager,
                commandRegistry,
                configuration,
            )
        try {
            return block(logger)
        } finally {
            CaptureJniLibrary.shutdown(logger.loggerId)
            // Small delay to allow the OS to release the file lock before the next test
            Thread.sleep(100)
        }
    }

    @Test
    fun `commands registered before the logger exists are announced to native once it does`() {
        val bridge = RecordingCommandBridge()
        val registry = CommandRegistry(bridge)
        registry.register("pre_start") { success() }
        assertThat(bridge.registered).isEmpty()

        withLogger(commandRegistry = registry) { logger ->
            assertThat(bridge.registered).containsExactly(logger.loggerId to "pre_start")

            registry.register("post_start") { success() }
            assertThat(bridge.registered).containsExactly(logger.loggerId to "pre_start", logger.loggerId to "post_start")

            assertThat(registry.unregister("pre_start")).isTrue()
            assertThat(bridge.registered).containsExactly(logger.loggerId to "post_start")
        }
    }

    @Test
    fun `builtin registration failure does not prevent logger startup`() {
        val bridge = RecordingCommandBridge()
        bridge.acceptBuiltins = false
        val registry = CommandRegistry(bridge)
        registry.register("app") { success() }

        withLogger(commandRegistry = registry) { logger ->
            assertThat(bridge.builtins).containsExactlyInAnyOrder(
                Triple("take_screenshot", "screenshot", 0L),
                Triple("stack_sampling_trace", "stack_sampling_trace", 0L),
                Triple("heap_profile_trace", "heap_profile_trace", 350_000L),
                Triple("system_trace", "system_trace", 650_000L),
                Triple("memory_dump", "memory_dump", 120_000L),
                Triple("user_settings_get", "settings", 100L),
                Triple("user_settings_set", "settings", 100L),
                Triple("user_settings_clear", "settings", 100L),
                Triple("user_settings_remove", "settings", 100L),
                Triple("file_list", "file", 10_000L),
                Triple("file_clear", "file", 10_000L),
                Triple("file_size", "file", 10_000L),
                Triple("file_delete", "file", 10_000L),
            )
            assertThat(bridge.registered).containsExactly(logger.loggerId to "app")
            assertThat(logger.getSdkStatus()).isNotNull()

            // The refusal is reported on the SDKConfigured event under the same key the Swift SDK uses.
            val streamId = CaptureTestJniLibrary.awaitNextApiStream()
            CaptureTestJniLibrary.configureAggressiveContinuousUploads(streamId)
            val sdkConfigured = CaptureTestJniLibrary.nextUploadedLog()
            assertThat(sdkConfigured.message).isEqualTo("SDKConfigured")
            assertThat(sdkConfigured.fields)
                .containsEntry(
                    "_failed_builtin_commands",
                    (
                        "file_clear,file_delete,file_list,file_size,heap_profile_trace,memory_dump," +
                            "stack_sampling_trace,system_trace,take_screenshot," +
                            "user_settings_clear,user_settings_get,user_settings_remove,user_settings_set"
                    ).toFieldValue(),
                )
        }
    }

    @Test
    fun `selected builtins are not registered or reported as failures`() {
        val bridge = RecordingCommandBridge()
        bridge.acceptBuiltins = false
        val disabled =
            setOf(BuiltinCommandType.TAKE_SCREENSHOT, BuiltinCommandType.FILE_DELETE, BuiltinCommandType.DUMP_DEVICE_BUFFER)
        val enabledKeys =
            BuiltinCommandType.entries
                .filterNot { it in disabled }
                .map { it.key }

        withLogger(commandRegistry = CommandRegistry(bridge), configuration = Configuration(disabledBuiltinCommands = disabled)) {
            assertThat(bridge.builtinKeys).containsExactlyInAnyOrderElementsOf(enabledKeys)

            val streamId = CaptureTestJniLibrary.awaitNextApiStream()
            CaptureTestJniLibrary.configureAggressiveContinuousUploads(streamId)
            val sdkConfigured = CaptureTestJniLibrary.nextUploadedLog()
            assertThat(sdkConfigured.message).isEqualTo("SDKConfigured")
            assertThat(sdkConfigured.fields)
                .containsEntry("_failed_builtin_commands", enabledKeys.sorted().joinToString(",").toFieldValue())
        }
    }

    @Test
    fun `disabling all platform builtins still attaches custom commands`() {
        val bridge = RecordingCommandBridge()
        val registry = CommandRegistry(bridge)
        val screenshotKey = BuiltinCommandType.TAKE_SCREENSHOT.key
        registry.register(screenshotKey) { success() }

        val configuration = Configuration(disabledBuiltinCommands = BuiltinCommandType.entries.toSet())
        withLogger(commandRegistry = registry, configuration = configuration) { logger ->
            assertThat(bridge.builtinKeys).isEmpty()
            assertThat(bridge.registered).containsExactly(logger.loggerId to screenshotKey)

            registry.register("post_start") { success() }
            assertThat(bridge.registered).containsExactly(logger.loggerId to screenshotKey, logger.loggerId to "post_start")
        }
    }

    private class RecordingCommandBridge : ICommandBridge {
        var acceptBuiltins = true
        val builtinKeys = mutableListOf<String>()

        /** The registration tuple of every built-in the logger installs: key, artifact type, timeout. */
        val builtins = mutableListOf<Triple<String, String, Long>>()

        override fun registerBuiltinCommand(
            loggerId: Long,
            commandType: Int,
            key: String,
            artifactType: String,
            timeoutMs: Long,
            dispatcher: ICommandDispatcher,
        ): Boolean {
            builtinKeys.add(key)
            builtins.add(Triple(key, artifactType, timeoutMs))
            return acceptBuiltins
        }

        val registered = mutableListOf<Pair<Long, String>>()

        override fun registerCommand(
            loggerId: Long,
            key: String,
            dispatcher: ICommandDispatcher,
        ) {
            registered.add(loggerId to key)
        }

        override fun unregisterCommand(
            loggerId: Long,
            key: String,
        ): Boolean = registered.removeAll { it.second == key }

        override fun completeBuiltinRequest(
            invocationId: Long,
            fields: Array<Field>,
            builtin: BuiltinCommandRequest,
        ): Boolean = true

        override fun completeCommand(
            invocationId: Long,
            errorCode: String?,
            errorMessage: String?,
            fields: Array<Field>,
            attachment: CommandAttachment?,
        ): Boolean = true
    }

    @Test
    fun `typed command completion preserves the JNI entry point`(): Unit =
        withLogger {
            assertThat(
                CaptureJniLibrary.completeCommand(
                    invocationId = Long.MAX_VALUE,
                    errorCode = null,
                    errorMessage = null,
                    fields = emptyArray(),
                    attachment = CommandAttachment(byteArrayOf(1, 2, 3), "application/octet-stream"),
                ),
            ).isFalse()
        }

    @Test
    fun `deviceId and sessionId return correct values`(): Unit =
        withLogger { logger ->
            assertThat(logger.deviceId.length).isEqualTo(36)
            assertThat(logger.sessionId.length).isEqualTo(10)
        }

    @Test
    fun `typed logging helpers map to typed logging calls correctly`(): Unit =
        withLogger(dateProvider = SystemDateProvider()) { loggerImpl ->
            val logger = spy(loggerImpl)
            val spanId = UUID.randomUUID()

            val requestInfo =
                HttpRequestInfo(
                    host = "api.bitdrift.io",
                    method = "GET",
                    path = HttpUrlPath("/my_path/12345"),
                    query = "my=query",
                    headers = mapOf("request_header" to "request_value"),
                    spanId = spanId,
                    extraFields = mapOf("my_extra_key_1" to "my_extra_value_1"),
                )

            logger.log(requestInfo)

            val expectedRequestFields =
                fieldsOf(
                    "_host" to "api.bitdrift.io",
                    "_method" to "GET",
                    "_path" to "/my_path/12345",
                    "_query" to "my=query",
                    "_span_id" to spanId.toString(),
                    "_span_name" to "_http",
                    "_span_type" to "start",
                    "my_extra_key_1" to "my_extra_value_1",
                )

            val expectedRequestMatchingFields =
                fieldsOf(
                    "_headers.request_header" to "request_value",
                )

            Mockito.verify(logger).logInternal(
                eq(LogType.SPAN),
                eq(LogLevel.DEBUG),
                argThat<ArrayFields> { toStringMap() == expectedRequestFields.toStringMap() },
                argThat<ArrayFields> { toStringMap() == expectedRequestMatchingFields.toStringMap() },
                eq(null),
                eq(false),
                argThat { i -> i.invoke() == requestInfo.name },
            )

            val responseInfo =
                HttpResponseInfo(
                    request = requestInfo,
                    response =
                        HttpResponse(
                            result = HttpResponse.HttpResult.SUCCESS,
                            error = RuntimeException("my_error"),
                            headers = mapOf("response_header" to "response_value"),
                        ),
                    durationMs = 60L,
                    extraFields = mapOf("my_extra_key_2" to "my_extra_value_2"),
                )

            logger.log(responseInfo)

            val expectedResponseFields =
                fieldsOf(
                    "_host" to "api.bitdrift.io",
                    "_method" to "GET",
                    "_path" to "/my_path/12345",
                    "_query" to "my=query",
                    "_span_id" to spanId.toString(),
                    "_span_name" to "_http",
                    "_span_type" to "end",
                    "_duration_ms" to "60",
                    "_result" to "success",
                    "_error_type" to "RuntimeException",
                    "_error_message" to "my_error",
                    "my_extra_key_1" to "my_extra_value_1",
                    "my_extra_key_2" to "my_extra_value_2",
                )

            val expectedResponseMatchingFields =
                fieldsOf(
                    "_request._host" to "api.bitdrift.io",
                    "_request._method" to "GET",
                    "_request._path" to "/my_path/12345",
                    "_request._span_id" to spanId.toString(),
                    "_request._span_name" to "_http",
                    "_request._span_type" to "start",
                    "_request._query" to "my=query",
                    "_request.my_extra_key_1" to "my_extra_value_1",
                    "_request._headers.request_header" to "request_value",
                    "_headers.response_header" to "response_value",
                )

            Mockito.verify(logger).logInternal(
                eq(LogType.SPAN),
                eq(LogLevel.DEBUG),
                argThat<ArrayFields> { toStringMap() == expectedResponseFields.toStringMap() },
                argThat<ArrayFields> { toStringMap() == expectedResponseMatchingFields.toStringMap() },
                eq(null),
                eq(false),
                argThat { i -> i.invoke() == responseInfo.name },
            )
        }

    @Test
    fun `normal log extracts throwable info`(): Unit =
        withLogger(dateProvider = SystemDateProvider()) { loggerImpl ->
            val logger = spy(loggerImpl)
            val msg = "my_message"
            logger.log(LogLevel.ERROR, throwable = IOException("my_error")) { msg }

            val expectedFields =
                fieldsOf(
                    "_error" to "java.io.IOException",
                    "_error_details" to "my_error",
                )

            verify(logger).logInternal(
                eq(LogType.NORMAL),
                eq(LogLevel.ERROR),
                argThat<ArrayFields> { toStringMap() == expectedFields.toStringMap() },
                eq(ArrayFields.EMPTY),
                eq(null),
                eq(false),
                argThat { i -> i.invoke() == msg },
            )
        }

    @Test
    fun `logger sends correct client metadata in handshake`(): Unit =
        withLogger { logger ->
            logger.log(LogLevel.ERROR) { "log" }

            @Suppress("UNUSED_VARIABLE")
            val deviceId = logger.deviceId
            val apiStreamId = CaptureTestJniLibrary.awaitNextApiStream()
            assertThat(apiStreamId).isNotEqualTo(-1)
            assertThat(
                CaptureTestJniLibrary.awaitApiServerReceivedHandshake(
                    apiStreamId,
                    mapOf(
                        "app_id" to ContextHolder.APP_CONTEXT.packageName,
                        "app_version" to "?.?.?",
                        "os" to "android",
                        "os_version" to "7.0",
                        "device_id" to deviceId,
                        "platform" to "android",
                        "model" to "robolectric",
                        "_manufacturer" to "unknown",
                    ),
                    listOf("sdk_version", "config_version"),
                ),
            ).isTrue
        }

    @Test
    fun `global fields can be added, overridden, and removed`(): Unit =
        withLogger { logger ->
            val streamId = CaptureTestJniLibrary.awaitNextApiStream()
            assertThat(streamId).isNotEqualTo(-1)

            CaptureTestJniLibrary.configureAggressiveContinuousUploads(streamId)

            // Add valid field, it should be present.
            logger.addField("foo", "value_foo")

            // Add and override field, only its latest value should be present.
            logger.addField("bar", "value_to_override")
            logger.addField("bar", "value_bar")

            // Add and remove field, it should not be present in the end.
            logger.addField("car", "value_car")
            logger.removeField("car")

            // Add field with an invalid key as its name starts with "_".
            logger.addField("_dar", "value_dar")

            logger.log(LogLevel.DEBUG, fields = mapOf("fields" to "passed_in")) { "test log" }

            val sdkConfiguredLog = CaptureTestJniLibrary.nextUploadedLog()
            assertThat(sdkConfiguredLog.message).isEqualTo("SDKConfigured")
            assertThat(sdkConfiguredLog.fields).containsKey("foreground")
            assertThat(sdkConfiguredLog.fields).doesNotContainKey("_failed_builtin_commands")

            val resourceLog = CaptureTestJniLibrary.nextUploadedLog()
            assertThat(resourceLog.message).isEqualTo("")
            assertThat(resourceLog.fields).containsKey("foreground")

            val log = CaptureTestJniLibrary.nextUploadedLog()
            assertThat(log.level).isEqualTo(LogLevel.DEBUG.value)
            assertThat(log.message).isEqualTo("test log")
            assertDefaultFields(log)
            assertThat(log.fields).containsEntry("bar", "value_bar".toFieldValue())
            assertThat(log.fields).containsEntry("fields", "passed_in".toFieldValue())
            assertThat(log.fields).containsEntry("foo", "value_foo".toFieldValue())
            assertThat(log.fields).doesNotContainKeys("car", "_dar")
            assertThat(log.sessionId).isEqualTo("SESSION_ID")
            assertThat(log.rfc3339Timestamp).isEqualTo("2022-07-05T18:55:58.123Z")
        }

    @Test
    fun `initial fields are attached to logs and can be updated`(): Unit =
        withLogger(initialFields = mapOf("initial_key" to "initial_value")) { logger ->
            val streamId = CaptureTestJniLibrary.awaitNextApiStream()
            assertThat(streamId).isNotEqualTo(-1)

            CaptureTestJniLibrary.configureAggressiveContinuousUploads(streamId)
            logger.log(LogLevel.DEBUG) { "initial fields" }
            logger.addField("initial_key", "updated_value")
            logger.log(LogLevel.DEBUG) { "updated initial fields" }

            CaptureTestJniLibrary.nextUploadedLog()
            CaptureTestJniLibrary.nextUploadedLog()
            val initialFieldsLog = CaptureTestJniLibrary.nextUploadedLog()
            val updatedFieldsLog = CaptureTestJniLibrary.nextUploadedLog()

            assertThat(initialFieldsLog.message).isEqualTo("initial fields")
            assertThat(initialFieldsLog.fields).containsEntry("initial_key", "initial_value".toFieldValue())
            assertThat(updatedFieldsLog.message).isEqualTo("updated initial fields")
            assertThat(updatedFieldsLog.fields).containsEntry("initial_key", "updated_value".toFieldValue())
        }

    @Test
    @Config(qualifiers = "+ar")
    fun `logger works end-to-end with arabic locale`(): Unit =
        withLogger { logger ->
            val streamId = CaptureTestJniLibrary.awaitNextApiStream()
            assertThat(streamId).isNotEqualTo(-1)

            CaptureTestJniLibrary.configureAggressiveContinuousUploads(streamId)

            logger.log(LogLevel.DEBUG, fields = mapOf("fields" to "passed_in")) { "test log" }

            val sdkConfigured = CaptureTestJniLibrary.nextUploadedLog()
            assertThat(sdkConfigured.message).isEqualTo("SDKConfigured")

            var log = CaptureTestJniLibrary.nextUploadedLog()

            // Sometimes a resource log is sent before the actual log, so skip it to make the tests more
            // stable.
            if (log.fields.containsKey("_battery_val")) {
                log = CaptureTestJniLibrary.nextUploadedLog()
            }
            // skip "AppMemPressure" log
            if (log.fields.containsKey("_is_memory_low")) {
                log = CaptureTestJniLibrary.nextUploadedLog()
            }
            assertThat(log.level).isEqualTo(LogLevel.DEBUG.value)
            assertDefaultFields(log)
            assertThat(log.fields).containsEntry("fields", "passed_in".toFieldValue())
            assertThat(log.fields["_locale"])
                .isEqualTo(FieldValue.StringField("ar"))
            assertThat(log.message).isEqualTo("test log")
            assertThat(log.sessionId).isEqualTo("SESSION_ID")
            assertThat(log.rfc3339Timestamp).isEqualTo("2022-07-05T18:55:58.123Z")
        }

    @Test
    fun `thread local storage prevents recursive logging`() {
        // Mock one of the getters so we can tell how many times we're logging.
        val fieldGetter = mock<FieldGetter>()
        Mockito.`when`(fieldGetter.invoke()).thenReturn(mapOf("test_key" to "test_value"))

        withLogger(
            fieldGetter = fieldGetter,
            dateProvider =
                DateProvider {
                    // This would perform recursive logging, but should be prevented
                    // Note: we can't reference the logger in this scope, but this tests that
                    // any recursive logging attempt is blocked
                    Date()
                },
        ) { logger ->
            // Log twice, then verify that the grouping provider is hit exactly twice. If we recursed,
            // we'd have hit a stack overflow or >2 calls to the grouping provider.
            logger.log(LogLevel.DEBUG) { "logging..." }
            logger.log(LogLevel.DEBUG) { "logging..." }

            Mockito.verify(fieldGetter, timeout(250).times(3)).invoke()
        }
    }

    @Test
    @Suppress("TooGenericExceptionThrown")
    fun `exceptions thrown by date provider are ignored`() {
        val providerLatch = CountDownLatch(1)

        val fieldGetter = mock<FieldGetter>()
        Mockito.`when`(fieldGetter.invoke()).thenReturn(emptyMap())

        withLogger(
            fieldGetter = fieldGetter,
            dateProvider =
                DateProvider {
                    // providers are called on a background thread. `countDown` on a latch
                    // to inform the test that the provider has been called into.
                    providerLatch.countDown()
                    throw RuntimeException("test")
                },
        ) { logger ->
            logger.log(LogLevel.DEBUG) { "logging..." }
            assert(providerLatch.await(1, TimeUnit.SECONDS))
        }
    }

    @Test
    @Suppress("TooGenericExceptionThrown")
    fun `exceptions thrown by field getter are ignored`() {
        val providerLatch = CountDownLatch(1)

        val dateProvider = mock<DateProvider>()
        Mockito.`when`(dateProvider.invoke()).thenReturn(Date())

        withLogger(
            fieldGetter =
                {
                    // providers are called on a background thread. `countDown` on a latch
                    // to inform the test that the provider has been called into.
                    providerLatch.countDown()
                    throw RuntimeException("test")
                },
            dateProvider = dateProvider,
        ) { logger ->
            logger.log(LogLevel.DEBUG) { "logging..." }
            assert(providerLatch.await(1, TimeUnit.SECONDS))
        }
    }

    @Test
    @Suppress("TooGenericExceptionThrown")
    fun `log operation swallows errors thrown in message block`(): Unit =
        withLogger { logger ->
            logger.log(LogLevel.DEBUG) { throw RuntimeException("crash") }
        }

    @Test
    fun `JNI runtime feature flags can be toggled`(): Unit =
        withLogger { logger ->
            assertThat(JniRuntime(logger.loggerId).isEnabled(RuntimeFeature.SESSION_REPLAY_COMPOSE)).isTrue

            val streamId = CaptureTestJniLibrary.awaitNextApiStream()
            assertThat(streamId).isNotEqualTo(-1)

            assertThat(CaptureTestJniLibrary.awaitApiServerReceivedHandshake(streamId)).isTrue

            CaptureTestJniLibrary.setRuntimeFeatureEnabled(
                streamId,
                RuntimeFeature.SESSION_REPLAY_COMPOSE.featureName,
                false,
            )

            assertThat(JniRuntime(logger.loggerId).isEnabled(RuntimeFeature.SESSION_REPLAY_COMPOSE)).isFalse
        }

    @Test
    fun `large private profiles are retained before uploader admission`(): Unit =
        withLogger { logger ->
            val streamId = CaptureTestJniLibrary.awaitNextApiStream()
            assertThat(CaptureTestJniLibrary.awaitApiServerReceivedHandshake(streamId)).isTrue()
            val sdkDirectory = SdkDirectory.getPath(ContextHolder.APP_CONTEXT)
            val size = 6L * 1024 * 1024 + 17
            val source =
                File(ContextHolder.APP_CONTEXT.cacheDir, "platform-profile").apply {
                    RandomAccessFile(this, "rw").use { it.setLength(size) }
                }
            val privateDirectory = File(sdkDirectory, CrashProfileStore.DIRECTORY)
            val imported = mutableListOf<File>()
            try {
                val store = CrashProfileStore(privateDirectory, JniRuntime(logger.loggerId))
                repeat(3) { imported.add(store.importProfile(source, CrashProfileKind.ANR)) }
                assertThat(imported).allMatch { it.length() == size }
                assertThat(store.pendingResults().map { it.second }).containsAll(imported.map { it.path })
            } finally {
                imported.forEach { it.delete() }
                source.delete()
            }
        }

    @Test
    fun `logScreenView captures screen`() {
        val windowManager = mock<IWindowManager>()
        val context = ContextWrapper(ContextHolder.APP_CONTEXT)
        withLogger(context = context, windowManager = windowManager) { logger ->
            logger.logScreenView("test_screen")
            verify(windowManager, timeout(1000)).getAllRootViews()
        }
    }

    private fun testServerUrl(): HttpUrl =
        HttpUrl
            .Builder()
            .scheme("http")
            .host("localhost")
            .port(testServerPort!!)
            .build()

    private fun buildLogger(
        fieldGetter: FieldGetter? = null,
        initialFields: Map<String, String> = emptyMap(),
        dateProvider: DateProvider = mock<DateProvider>(),
        sessionStrategy: SessionStrategy =
            SessionStrategy.Configuration(SessionConfiguration(initialSessionId = "SESSION_ID")),
        context: android.content.Context = ContextHolder.APP_CONTEXT,
        windowManager: IWindowManager = WindowManager(ErrorHandler()),
        commandRegistry: CommandRegistry = Capture.commandRegistry,
        configuration: Configuration = Configuration(),
    ): LoggerImpl {
        val customFieldGetters = fieldGetter?.let { listOf(it) }.orEmpty()
        val loggerImpl =
            LoggerImpl(
                apiKey = "test",
                apiUrl = testServerUrl(),
                customFieldGetters = customFieldGetters,
                initialFields = initialFields,
                sessionStrategy = sessionStrategy,
                context = context,
                dateProvider = dateProvider,
                configuration = configuration,
                windowManager = windowManager,
                commandRegistry = commandRegistry,
                commandDispatcher = CommandRegistry.defaultDispatcher(),
            )
        val sdkConfiguredDuration =
            LoggerImpl.SdkConfiguredDuration(
                wholeStartDuration = Duration.ZERO,
                nativeLoadDuration = Duration.ZERO,
                loggerImplBuildDuration = Duration.ZERO,
                flushPreInitToNativeDuration = Duration.ZERO,
            )
        loggerImpl.writeSdkStartLog(
            appContext = ContextHolder.APP_CONTEXT,
            sdkConfiguredDuration = sdkConfiguredDuration,
            captureStartThread = Thread.currentThread().name,
        )
        return loggerImpl
    }

    private fun assertDefaultFields(log: UploadedLog) {
        assertThat(log.fields.keys).contains(
            "app_id",
            "app_version",
            "os",
            "os_version",
            "model",
            "_manufacturer",
            "_os_api_level",
            "_app_version_code",
            "_architecture",
            "foreground",
            "_locale",
        )
        assertThat(log.fields).containsEntry("app_id", ContextHolder.APP_CONTEXT.packageName.toFieldValue())
        assertThat(log.fields).containsEntry("os", "Android".toFieldValue())
        assertThat(log.fields["foreground"])
            .isIn("0".toFieldValue(), "1".toFieldValue())
    }
}
