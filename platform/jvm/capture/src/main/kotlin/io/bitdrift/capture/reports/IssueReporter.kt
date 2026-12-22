// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports

import android.app.ApplicationExitInfo
import android.os.Build
import android.util.Log
import androidx.annotation.VisibleForTesting
import io.bitdrift.capture.Capture.LOG_TAG
import io.bitdrift.capture.IInternalLogger
import io.bitdrift.capture.LoggerId
import io.bitdrift.capture.TombstoneProtos.Tombstone
import io.bitdrift.capture.attributes.IClientAttributes
import io.bitdrift.capture.common.IBackgroundThreadHandler
import io.bitdrift.capture.events.performance.IMemoryMetricsProvider
import io.bitdrift.capture.providers.DateProvider
import io.bitdrift.capture.reports.IssueReporterState.NotInitialized
import io.bitdrift.capture.reports.IssueReporterState.RuntimeState
import io.bitdrift.capture.reports.exitinfo.ILatestAppExitInfoProvider
import io.bitdrift.capture.reports.exitinfo.LatestAppExitReasonResult
import io.bitdrift.capture.reports.jvmcrash.ICaptureUncaughtExceptionHandler
import io.bitdrift.capture.reports.jvmcrash.IJvmCrashListener
import io.bitdrift.capture.reports.persistence.IssueReporterStore
import io.bitdrift.capture.reports.processor.ICompletedReportsProcessor
import io.bitdrift.capture.reports.processor.IIssueReporterProcessor
import io.bitdrift.capture.reports.processor.IssueReporterProcessor
import io.bitdrift.capture.reports.processor.JniStreamingReportProcessor
import io.bitdrift.capture.reports.processor.ReportProcessingSession
import io.bitdrift.capture.threading.CaptureDispatchers
import io.bitdrift.capture.utils.ConfigCache
import java.io.File
import kotlin.time.Duration
import kotlin.time.DurationUnit
import kotlin.time.TimeSource

/**
 * Reports different Issue Types (JVM crash, ANR, native, StrictMode, etc).
 *
 * @param internalLogger Logger used for internal SDK errors/diagnostics.
 * @param backgroundThreadHandler Handler for background thread operations.
 * @param latestAppExitInfoProvider Provider for retrieving latest app exit information.
 * @param captureUncaughtExceptionHandler Handler for uncaught exceptions.
 * @param dateProvider Date source used when building report payload metadata.
 * @param tempDirectoryPath Writable directory used to buffer ANR traces while parsing.
 * @param anrSource Looks up the SDK source facts for the exited process.
 * @param tombstoneFallback Looks up a native crash tombstone when the exit record has no trace.
 */
internal class IssueReporter(
    private val internalLogger: IInternalLogger,
    private val backgroundThreadHandler: IBackgroundThreadHandler = CaptureDispatchers.CommonBackground,
    private val latestAppExitInfoProvider: ILatestAppExitInfoProvider,
    private val captureUncaughtExceptionHandler: ICaptureUncaughtExceptionHandler,
    private val dateProvider: DateProvider,
    private val memoryMetricsProvider: IMemoryMetricsProvider,
    private val tempDirectoryPath: String,
    private val anrSource: (ApplicationExitInfo) -> ByteArray? = { null },
    private val tombstoneFallback: (ApplicationExitInfo) -> Tombstone? = { null },
) : IIssueReporter,
    IJvmCrashListener {
    // written on the background worker once prior reports are processed, and read from whichever
    // thread happens to be crashing
    @Volatile
    @VisibleForTesting
    internal var issueReporterState: IssueReporterState = NotInitialized
        private set
    private var initializationDuration: Duration? = null
    private var issueReporterProcessor: IIssueReporterProcessor? = null

    /**
     * Initializes the IssueReporter handler once we have the required dependencies available
     */
    override fun init(
        sdkDirectory: String,
        clientAttributes: IClientAttributes,
        completedReportsProcessor: ICompletedReportsProcessor,
        loggerId: LoggerId,
    ) {
        if (issueReporterState != NotInitialized) {
            Log.e(LOG_TAG, "Issue reporting already being initialized")
            return
        }
        val duration = TimeSource.Monotonic.markNow()

        // setting immediate value to avoid re-initializing if the first state check takes time
        issueReporterState = IssueReporterState.Initializing

        getRuntimeState(sdkDirectory)
            .takeIf { state -> state != RuntimeState.Enabled }
            ?.let { state ->
                issueReporterState = state
                initializationDuration = duration.elapsedNow()
                return
            }

        runCatching {
            // Sweep before exposing the processor or installing the crash handler.
            IssueReporterStore.removeAbandonedStagingFiles(sdkDirectory)
            issueReporterProcessor =
                buildDefaultIssueReporterProcessor(
                    sdkDirectory,
                    clientAttributes,
                    loggerId,
                    dateProvider,
                    internalLogger,
                    memoryMetricsProvider,
                    tempDirectoryPath,
                    anrSource,
                    tombstoneFallback,
                )
            captureUncaughtExceptionHandler.install(this)
            processPriorReports(completedReportsProcessor)
        }.getOrElse {
            logError(completedReportsProcessor, it)
            issueReporterState =
                IssueReporterState.InitializationFailed
        }
        initializationDuration = duration.elapsedNow()
    }

    /**
     * Returns the underlying report processor
     */
    internal fun getIssueReporterProcessor(): IIssueReporterProcessor? = issueReporterProcessor

    /**
     * Returns the current init state
     */
    override fun initializationState(): IssueReporterState = issueReporterState

    /**
     * Processes any JVM crash.
     */
    override fun onJvmCrash(
        thread: Thread,
        throwable: Throwable,
    ) {
        internalLogger.notifyMemoryPressureLevel(memoryMetricsProvider.getCurrentJvmMemoryPressureLevel())

        issueReporterProcessor?.processJvmCrash(
            callerThread = thread,
            throwable = throwable,
            allThreads = Thread.getAllStackTraces(),
        )
    }

    override fun getLogStatusFieldsMap(): Map<String, String> =
        buildMap {
            put(FATAL_ISSUE_REPORTING_STATE_KEY, issueReporterState.readableType)
            initializationDuration?.let {
                put(FATAL_ISSUE_REPORTING_DURATION_MILLI_KEY, it.toDouble(DurationUnit.MILLISECONDS).toString())
            }
        }

    private fun getRuntimeState(sdkDirectory: String): RuntimeState =
        runCatching {
            val configFile = File(sdkDirectory, "reports/config.csv")

            // For initial app installation/clear cache.
            // The configuration wasn't written to disk yet, so we are intentionally enabling crash
            // reporting to not miss any of those early crashes
            if (!configFile.exists()) {
                return RuntimeState.Enabled
            }

            val config = ConfigCache.readValues(configFile)
            return when (config["crash_reporting.enabled"]) {
                true -> RuntimeState.Enabled
                false -> RuntimeState.Disabled
                else -> RuntimeState.MissingFlag
            }
        }.getOrElse {
            RuntimeState.Invalid
        }

    private fun processPriorReports(completedReportsProcessor: ICompletedReportsProcessor) {
        backgroundThreadHandler.runAsync {
            runCatching {
                persistLastExitReasonIfNeeded()
                completedReportsProcessor.processIssueReports(ReportProcessingSession.PreviousRun)
            }.onSuccess {
                issueReporterState =
                    IssueReporterState.Initialized
            }.onFailure {
                logError(completedReportsProcessor, it)
                issueReporterState =
                    IssueReporterState.InitializationFailed
            }
        }
    }

    private fun persistLastExitReasonIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return
        }
        val latestAppExitReasonResult = latestAppExitInfoProvider.get()
        if (latestAppExitReasonResult is LatestAppExitReasonResult.Valid) {
            issueReporterProcessor?.processAppExitReport(latestAppExitReasonResult.applicationExitInfo)
        }
    }

    private fun logError(
        completedReportsProcessor: ICompletedReportsProcessor,
        throwable: Throwable,
    ) {
        val errorMessage =
            "Error while initializing reporter. $throwable"
        completedReportsProcessor.onReportProcessingError(errorMessage, throwable)
        Log.e(LOG_TAG, errorMessage, throwable)
    }

    internal companion object {
        private const val FATAL_ISSUE_REPORTING_DURATION_MILLI_KEY = "_fatal_issue_reporting_duration_ms"
        private const val FATAL_ISSUE_REPORTING_STATE_KEY = "_fatal_issue_reporting_state"

        fun getDisabledStatusFieldsMap(): Map<String, String> =
            buildMap {
                put(FATAL_ISSUE_REPORTING_STATE_KEY, IssueReporterState.ClientDisabled.readableType)
            }

        fun buildDefaultIssueReporterProcessor(
            sdkDirectory: String,
            clientAttributes: IClientAttributes,
            loggerId: LoggerId,
            dateProvider: DateProvider,
            internalLogger: IInternalLogger,
            memoryMetricsProvider: IMemoryMetricsProvider,
            tempDirectoryPath: String,
            anrSource: (ApplicationExitInfo) -> ByteArray?,
            tombstoneFallback: (ApplicationExitInfo) -> Tombstone?,
        ): IIssueReporterProcessor =
            IssueReporterProcessor(
                IssueReporterStore(sdkDirectory),
                clientAttributes,
                JniStreamingReportProcessor(loggerId, clientAttributes),
                dateProvider,
                internalLogger,
                memoryMetricsProvider,
                tempDirectoryPath,
                anrSource = anrSource,
                tombstoneFallback = tombstoneFallback,
            )
    }
}
