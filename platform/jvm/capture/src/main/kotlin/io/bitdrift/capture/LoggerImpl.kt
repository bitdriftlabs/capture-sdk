// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture

import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.os.Build
import android.os.DropBoxManager
import android.os.Process
import android.util.Log
import androidx.annotation.VisibleForTesting
import androidx.lifecycle.ProcessLifecycleOwner
import io.bitdrift.capture.attributes.ClientAttributes
import io.bitdrift.capture.attributes.IOotbFieldProvider
import io.bitdrift.capture.attributes.LocaleAttributes
import io.bitdrift.capture.attributes.NetworkAttributes
import io.bitdrift.capture.commands.BuiltinCommand
import io.bitdrift.capture.commands.BuiltinCommandsInstaller
import io.bitdrift.capture.commands.CommandRegistry
import io.bitdrift.capture.commands.file.FileClearCommand
import io.bitdrift.capture.commands.file.FileDeleteCommand
import io.bitdrift.capture.commands.file.FileListCommand
import io.bitdrift.capture.commands.file.FileSizeCommand
import io.bitdrift.capture.commands.profiling.IProfileabilityChecker
import io.bitdrift.capture.commands.profiling.IProfiler
import io.bitdrift.capture.commands.profiling.ProfileabilityChecker
import io.bitdrift.capture.commands.profiling.Profiler
import io.bitdrift.capture.commands.profiling.ProfilingCommand
import io.bitdrift.capture.commands.screenshot.PixelCopyScreenshotCapturer
import io.bitdrift.capture.commands.screenshot.ScreenshotCommand
import io.bitdrift.capture.commands.settings.SettingsClearCommand
import io.bitdrift.capture.commands.settings.SettingsGetCommand
import io.bitdrift.capture.commands.settings.SettingsRemoveCommand
import io.bitdrift.capture.commands.settings.SettingsSetCommand
import io.bitdrift.capture.common.IWindowManager
import io.bitdrift.capture.common.RuntimeConfig
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.common.RuntimeStringConfig
import io.bitdrift.capture.common.WindowManager
import io.bitdrift.capture.error.ErrorReporterService
import io.bitdrift.capture.error.IErrorReporter
import io.bitdrift.capture.events.AppUpdateListenerLogger
import io.bitdrift.capture.events.SessionReplayTarget
import io.bitdrift.capture.events.common.PowerMonitor
import io.bitdrift.capture.events.device.DeviceStateListenerLogger
import io.bitdrift.capture.events.lifecycle.AppExitLogger
import io.bitdrift.capture.events.lifecycle.AppLaunchTimesListenerLogger
import io.bitdrift.capture.events.lifecycle.AppLifecycleListenerLogger
import io.bitdrift.capture.events.lifecycle.EventsListenerTarget
import io.bitdrift.capture.events.lifecycle.WindowFocusFlushLogger
import io.bitdrift.capture.events.performance.BatteryMonitor
import io.bitdrift.capture.events.performance.DiskUsageMonitor
import io.bitdrift.capture.events.performance.JankStatsMonitor
import io.bitdrift.capture.events.performance.MemoryMetricsProvider
import io.bitdrift.capture.events.performance.MemoryPressureLevel
import io.bitdrift.capture.events.performance.ResourceUtilizationTarget
import io.bitdrift.capture.events.performance.ThreadCountMonitor
import io.bitdrift.capture.events.span.Span
import io.bitdrift.capture.experimental.ExperimentalBitdriftApi
import io.bitdrift.capture.network.HttpRequestInfo
import io.bitdrift.capture.network.HttpResponseInfo
import io.bitdrift.capture.network.okhttp.OkHttpCaptureApiClient
import io.bitdrift.capture.network.okhttp.OkHttpCaptureStream
import io.bitdrift.capture.network.okhttp.buildSharedOkHttpClient
import io.bitdrift.capture.providers.ArrayFields
import io.bitdrift.capture.providers.CustomFieldsProvider
import io.bitdrift.capture.providers.DateProvider
import io.bitdrift.capture.providers.Field
import io.bitdrift.capture.providers.FieldGetter
import io.bitdrift.capture.providers.Fields
import io.bitdrift.capture.providers.SystemDateProvider
import io.bitdrift.capture.providers.TimestampProvider
import io.bitdrift.capture.providers.combineFields
import io.bitdrift.capture.providers.fieldsOf
import io.bitdrift.capture.providers.fieldsOfOptional
import io.bitdrift.capture.providers.session.SessionStrategy
import io.bitdrift.capture.providers.toFieldValue
import io.bitdrift.capture.providers.toFields
import io.bitdrift.capture.providers.toLegacyJniFields
import io.bitdrift.capture.reports.IssueCallbackConfiguration
import io.bitdrift.capture.reports.IssueReporter
import io.bitdrift.capture.reports.exitinfo.DropBoxTombstoneProvider
import io.bitdrift.capture.reports.exitinfo.ILatestAppExitInfoProvider
import io.bitdrift.capture.reports.exitinfo.LatestAppExitInfoProvider
import io.bitdrift.capture.reports.exitinfo.PreviousRunInfo
import io.bitdrift.capture.reports.exitinfo.PreviousRunInfoResolver
import io.bitdrift.capture.reports.jvmcrash.CaptureUncaughtExceptionHandler
import io.bitdrift.capture.reports.jvmcrash.ICaptureUncaughtExceptionHandler
import io.bitdrift.capture.reports.processor.ICompletedReportsProcessor
import io.bitdrift.capture.reports.processor.IIssueReporterProcessor
import io.bitdrift.capture.reports.processor.ReportProcessingSession
import io.bitdrift.capture.reports.profiling.API_ANR
import io.bitdrift.capture.reports.profiling.API_OOM
import io.bitdrift.capture.reports.profiling.CrashProfileCollector
import io.bitdrift.capture.reports.profiling.CrashProfileKind
import io.bitdrift.capture.reports.profiling.CrashProfileSource
import io.bitdrift.capture.reports.profiling.CrashProfileStore
import io.bitdrift.capture.reports.profiling.SystemTriggerProfiler
import io.bitdrift.capture.threading.CaptureDispatchers
import io.bitdrift.capture.utils.BuildTypeChecker
import io.bitdrift.capture.utils.SdkDirectory
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.asExecutor
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import java.io.File
import java.util.UUID
import kotlin.time.Duration
import kotlin.time.DurationUnit

typealias LoggerId = Long

internal class LoggerImpl(
    apiKey: String,
    apiUrl: HttpUrl,
    errorReporter: IErrorReporter? = null,
    configuration: Configuration,
    customFieldGetters: List<FieldGetter>,
    initialFields: Fields = emptyMap(),
    dateProvider: DateProvider?,
    private val errorHandler: ErrorHandler = ErrorHandler(),
    sessionStrategy: SessionStrategy,
    context: Context,
    private val clientAttributes: ClientAttributes =
        ClientAttributes(
            context,
            ProcessLifecycleOwner.get(),
        ),
    preferences: IPreferences = Preferences(context),
    sharedOkHttpClient: OkHttpClient = buildSharedOkHttpClient(),
    // This client is only used for temporary device code creation and internal
    // SDK error reporting, so defer constructing it until one of those paths runs.
    private val apiClient: Lazy<OkHttpCaptureApiClient> =
        lazy {
            OkHttpCaptureApiClient(apiUrl, apiKey, client = sharedOkHttpClient)
        },
    private var deviceCodeService: DeviceCodeService = DeviceCodeService(apiClient),
    activityManager: ActivityManager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager,
    private val bridge: IBridge = CaptureJniLibrary,
    private val eventListenerDispatcher: CaptureDispatchers.CommonBackground = CaptureDispatchers.CommonBackground,
    windowManager: IWindowManager = WindowManager(errorHandler),
    commandRegistry: CommandRegistry,
    commandDispatcher: CoroutineDispatcher,
    profiler: IProfiler = Profiler(context, commandDispatcher.asExecutor()),
    profileability: IProfileabilityChecker = ProfileabilityChecker(context),
    builtinCommandsInstaller: BuiltinCommandsInstaller =
        BuiltinCommandsInstaller(
            commandRegistry,
            listOf(
                ScreenshotCommand(PixelCopyScreenshotCapturer(windowManager)),
                ProfilingCommand(BuiltinCommand.STACK_SAMPLING_TRACE, profiler, profileability),
                ProfilingCommand(BuiltinCommand.HEAP_PROFILE_TRACE, profiler, profileability),
                ProfilingCommand(BuiltinCommand.SYSTEM_TRACE, profiler, profileability),
                ProfilingCommand(BuiltinCommand.MEMORY_DUMP, profiler, profileability),
                SettingsClearCommand(context),
                SettingsGetCommand(context),
                SettingsSetCommand(context),
                SettingsRemoveCommand(context),
                FileClearCommand(context),
                FileDeleteCommand(context),
                FileListCommand(context),
                FileSizeCommand(context),
            ),
        ),
) : IInternalLogger,
    ICompletedReportsProcessor,
    IRuntimeProvider {
    private val timestampProvider = dateProvider?.let(::TimestampProvider)
    private val customFieldsProvider =
        customFieldGetters.takeIf { it.isNotEmpty() }?.let {
            CustomFieldsProvider(it, errorHandler)
        }
    private val sdkDirectory: String
    private val batteryMonitor = BatteryMonitor(context)
    private val powerMonitor = PowerMonitor(context)
    private val diskUsageMonitor: DiskUsageMonitor
    private val threadCountMonitor = ThreadCountMonitor()
    private val memoryMetricsProvider = MemoryMetricsProvider(activityManager)
    private val appExitLogger: AppExitLogger
    private val crashProfileCollector: CrashProfileCollector?

    /** Keys of the SDK built-ins the core refused at start; reported on the SDKConfigured event. */
    private val refusedBuiltinCommands: List<String>
    private val runtime: JniRuntime
    private val localeAttributes = LocaleAttributes(context)
    private val networkAttributes = NetworkAttributes(context)
    private val ootbFieldProviders: List<IOotbFieldProvider> = listOf(localeAttributes, networkAttributes)
    private var jankStatsMonitor: JankStatsMonitor? = null

    // Session URLs are only needed when queried externally, so derive the
    // timeline base URL on first access. We replace only the first "api."
    // prefix when converting the Capture API host to the timeline host.
    private val sessionUrlBase: HttpUrl by lazy {
        HttpUrl
            .Builder()
            .scheme("https")
            .host(apiUrl.host.replaceFirst("api.", "timeline."))
            .addQueryParameter("utm_source", "sdk")
            .build()
    }

    private val resourceUtilizationTarget: ResourceUtilizationTarget
    private val eventsListenerTarget = EventsListenerTarget()

    private val sessionReplayTarget: ISessionReplayTarget
    private val captureUncaughtExceptionHandler: ICaptureUncaughtExceptionHandler = CaptureUncaughtExceptionHandler()

    private val latestAppExitInfoProvider: ILatestAppExitInfoProvider = LatestAppExitInfoProvider(activityManager, preferences)
    private val previousRunInfoResolver =
        PreviousRunInfoResolver(
            latestAppExitInfoProvider,
            preferences,
            captureUncaughtExceptionHandler,
            firstInstallTime = { clientAttributes.firstInstallTime },
        )
    private val isSdkDirectoryFirstCreated: Boolean

    private val issueReporter: IssueReporter? =
        if (configuration.enableFatalIssueReporting) {
            IssueReporter(
                internalLogger = this,
                backgroundThreadHandler = eventListenerDispatcher,
                dateProvider = dateProvider ?: SystemDateProvider(),
                latestAppExitInfoProvider = latestAppExitInfoProvider,
                captureUncaughtExceptionHandler = captureUncaughtExceptionHandler,
                memoryMetricsProvider = memoryMetricsProvider,
                tempDirectoryPath = context.cacheDir.path,
                anrSource = { exit ->
                    if (Build.VERSION.SDK_INT >= API_ANR) {
                        previousRunInfoResolver.anrSourceFor(exit) { CrashProfileSource.capture(context) }
                    } else {
                        null
                    }
                },
                tombstoneFallback = { exit ->
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        context.getSystemService(DropBoxManager::class.java)?.let { DropBoxTombstoneProvider(it).find(exit) }
                    } else {
                        null
                    }
                },
            )
        } else {
            null
        }

    @VisibleForTesting
    internal val loggerId: LoggerId

    init {
        val network =
            OkHttpCaptureStream(
                apiBaseUrl = apiUrl,
                okHttpClient = sharedOkHttpClient,
            )

        sdkDirectory = SdkDirectory.getPath(context)

        isSdkDirectoryFirstCreated = !File(sdkDirectory).exists()

        val localErrorReporter =
            errorReporter ?: ErrorReporterService(
                apiClient,
            )

        diskUsageMonitor =
            DiskUsageMonitor(
                preferences,
                context,
            )

        resourceUtilizationTarget =
            ResourceUtilizationTarget(
                memoryMetricsProvider,
                batteryMonitor,
                powerMonitor,
                diskUsageMonitor,
                threadCountMonitor,
                this,
                eventListenerDispatcher.executorService,
            )

        this.sessionReplayTarget =
            configuration.sessionReplayConfiguration?.let { sessionReplayConfiguration ->
                SessionReplayTarget(
                    configuration = sessionReplayConfiguration,
                    errorHandler,
                    context,
                    logger = this,
                    windowManager = windowManager,
                )
            } ?: NoopSessionReplayTarget()

        val sessionConfiguration = sessionStrategy.makeSessionConfiguration()
        val loggerId =
            bridge.createLogger(
                sdkDirectory,
                apiKey,
                "${apiUrl.scheme.lowercase()}://${apiUrl.host.lowercase()}:${apiUrl.port}",
                sessionConfiguration.initialSessionId,
                sessionConfiguration.inactivityTimeout?.inWholeMilliseconds ?: -1L,
                sessionConfiguration.makeSessionCallback(),
                timestampProvider,
                customFieldsProvider,
                clientAttributes.initialOotbFields() +
                    ootbFieldProviders.flatMap { it.initialOotbFields().toList() }.toTypedArray(),
                // TODO(Augustyniak): Pass `resourceUtilizationTarget`, `sessionReplayTarget`,
                //  and `eventsListenerTarget` as part of `startLogger` method call instead.
                // Pass the event listener target here and finish setting up
                // before the logger is actually started.
                resourceUtilizationTarget,
                sessionReplayTarget,
                // Pass the event listener target here and finish setting up
                // before the logger is actually started.
                eventsListenerTarget,
                clientAttributes.appId,
                clientAttributes.appVersion,
                clientAttributes.osVersion,
                clientAttributes.manufacturer,
                clientAttributes.model,
                clientAttributes.appVersionCode,
                clientAttributes.osApiLevel,
                clientAttributes.architecture,
                network,
                preferences,
                localErrorReporter,
                configuration.sleepMode == SleepMode.ENABLED,
                getIssueCallbackConfiguration(configuration),
                initialFields
                    .map { (key, value) -> Field(key, value.toFieldValue()) }
                    .toTypedArray(),
            )

        check(loggerId != -1L) { "initialization of the rust logger failed" }

        this.loggerId = loggerId

        runtime = JniRuntime(this.loggerId)
        ootbFieldProviders.forEach { it.start(this) }
        if (sessionReplayTarget is SessionReplayTarget) {
            sessionReplayTarget.runtime = runtime
        }
        diskUsageMonitor.runtime = runtime
        threadCountMonitor.runtime = runtime
        memoryMetricsProvider.runtime = runtime

        eventsListenerTarget.add(
            AppLifecycleListenerLogger(
                this,
                ProcessLifecycleOwner.get(),
                activityManager,
                runtime,
                eventListenerDispatcher.executorService,
            ),
        )
        addAppLaunchTimesTarget(context, activityManager)

        eventsListenerTarget.add(
            DeviceStateListenerLogger(
                this,
                context,
                batteryMonitor,
                powerMonitor,
                runtime,
                eventListenerDispatcher.executorService,
            ),
        )

        eventsListenerTarget.add(
            AppUpdateListenerLogger(
                this,
                clientAttributes,
                context,
                runtime,
                eventListenerDispatcher.executorService,
            ),
        )

        addJankStatsMonitorTarget(windowManager, context)

        configuration.crashProfilingMode?.warnIfUnsupportedApi(Build.VERSION.SDK_INT)
        if (Build.VERSION.SDK_INT >= API_ANR) {
            // TODO: Give profiling a dedicated serial dispatcher so profile copies and fsyncs
            // cannot stall platform events or previous-run report discovery on CommonBackground.
            val executor = eventListenerDispatcher.executorService
            val supportsOom = Build.VERSION.SDK_INT >= API_OOM
            crashProfileCollector =
                CrashProfileCollector(
                    context,
                    SystemTriggerProfiler(context, executor, supportsOom),
                    runtime,
                    { facts ->
                        CaptureJniLibrary.encodeCrashProfileSource(
                            facts.pid,
                            facts.bootCount,
                            facts.processStartElapsedNs,
                            facts.wallNs,
                            facts.elapsedNs,
                        )
                    },
                    CaptureJniLibrary::submitCrashProfile,
                    executor,
                    supportsOom,
                    configuration,
                    preferences,
                    CrashProfileStore(
                        File(sdkDirectory, CrashProfileStore.DIRECTORY),
                        runtime,
                    ),
                    previousRunInfoResolver::publishAnrSource,
                )
            // TODO: Reconcile persisted trigger ownership independently of platform_events.enabled.
            // When the listener never starts, even local opt-out cannot remove previously claimed types.
            eventsListenerTarget.add(crashProfileCollector)
        } else {
            crashProfileCollector = null
        }

        addWindowFocusFlushTarget(context, windowManager)

        appExitLogger =
            AppExitLogger(
                logger = this,
                runtime,
                memoryMetricsProvider = memoryMetricsProvider,
                latestAppExitInfoProvider = latestAppExitInfoProvider,
                captureUncaughtExceptionHandler = captureUncaughtExceptionHandler,
                sdkConfiguration = configuration,
            )

        // Install the app exit logger before the Capture logger is started to ensure
        // that logs emitted during the installation are the first logs emitted by the
        // Capture logger.
        appExitLogger.installAppExitLogger()

        refusedBuiltinCommands = builtinCommandsInstaller.install(this.loggerId, configuration.disabledBuiltinCommands)

        CaptureJniLibrary.startLogger(this.loggerId)

        startDebugOperationsAsNeeded(context)
    }

    override fun processIssueReports(reportProcessingSession: ReportProcessingSession) {
        CaptureJniLibrary.processIssueReports(this.loggerId, reportProcessingSession)
    }

    internal fun importCrashProfile(
        file: File,
        kind: CrashProfileKind,
        completion: (CaptureResult<Unit>) -> Unit,
    ) {
        val collector = crashProfileCollector
        if (Build.VERSION.SDK_INT < API_ANR || collector == null) {
            completion(CaptureResult.Failure(CrashProfileImportFailure("Crash profiles require Android 16 or newer")))
        } else {
            collector.importProfile(file, kind, completion)
        }
    }

    override fun onReportProcessingError(
        message: String,
        throwable: Throwable,
    ) {
        errorHandler.handleError(message, throwable)
    }

    override val sessionId: String
        get() = CaptureJniLibrary.getSessionId(this.loggerId) ?: "unknown"

    override val sessionUrl: String
        get() =
            sessionUrlBase
                .newBuilder()
                .addPathSegment("s")
                .addPathSegment(sessionId)
                .build()
                .toString()

    override val deviceId: String
        get() = CaptureJniLibrary.getDeviceId(this.loggerId) ?: "unknown"

    override val isTracingActive: Boolean
        get() = CaptureJniLibrary.isTracingActive(this.loggerId)

    fun getSdkStatus(): SdkStatus = CaptureJniLibrary.getSdkStatus(this.loggerId)

    override fun startNewSession() {
        this.startNewSession(null)
    }

    override fun startNewSession(sessionId: String?) {
        CaptureJniLibrary.startNewSession(this.loggerId, sessionId)
    }

    override fun createTemporaryDeviceCode(completion: (CaptureResult<String>) -> Unit) {
        CaptureJniLibrary.getDeviceId(this.loggerId)?.let { deviceId ->
            /**
             *  Access the `deviceId` when it is needed for creating the device code, rather than
             *  at Logger's initialization time. Accessing it later almost guarantees that the
             *  `deviceId` has been read and cached on the Tokio run-loop, making it a relatively
             *  cheap operation. This approach avoids the heavy operation of reading from
             *  `SharedPreferences`.
             */
            deviceCodeService.createTemporaryDeviceCode(deviceId, completion)
        } ?: completion(CaptureResult.Failure(SdkNotStartedError))
    }

    override fun logAppLaunchTTI(duration: Duration) {
        CaptureJniLibrary.writeAppLaunchTTILog(this.loggerId, duration.toDouble(DurationUnit.SECONDS))
    }

    override fun logScreenView(screenName: String) {
        // TODO(Fran): BIT-7953 reset replay timer
        sessionReplayTarget.captureScreen()
        jankStatsMonitor?.trackScreenNameChanged(screenName)
        CaptureJniLibrary.writeScreenViewLog(this.loggerId, screenName)
    }

    override fun startSpan(
        name: String,
        level: LogLevel,
        fields: Map<String, String>?,
        startTimeMs: Long?,
        parentSpanId: UUID?,
    ): Span = Span(this, name, level, fields?.toFields(), startTimeMs, parentSpanId)

    override fun log(httpRequestInfo: HttpRequestInfo) {
        logInternal(
            LogType.SPAN,
            LogLevel.DEBUG,
            httpRequestInfo.arrayFields,
            httpRequestInfo.matchingArrayFields,
        ) { httpRequestInfo.name }
    }

    override fun log(httpResponseInfo: HttpResponseInfo) {
        logInternal(
            LogType.SPAN,
            LogLevel.DEBUG,
            httpResponseInfo.arrayFields,
            httpResponseInfo.matchingArrayFields,
        ) { httpResponseInfo.name }
    }

    override fun log(
        level: LogLevel,
        fields: Map<String, String>?,
        throwable: Throwable?,
        message: () -> String,
    ) {
        logInternal(
            LogType.NORMAL,
            level,
            extractFields(fields, throwable),
            ArrayFields.EMPTY,
            null,
            false,
            message,
        )
    }

    override fun log(
        level: LogLevel,
        arrayFields: ArrayFields,
        throwable: Throwable?,
        message: () -> String,
    ) {
        logInternal(
            LogType.NORMAL,
            level,
            arrayFields,
            ArrayFields.EMPTY,
            null,
            false,
            message,
        )
    }

    override fun addField(
        key: String,
        value: String,
    ) {
        CaptureJniLibrary.addLogField(this.loggerId, key, value)
    }

    override fun updateOotbField(
        key: String,
        value: String,
    ) {
        CaptureJniLibrary.updateOotbLogField(this.loggerId, key, value)
    }

    override fun removeField(key: String) {
        CaptureJniLibrary.removeLogField(this.loggerId, key)
    }

    override fun setFeatureFlagExposure(
        name: String,
        variant: String,
    ) {
        CaptureJniLibrary.setFeatureFlagExposure(this.loggerId, name, variant)
    }

    override fun setEntityId(entityId: String) {
        CaptureJniLibrary.setEntityId(this.loggerId, entityId)
    }

    override fun clearEntityId() {
        CaptureJniLibrary.clearEntityId(this.loggerId)
    }

    override fun setFeatureFlagExposure(
        name: String,
        variant: Boolean,
    ) {
        // TODO(snowp): We should make the internal state store expose a way to set the bool directly
        CaptureJniLibrary.setFeatureFlagExposure(this.loggerId, name, variant.toString())
    }

    override fun setSleepMode(sleepMode: SleepMode) {
        CaptureJniLibrary.setSleepModeEnabled(this.loggerId, sleepMode == SleepMode.ENABLED)
    }

    @Suppress("TooGenericExceptionCaught")
    override fun logInternal(
        type: LogType,
        level: LogLevel,
        arrayFields: ArrayFields,
        matchingArrayFields: ArrayFields,
        attributesOverrides: LogAttributesOverrides?,
        blocking: Boolean,
        message: () -> String,
    ) {
        if (type == LogType.INTERNALSDK && !runtime.isEnabled(RuntimeFeature.INTERNAL_LOGS)) {
            return
        }
        try {
            val fields = if (arrayFields.isEmpty()) null else arrayFields
            val matchingFields = if (matchingArrayFields.isEmpty()) null else matchingArrayFields
            val previousRunSessionId =
                when (attributesOverrides) {
                    is LogAttributesOverrides.PreviousRunSessionId -> true
                    is LogAttributesOverrides.OccurredAt -> false
                    else -> false
                }
            val occurredAtTimestampMs: Long =
                when (attributesOverrides) {
                    is LogAttributesOverrides.PreviousRunSessionId -> attributesOverrides.occurredAtTimestampMs
                    is LogAttributesOverrides.OccurredAt -> attributesOverrides.occurredAtTimestampMs
                    else -> 0
                }

            bridge.writeLog(
                this.loggerId,
                type.value,
                level.value,
                message(),
                fields?.keys,
                fields?.values,
                matchingFields?.keys,
                matchingFields?.values,
                previousRunSessionId,
                occurredAtTimestampMs,
            )
            if (blocking) {
                flush(blocking = true)
            }
        } catch (e: Throwable) {
            errorHandler.handleError("write log", e)
        }
    }

    override fun logInternalError(
        throwable: Throwable?,
        blocking: Boolean,
        message: () -> String,
    ) {
        logInternal(
            type = LogType.INTERNALSDK,
            level = LogLevel.ERROR,
            arrayFields = ArrayFields.EMPTY,
            throwable = throwable,
            blocking = blocking,
        ) {
            message()
        }
    }

    override fun logInternal(
        type: LogType,
        level: LogLevel,
        arrayFields: ArrayFields,
        throwable: Throwable?,
        blocking: Boolean,
        message: () -> String,
    ) {
        val throwableFields =
            if (throwable == null) {
                ArrayFields.EMPTY
            } else {
                ArrayFields(
                    arrayOf("_error", "_error_details"),
                    arrayOf(throwable.javaClass.name.orEmpty(), throwable.message.orEmpty()),
                )
            }
        logInternal(
            type,
            level,
            arrayFields = combineFields(arrayFields, throwableFields),
            matchingArrayFields = ArrayFields.EMPTY,
            attributesOverrides = null,
            blocking = blocking,
            message,
        )
    }

    override fun handleInternalError(
        detail: String,
        throwable: Throwable?,
    ) {
        errorHandler.handleError(detail, throwable)
    }

    override fun logSessionReplayScreen(
        fields: Array<Field>,
        duration: Duration,
    ) {
        CaptureJniLibrary.writeSessionReplayScreenLog(
            this.loggerId,
            fields,
            duration.toDouble(DurationUnit.SECONDS),
        )
    }

    override fun isRuntimeFeatureEnabled(feature: RuntimeFeature): Boolean = runtime.isEnabled(feature)

    override fun getRuntimeConfigValue(config: RuntimeConfig): Int = runtime.getConfigValue(config)

    override fun getRuntimeStringConfigValue(config: RuntimeStringConfig): String = runtime.getConfigValue(config)

    override fun logResourceUtilization(
        arrayFields: ArrayFields,
        duration: Duration,
    ) {
        CaptureJniLibrary.writeResourceUtilizationLog(
            this.loggerId,
            arrayFields.toLegacyJniFields(),
            duration.toDouble(DurationUnit.SECONDS),
        )
    }

    override fun notifyMemoryPressureLevel(level: MemoryPressureLevel) {
        CaptureJniLibrary.writeMemoryPressureLevel(this.loggerId, level.nativeValue)
    }

    override fun getPreviousRunMemoryPressureLevel(): MemoryPressureLevel {
        val level = CaptureJniLibrary.previousMemoryPressureLevel(this.loggerId)
        return MemoryPressureLevel.entries.firstOrNull { it.nativeValue == level }
            ?: MemoryPressureLevel.Unknown
    }

    override fun flush(blocking: Boolean) {
        CaptureJniLibrary.flush(this.loggerId, blocking)
    }

    internal fun shouldLogAppUpdate(
        appVersion: String,
        appVersionCode: Long,
    ): Boolean = CaptureJniLibrary.shouldWriteAppUpdateLog(this.loggerId, appVersion, appVersionCode)

    internal fun logAppUpdate(
        appVersion: String,
        appVersionCode: Long,
        appSizeBytes: Long,
        durationS: Double,
    ) {
        CaptureJniLibrary.writeAppUpdateLog(this.loggerId, appVersion, appVersionCode, appSizeBytes, durationS)
    }

    internal fun extractFields(
        fields: Map<String, String>?,
        throwable: Throwable?,
    ): ArrayFields {
        val hasThrowable = throwable != null
        val fieldsSize = fields?.size ?: 0

        if (fieldsSize == 0 && !hasThrowable) {
            return ArrayFields.EMPTY
        }

        val throwableFieldCount = if (hasThrowable) 2 else 0
        val totalSize = fieldsSize + throwableFieldCount

        val keys = ArrayList<String>(totalSize)
        val values = ArrayList<String>(totalSize)

        fields?.forEach { (key, value) ->
            @Suppress("SENSELESS_COMPARISON")
            if (key != null && value != null) {
                keys.add(key)
                values.add(value)
            }
        }

        throwable?.let {
            keys.add("_error")
            values.add(it.javaClass.name.orEmpty())
            keys.add("_error_details")
            values.add(it.message.orEmpty())
        }

        return ArrayFields(
            keys.toTypedArray(),
            values.toTypedArray(),
        )
    }

    /**
     * Shuts down the native logger after stopping the event listeners and the OOTB field providers.
     * Their platform callbacks pass [loggerId] to JNI, so they must stop before the logger is shut
     * down and destroyed.
     */
    internal fun shutdown() {
        try {
            eventsListenerTarget.stop()
            ootbFieldProviders.forEach { it.stop() }
        } finally {
            CaptureJniLibrary.shutdown(loggerId)
        }
    }

    @Suppress("UnusedPrivateMember")
    private fun stopLoggingDefaultEvents() {
        appExitLogger.uninstallAppExitLogger()
    }

    internal data class SdkConfiguredDuration(
        val wholeStartDuration: Duration,
        val nativeLoadDuration: Duration,
        val loggerImplBuildDuration: Duration,
        val flushPreInitToNativeDuration: Duration,
    )

    /**
     * Emits the SDKConfigured event with details about its duration, caller thread, etc
     */
    @OptIn(ExperimentalBitdriftApi::class)
    internal fun writeSdkStartLog(
        appContext: Context,
        sdkConfiguredDuration: SdkConfiguredDuration,
        captureStartThread: String,
        preInitDroppedCallCount: Int = 0,
    ) {
        eventListenerDispatcher.executorService.execute {
            val installationSource =
                clientAttributes
                    .getInstallationSource(appContext, errorHandler)
            val isSessionReplayEnabled = sessionReplayTarget is SessionReplayTarget
            val baseFields =
                fieldsOf(
                    "_app_installation_source" to installationSource,
                    "_capture_start_thread" to captureStartThread,
                    "_is_sdk_directory_first_created" to isSdkDirectoryFirstCreated.toString(),
                    "_native_load_duration_ms" to
                        sdkConfiguredDuration.nativeLoadDuration
                            .toDouble(DurationUnit.MILLISECONDS)
                            .toString(),
                    "_logger_build_duration_ms" to
                        sdkConfiguredDuration.loggerImplBuildDuration
                            .toDouble(DurationUnit.MILLISECONDS)
                            .toString(),
                    "_pre_init_flush_to_native_duration_ms" to
                        sdkConfiguredDuration.flushPreInitToNativeDuration
                            .toDouble(DurationUnit.MILLISECONDS)
                            .toString(),
                    "_session_replay_enabled" to isSessionReplayEnabled.toString(),
                    "_pre_init_dropped_call_count" to preInitDroppedCallCount.toString(),
                )
            val fatalIssueFields =
                (
                    issueReporter?.getLogStatusFieldsMap()
                        ?: IssueReporter.getDisabledStatusFieldsMap()
                ).toFields()

            val builtinFields =
                fieldsOfOptional("_failed_builtin_commands" to refusedBuiltinCommands.takeIf { it.isNotEmpty() }?.joinToString(","))

            val sdkStartFields = combineFields(baseFields, fatalIssueFields, builtinFields)
            CaptureJniLibrary.writeSDKStartLog(
                this.loggerId,
                sdkStartFields.toLegacyJniFields(),
                sdkConfiguredDuration.wholeStartDuration.toDouble(DurationUnit.SECONDS),
            )
        }
    }

    internal fun getIssueProcessor(): IIssueReporterProcessor? = issueReporter?.getIssueReporterProcessor()

    internal fun getPreviousRunInfo(): PreviousRunInfo? = previousRunInfoResolver.get()

    /**
     * Initializes the issue reporter. Must be called immediately right after the LoggerImpl is created
     * so we can guarantee that any calls to Capture.Logger.* are valid within `onBeforeReportSend`
     */
    internal fun initIssueReporter() {
        issueReporter?.init(
            sdkDirectory = sdkDirectory,
            clientAttributes = clientAttributes,
            loggerId = loggerId,
            completedReportsProcessor = this,
        )
    }

    private fun startDebugOperationsAsNeeded(context: Context) {
        if (!BuildTypeChecker.isDebuggable(context)) {
            return
        }

        createTemporaryDeviceCode { result ->
            if (result is CaptureResult.Success) {
                Log.i("capture", "Temporary device code: ${result.value}")
            }
        }
    }

    private fun addAppLaunchTimesTarget(
        context: Context,
        activityManager: ActivityManager,
    ) {
        // Android refuses launch records and listeners to isolated processes with a SecurityException.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM && context is Application && !Process.isIsolated()) {
            eventsListenerTarget.add(
                AppLaunchTimesListenerLogger(
                    context,
                    this,
                    activityManager,
                    runtime,
                    eventListenerDispatcher.executorService,
                ),
            )
        }
    }

    private fun addWindowFocusFlushTarget(
        context: Context,
        windowManager: IWindowManager,
    ) {
        if (context is Application) {
            eventsListenerTarget.add(
                WindowFocusFlushLogger(
                    context,
                    this,
                    runtime,
                    windowManager,
                ),
            )
        } else {
            errorHandler.handleError("Couldn't start WindowFocusFlushLogger. Invalid application provided")
        }
    }

    private fun addJankStatsMonitorTarget(
        windowManager: IWindowManager,
        context: Context,
    ) {
        if (context is Application) {
            jankStatsMonitor =
                JankStatsMonitor(
                    context,
                    this,
                    ProcessLifecycleOwner.get(),
                    runtime,
                    windowManager,
                )
            jankStatsMonitor?.let {
                eventsListenerTarget.add(it)
            }
        } else {
            errorHandler.handleError("Couldn't start JankStatsMonitor. Invalid application provided")
        }
    }

    @OptIn(ExperimentalBitdriftApi::class)
    private fun getIssueCallbackConfiguration(configuration: Configuration): IssueCallbackConfiguration? =
        if (configuration.enableFatalIssueReporting) configuration.issueCallbackConfiguration else null
}

internal sealed class LogAttributesOverrides {
    data class PreviousRunSessionId(
        val occurredAtTimestampMs: Long,
    ) : LogAttributesOverrides()

    data class OccurredAt(
        val occurredAtTimestampMs: Long,
    ) : LogAttributesOverrides()
}
