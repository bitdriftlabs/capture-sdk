// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture

import io.bitdrift.capture.attributes.IClientAttributes
import io.bitdrift.capture.commands.BuiltinCommandRequest
import io.bitdrift.capture.commands.CommandAttachment
import io.bitdrift.capture.commands.ICommandBridge
import io.bitdrift.capture.commands.ICommandDispatcher
import io.bitdrift.capture.error.IErrorReporter
import io.bitdrift.capture.network.ICaptureNetwork
import io.bitdrift.capture.providers.Field
import io.bitdrift.capture.providers.session.SessionCallback
import io.bitdrift.capture.reports.IssueCallbackConfiguration
import io.bitdrift.capture.reports.processor.ReportProcessingSession
import okio.IOException
import java.io.InputStream

// We use our own type here instead of a builtin function to allow us to avoid proguard-rewriting this class.

/**
 * Handle to allow for lazy loading of an exception stacktrace.
 */
interface StackTraceProvider {
    /**
     * Invoked to produce the stack trace for the exception that is being reported.
     */
    fun invoke(): String?
}

@Suppress("UndocumentedPublicClass")
internal object CaptureJniLibrary : IBridge, ICommandBridge {
    /**
     * Loads the shared library. This is safe to call multiple times.
     */
    fun load() {
        System.loadLibrary("capture")
    }

    /**
     * Creates a new logger, returning a handle that can be used to interact with the logger.
     *
     * @param sdkDirectory the directory to use when persisting data and/or configuration
     * @param apiKey the key used to authenticate the application with Bitdrift services.
     * @param targetDomain the canonical authority of the Capture API endpoint.
     * @param initialSessionId optional session ID to use when starting Capture.
     * @param inactivityTimeoutMilliseconds inactivity timeout in milliseconds, or a negative value
     * to disable inactivity-driven rotation.
     * @param sessionCallback optional recipient for session ID changes.
     * @param timestampProvider optional provider for custom log timestamps.
     * @param customFieldsProvider optional provider for custom log fields.
     * @param initialOotbFields the OOTB fields to use before the logger accepts logs.
     * @param resourceUtilizationTarget used to inform platform layer about a need to emit a resource log.
     * @param sessionReplayTarget used to inform platform layer about a need to emit session replay logs.
     * @param eventsListenerTarget responsible for listening to platform events and emitting logs in response to them.
     * @param applicationId the application ID of the current app, used to identify with the backend
     * @param applicationVersion the version of the current app, used to identify with the backend
     * @param osVersion the operating system version of the current device, used to identify with the backend
     * @param manufacturer the device manufacturer, used to identify with the backend on Android
     * @param model the host device model, used to identify with the backend
     * @param appVersionCode the application version code
     * @param osApiLevel the Android API level
     * @param architecture the device CPU architecture
     * @param network the network implementation to use to communicate with the backend
     * @param preferences the preferences storage to use for persistent storage of simple settings and configuration.
     * @param errorReporter the error reporter to use for reporting error to bitdrift services.
     * @param startInSleepMode true to initialize in sleep mode
     * @param initialFields fields to seed at SDK startup. Later addField calls can update them.
     * @param initialLabels application labels to apply at startup, or null to restore saved labels.
     */
    external override fun createLogger(
        sdkDirectory: String,
        apiKey: String,
        targetDomain: String,
        initialSessionId: String?,
        inactivityTimeoutMilliseconds: Long,
        sessionCallback: SessionCallback?,
        timestampProvider: ITimestampProvider?,
        customFieldsProvider: ICustomFieldsProvider?,
        initialOotbFields: Array<Field>,
        resourceUtilizationTarget: IResourceUtilizationTarget,
        sessionReplayTarget: ISessionReplayTarget,
        eventsListenerTarget: IEventsListenerTarget,
        applicationId: String,
        applicationVersion: String,
        osVersion: String,
        manufacturer: String,
        model: String,
        appVersionCode: Long,
        osApiLevel: Int,
        architecture: String,
        network: ICaptureNetwork,
        preferences: IPreferences,
        errorReporter: IErrorReporter,
        startInSleepMode: Boolean,
        issueCallbackConfiguration: IssueCallbackConfiguration?,
        initialFields: Array<Field>,
        initialLabels: Map<String, String>?,
    ): Long

    /**
     * Starts the logger. You must call this function exactly once before you start using created
     * logger to emit logs.
     *
     * @param loggerId the ID of the logger to start.
     */
    external fun startLogger(loggerId: Long)

    /**
     * Returns a point-in-time snapshot of the SDK's operational status.
     *
     * @param loggerId the ID of the logger to query.
     * @return an [SdkStatus] object with the current SDK state.
     */
    external fun getSdkStatus(loggerId: Long): SdkStatus

    /**
     * Destroys the logger associated with the provided logger id. If called more than once for a
     * given logger, subsequent calls will be no-ops.
     *
     * @param loggerId the ID of the logger to destroy
     */
    external fun destroyLogger(loggerId: Long)

    /**
     * Starts a new session using configured session strategy.
     *
     * @param loggerId the logger to start a new session for.
     */
    external fun startNewSession(
        loggerId: Long,
        sessionId: String?,
    )

    /**
     * Returns currently active session Id.
     *
     * @param loggerId the logger to get the active session Id from.
     */
    external fun getSessionId(loggerId: Long): String?

    /**
     * Returns the device ID. The ID is generated the first time it is accessed.
     * Consecutive calls to this method return the same value.
     */
    external fun getDeviceId(loggerId: Long): String?

    /**
     * Returns true when workflow-controlled tracing is active for the current session.
     */
    external fun isTracingActive(loggerId: Long): Boolean

    /**
     * Adds a field that should be attached to all logs emitted by the logger going forward.
     * If a field with a given key has already been registered with the logger, its value is
     * overridden with the new value.
     *
     * Fields added with this method take precedence over fields returned by registered `FieldProvider`s
     * and are overwritten by custom logs emitted.
     *
     * @param loggerId the logger to add the field to.
     * @param key the name of the field to add.
     * @param value the value of the field to add.
     */
    external fun addLogField(
        loggerId: Long,
        key: String,
        value: String,
    )

    /**
     * Adds or replaces an SDK-owned OOTB field without allowing user-provided fields to override
     * it. This is reserved for Capture's platform implementations.
     */
    external fun updateOotbLogField(
        loggerId: Long,
        key: String,
        value: String,
    )

    /**
     * Removes a field with a given key. This operation does nothing if the field
     * with the given key is not registered with the logger.
     *
     * @param loggerId the logger to remove the field from.
     * @param key the name of the field to remove.
     */
    external fun removeLogField(
        loggerId: Long,
        key: String,
    )

    /**
     * Sets a feature flag exposure with a variant.
     *
     * @param name the name of the flag exposure to set
     * @param variant the variant of the flag exposure as a string
     */
    external fun setFeatureFlagExposure(
        loggerId: Long,
        name: String,
        variant: String,
    )

    /**
     * Sets an entity identifier that is persisted and attached to static device metadata.
     * The value is hashed for storage and the exact value is never persisted.
     *
     * @param loggerId the logger to set the entity identifier for.
     * @param entityId entity identifier.
     */
    external fun setEntityId(
        loggerId: Long,
        entityId: String,
    )

    /**
     * Clears the current entity identifier.
     *
     * @param loggerId the logger to clear the entity identifier for.
     */
    external fun clearEntityId(loggerId: Long)

    external fun setLabel(
        loggerId: Long,
        key: String,
        value: String,
    ): Boolean

    external fun removeLabel(
        loggerId: Long,
        key: String,
    ): Boolean

    external fun replaceLabels(
        loggerId: Long,
        labels: Map<String, String>,
    ): Boolean

    /**
     * Sets a feature flag exposure with a boolean variant.
     *
     * @param name the name of the flag exposure to set
     * @param variant the boolean variant of the flag exposure
     */
    external fun setFeatureFlagExposureBool(
        loggerId: Long,
        name: String,
        variant: Boolean,
    )

    /**
     * Writes a log to the Capture logger.
     *
     * @param loggerId the ID of the logger to write to.
     * @param logType the type of the log to be logged.
     * @param logLevel the log level of the log.
     * @param log the log message of the log.
     * @param fieldKeys array of field keys (parallel to fieldValues), or null if there are no fields.
     * @param fieldValues array of field values (parallel to fieldKeys), or null if there are no fields.
     * @param matchingFieldKeys array of matching field keys, or null if there are no matching fields.
     * @param matchingFieldValues array of matching field values, or null if there are no matching fields.
     * @param usePreviousProcessSessionId if set to true, this log will be emitted with the session ID
     *        corresponding to the last session ID during the previous process run.
     * @param overrideOccurredAtUnixMilliseconds used to override the timestamp of the log.
     */
    external fun writeLog(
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
    )

    /**
     * Shuts down the logger, blocking until the event loop has terminated. This is not yet ready
     * to be exposed as a public API due to lack of testing and no timeout on the blocking wait.
     */
    external fun shutdown(loggerId: Long)

    /**
     * Writes a session replay log.
     *
     * @param loggerId the ID of the logger to write to.
     * @param fields the fields to include with the log.
     * @param duration the duration of time the preparation of the session replay log took, in seconds.
     */
    external fun writeSessionReplayScreenLog(
        loggerId: Long,
        fields: Array<Field>,
        duration: Double,
    )

    /** Registers an SDK-owned numeric built-in before logger startup. */
    external override fun registerBuiltinCommand(
        loggerId: Long,
        commandType: Int,
        key: String,
        artifactType: String,
        timeoutMs: Long,
        dispatcher: ICommandDispatcher,
    ): Boolean

    /**
     * Registers a platform handler for an application-defined command, replacing any handler
     * previously registered with the same key.
     *
     * @param loggerId the ID of the logger to register the command with.
     * @param key the registered command key.
     * @param dispatcher the dispatcher invoked for every invocation of the command.
     */
    external override fun registerCommand(
        loggerId: Long,
        key: String,
        dispatcher: ICommandDispatcher,
    )

    /**
     * Unregisters the handler for an application-defined command.
     *
     * @param loggerId the ID of the logger to unregister the command from.
     * @param key the registered command key.
     * @return whether a handler was removed.
     */
    external override fun unregisterCommand(
        loggerId: Long,
        key: String,
    ): Boolean

    override fun completeCommand(
        invocationId: Long,
        errorCode: String?,
        errorMessage: String?,
        fields: Array<Field>,
        attachment: CommandAttachment?,
    ): Boolean =
        completeCommand(
            invocationId = invocationId,
            errorCode = errorCode,
            errorMessage = errorMessage,
            fields = fields,
            attachment = attachment?.takeIf { it.file == null }?.bytes,
            attachmentPath = attachment?.file?.path,
            attachmentContentType = attachment?.contentType,
        )

    override fun completeBuiltinRequest(
        invocationId: Long,
        fields: Array<Field>,
        builtin: BuiltinCommandRequest,
    ): Boolean {
        val arguments = builtin.arguments.toList()
        val encoded = arguments.map { (_, argument) -> argument.encode() }
        return completeBuiltinCommand(
            invocationId = invocationId,
            fields = fields,
            commandType = builtin.commandType,
            names = arguments.map { it.first }.toTypedArray(),
            types = encoded.map { it.first }.toIntArray(),
            values = encoded.map { it.second }.toTypedArray(),
        )
    }

    private external fun completeBuiltinCommand(
        invocationId: Long,
        fields: Array<Field>,
        commandType: Int,
        names: Array<String>,
        types: IntArray,
        values: Array<Any>,
    ): Boolean

    /**
     * Completes an in-flight command invocation.
     *
     * @param invocationId the invocation ID received through [ICommandDispatcher.dispatch].
     * @param errorCode a [io.bitdrift.capture.commands.CommandErrorCode.wire] value selecting the
     * Rust `CommandError` variant, or null when the command succeeded.
     * @param errorMessage the failure detail; null when the command succeeded.
     * @param fields the fields describing the command result.
     * @param attachment optional binary attachment for a successful result.
     * @param attachmentPath optional absolute file path, mutually exclusive with [attachment].
     * @param attachmentContentType the MIME type; null iff both attachment sources are null.
     * @return whether Rust accepted ownership of the result and any attachment file.
     */
    external fun completeCommand(
        invocationId: Long,
        errorCode: String?,
        errorMessage: String?,
        fields: Array<Field>,
        attachment: ByteArray?,
        attachmentPath: String?,
        attachmentContentType: String?,
    ): Boolean

    /**
     * Writes a resource utilization log.
     *
     * @param loggerId the ID of the logger to write to.
     * @param fields the fields to include with the log.
     * @param duration the duration of time the preparation of the resource log took, in seconds.
     */
    external fun writeResourceUtilizationLog(
        loggerId: Long,
        fields: Array<Field>,
        duration: Double,
    )

    /**
     * Writes an SDK started log.
     *
     * @param loggerId the ID of the logger to write to.
     * @param fields the fields to include with the log.
     * @param durationMs the duration of time the SDK configuration took.
     */
    external fun writeSDKStartLog(
        loggerId: Long,
        fields: Array<Field>,
        duration: Double,
    )

    /**
     * Checks whether the app update log should be written.
     *
     * @param loggerId the ID of the logger to write to use.
     * @param appVersion the version of the app.
     * @param appVersionCode the app build number.
     */
    external fun shouldWriteAppUpdateLog(
        loggerId: Long,
        appVersion: String,
        appVersionCode: Long,
    ): Boolean

    /**
     * Writes an app update log.
     *
     * @param loggerId the ID of the logger to write to.
     * @param appVersion
     * @param appVersionCode
     * @param appInstallSizeBytes the size of the app installation. Expressed in bytes.
     * @param durationS the duration of time the preparation of the log took. Expressed in seconds.
     */
    external fun writeAppUpdateLog(
        loggerId: Long,
        appVersion: String,
        appVersionCode: Long,
        appInstallSizeBytes: Long,
        durationS: Double,
    )

    /**
     * Writes an app launch TTI log. The method should be called only once per logger Id. Consecutive calls
     * have no effect.
     *
     * @param loggerId the ID of the logger to write to.
     * @param durationS the time between a user's intent to launch the app and when the app becomes
     *                  interactive. Expressed in seconds. Calls with a negative duration are ignored.
     */
    external fun writeAppLaunchTTILog(
        loggerId: Long,
        durationS: Double,
    )

    /**
     * Writes a screen view log.
     *
     * @param loggerId the ID of the logger to write to.
     * @param screenName the name of the screen.
     */
    external fun writeScreenViewLog(
        loggerId: Long,
        screenName: String,
    )

    /**
     * Flushes logger's state to disk.
     *
     * @param blocking Whether the method should return only after the flushing completes.
     */
    external fun flush(
        loggerId: Long,
        blocking: Boolean,
    )

    /**
     * Writes an error message to the internal debugger. Using this over other native logging
     * mechanisms has the benefit of being correctly sequenced in with other logging calls with no
     * chance of races.
     */
    external fun debugError(message: String)

    /**
     * Writes an debug message to the internal debugger. Using this over other native logging
     * mechanisms has the benefit of being correctly sequenced in with other logging calls with no
     * chance of races.
     */
    external fun debugDebug(message: String)

    /**
     * Sets the log level of the internal bitdrift debugger to DEBUG.
     */
    external fun enableDebugLogging()

    /**
     * Called to report an error via the ErrorReporter. This is preferred over calling the ErrorReporter
     * directly as it allows for centralized control over error flood controls.
     */
    external fun reportError(
        message: String,
        stackTraceProvider: StackTraceProvider,
    )

    /**
     * Sets sleep mode on or off
     *
     * @param loggerId the ID of the logger to update
     * @param enabled true if sleep mode should be activated
     */
    external fun setSleepModeEnabled(
        loggerId: Long,
        enabled: Boolean,
    )

    /**
     * Sets the current memory pressure level
     *
     * @param level e.g. normal, warning, critical
     */
    external fun writeMemoryPressureLevel(
        loggerId: Long,
        level: Int,
    )

    external fun previousMemoryPressureLevel(loggerId: Long): Int

    /**
     * Sends a signal to the native layer to process issue reports
     * @param loggerId The logger ID
     * @param reportProcessingSession The report processing session type
     */
    external fun processIssueReports(
        loggerId: LoggerId,
        reportProcessingSession: ReportProcessingSession,
    )

    /**
     * Synchronously report the ANR present in the stream with supplemental metadata
     *
     * @param stream          The InputStream containing ANR details
     * @param timestampMillis The time at which the event took place
     * @param destinationPath Target file path to write the report
     * @param tempDirectoryPath Writable directory used to buffer the ANR trace while parsing
     * @param attributes Client attributes used for dynamic report metadata
     * @param processId The exited process, used as the report's process ID
     * @param crashProfileSource The SDK's saved source data for the exited process; attached only if it
     * encodes source facts for [processId]
     */
    @Throws(IOException::class, IllegalArgumentException::class)
    external fun processAndPersistANR(
        loggerId: LoggerId,
        stream: InputStream?,
        timestampMillis: Long,
        destinationPath: String,
        tempDirectoryPath: String,
        attributes: IClientAttributes,
        runningState: String?,
        appExitDescription: String?,
        memoryPressureLevel: Int,
        isFileSizeOptimizationEnabled: Boolean,
        processId: Int,
        crashProfileSource: ByteArray?,
    )

    /**
     * Encodes this process's facts, with a fresh run identity, as an opaque crash-profile source
     * stored in the ANR source preference and JVM OutOfMemoryError reports.
     *
     * @return the encoded `CrashProfileSource`, or null if encoding failed
     */
    external fun encodeCrashProfileSource(
        pid: Int,
        bootCount: Int,
        processStartElapsedNs: Long,
        wallNs: Long,
        elapsedNs: Long,
    ): ByteArray?

    /**
     * Hands a successful system-triggered profile to native crash-profile attribution, which
     * uploads it with its matching reports or otherwise deletes it.
     *
     * @param path the platform result file
     * @param kind `anr` or `oom`
     * @param retainUnmatched keep a live result that matches no report yet, so the next process
     * can resubmit it once after its startup report pass
     */
    external fun submitCrashProfile(
        path: String,
        kind: String,
        retainUnmatched: Boolean,
    )

    /**
     * Processes and persists a JavaScript error report to disk
     *
     * @param errorName The main readable error name
     * @param errorMessage The detailed JavaScript error message
     * @param stackTrace Raw stacktrace
     * @param isFatal Indicates if this is a fatal JSError issue
     * @param engine Engine type (e.g. hermes/JSC)
     * @param debugId Debug id that will be used for de-minification
     * @param timestampMillis The time at which the event took place
     * @param destinationPath Target file path to write the report
     * @param attributes Client attributes used for dynamic report metadata
     * @param sdkVersion bitdrift's React Native SDK version(e.g 8.1)
     */
    external fun processAndPersistJavaScriptError(
        loggerId: LoggerId,
        errorName: String,
        errorMessage: String,
        stackTrace: String,
        isFatal: Boolean,
        engine: String,
        debugId: String,
        timestampMillis: Long,
        destinationPath: String,
        attributes: IClientAttributes,
        sdkVersion: String,
    )
}
