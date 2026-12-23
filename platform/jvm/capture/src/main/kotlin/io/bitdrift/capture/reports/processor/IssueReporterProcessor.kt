// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports.processor

import android.app.ActivityManager.RunningAppProcessInfo
import android.app.ApplicationExitInfo
import android.os.Build
import android.os.Process
import android.os.strictmode.Violation
import androidx.annotation.RequiresApi
import com.google.flatbuffers.FlatBufferBuilder
import io.bitdrift.capture.BuildConstants
import io.bitdrift.capture.CaptureRuntimeProvider
import io.bitdrift.capture.IInternalLogger
import io.bitdrift.capture.IRuntimeProvider
import io.bitdrift.capture.TombstoneProtos.Tombstone
import io.bitdrift.capture.attributes.ClientAttributes
import io.bitdrift.capture.attributes.IClientAttributes
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.events.performance.IMemoryMetricsProvider
import io.bitdrift.capture.providers.DateProvider
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppBuildNumber
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.Architecture
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.DeviceMetrics
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.DeviceMetrics.Companion.createCpuAbisVector
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.OSBuild
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.Platform
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.ReportType
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.SDKInfo
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.Timestamp
import io.bitdrift.capture.reports.persistence.IIssueReporterStore
import io.bitdrift.capture.reports.profiling.CrashProfileSource
import java.io.InputStream
import kotlin.time.DurationUnit
import kotlin.time.toDuration

/**
 * Process reports into a packed format
 */
internal class IssueReporterProcessor(
    private val reporterIssueStore: IIssueReporterStore,
    private val clientAttributes: IClientAttributes,
    private val streamingReportsProcessor: IStreamingReportProcessor,
    private val dateProvider: DateProvider,
    private val internalLogger: IInternalLogger,
    private val memoryMetricsProvider: IMemoryMetricsProvider,
    private val tempDirectoryPath: String,
    private val runtimeProvider: IRuntimeProvider = CaptureRuntimeProvider,
    private val anrSource: (ApplicationExitInfo) -> ByteArray? = { null },
    private val tombstoneFallback: (ApplicationExitInfo) -> Tombstone? = { null },
) : IIssueReporterProcessor {
    companion object {
        // Initial size for file builder buffer
        private const val FBS_BUILDER_DEFAULT_SIZE = 1024
    }

    private val isFileSizeOptimizationEnabled = runtimeProvider.isRuntimeFeatureEnabled(RuntimeFeature.OPTIMIZE_FATAL_ISSUE_REPORT_SIZE)

    /**
     * Processes and persists a JavaScript report.
     *  @param errorName The main readable error name
     *  @param message The detailed JavaScript error message
     *  @param stack Raw stacktrace
     *  @param isFatalIssue Indicates if this is a fatal JSError issue
     *  @param engine Engine type (e.g. hermes/JSC)
     * @param debugId Debug id that will be used for de-minification
     * @param sdkVersion bitdrift's React Native SDK version(e.g 8.1)
     */
    override fun processJavaScriptReport(
        errorName: String,
        message: String,
        stack: String,
        isFatalIssue: Boolean,
        engine: String,
        debugId: String,
        sdkVersion: String,
    ) {
        runCatching {
            val timestamp = dateProvider.invoke().time
            val destinationPath =
                if (isFatalIssue) {
                    reporterIssueStore.generateFatalIssueFilePath()
                } else {
                    reporterIssueStore.generateNonFatalIssueFilePath()
                }

            streamingReportsProcessor.processAndPersistJavaScriptError(
                JavaScriptErrorReport(
                    errorName = errorName,
                    errorMessage = message,
                    stackTrace = stack,
                    isFatal = isFatalIssue,
                    engine = engine,
                    debugId = debugId,
                    timestampMillis = timestamp,
                    destinationPath = destinationPath,
                    sdkVersion = sdkVersion,
                ),
            )
        }.onFailure {
            internalLogger.logInternalError(
                throwable = it,
            ) {
                "Error while persisting and processing a JavaScriptError"
            }
        }
    }

    /**
     * Processes an app exit report for supported fatal reasons such as ANRs and native crashes.
     *
     * @param applicationExit The Android framework exit record to convert into an issue report.
     */
    @RequiresApi(Build.VERSION_CODES.R)
    override fun processAppExitReport(applicationExit: ApplicationExitInfo) {
        val fatalIssueType = applicationExit.mapToFbsReportType()
        val timestamp: Long = applicationExit.timestamp
        val traceInputStream: InputStream? = applicationExit.traceInputStream
        val runningState = applicationExit.importance.toRunningState()

        runCatching {
            if (fatalIssueType == ReportType.AppNotResponding) {
                streamingReportsProcessor.processAndPersistANR(
                    AnrReport(
                        traceInputStream,
                        timestamp,
                        reporterIssueStore.generateFatalIssueFilePath(),
                        tempDirectoryPath,
                        runningState,
                        applicationExit.description,
                        internalLogger.getPreviousRunMemoryPressureLevel().nativeValue,
                        isFileSizeOptimizationEnabled,
                        applicationExit.pid,
                        resolveOrNull("resolve ANR source facts") { anrSource(applicationExit) },
                    ),
                )
            } else if (fatalIssueType == ReportType.NativeCrash) {
                val builder = FlatBufferBuilder(FBS_BUILDER_DEFAULT_SIZE)
                val sdk = createSDKInfo(builder)
                val appMetrics = createAppMetrics(builder, internalLogger.getPreviousRunMemoryPressureLevel(), runningState)
                val deviceMetrics = createDeviceMetrics(builder, timestamp)
                val report =
                    NativeCrashProcessor.process(
                        builder,
                        sdk,
                        appMetrics,
                        deviceMetrics,
                        applicationExit.description,
                        traceInputStream?.let(Tombstone::parseFrom) ?: findTombstone(applicationExit),
                        terminatingSignalNumber = applicationExit.status,
                        isFileSizeOptimizationEnabled,
                    )
                builder.finish(report)

                reporterIssueStore.persistFatalIssue(
                    timestamp,
                    builder.sizedByteArray(),
                    ReportType.NativeCrash,
                )
            }
        }.onFailure {
            internalLogger.logInternalError(it) {
                "Error while processing and persisting an AppExit report"
            }
        }
    }

    private fun findTombstone(exit: ApplicationExitInfo): Tombstone? =
        if (runtimeProvider.isRuntimeFeatureEnabled(RuntimeFeature.DROPBOX_TOMBSTONES)) {
            resolveOrNull("resolve tombstone fallback") { tombstoneFallback(exit) }
        } else {
            null
        }

    /**
     * Runs a lookup that only enriches the report, so that its failure does not lose the report.
     */
    private fun <T> resolveOrNull(
        detail: String,
        lookup: () -> T?,
    ): T? =
        try {
            lookup()
        } catch (e: RuntimeException) {
            internalLogger.handleInternalError(detail, e)
            null
        }

    /**
     * Processes JVM crashes into a packed format.
     *
     * NOTE: This will need to run by default on the caller thread
     */
    override fun processJvmCrash(
        callerThread: Thread,
        throwable: Throwable,
        allThreads: Map<Thread, Array<StackTraceElement>>?,
    ) {
        processAndPersistJvmIssue(
            callerThread = callerThread,
            throwable = throwable,
            allThreads = allThreads,
            reportType = ReportType.JVMCrash,
            isFatal = true,
        )
    }

    /**
     * Processes StrictMode violations into a packed format.
     *
     * NOTE: This will need to run by default on the caller thread
     */
    @RequiresApi(Build.VERSION_CODES.P)
    override fun processStrictModeViolation(violation: Violation) {
        processAndPersistJvmIssue(
            callerThread = Thread.currentThread(),
            throwable = violation,
            allThreads = Thread.getAllStackTraces(),
            reportType = ReportType.StrictModeViolation,
            isFatal = false,
        )
    }

    private fun processAndPersistJvmIssue(
        callerThread: Thread,
        throwable: Throwable,
        allThreads: Map<Thread, Array<StackTraceElement>>?,
        reportType: Byte,
        isFatal: Boolean,
    ) {
        runCatching {
            val timestamp = dateProvider.invoke().time
            val builder = FlatBufferBuilder(FBS_BUILDER_DEFAULT_SIZE)
            val sdk = createSDKInfo(builder)
            val appMetrics =
                createAppMetrics(
                    builder,
                    memoryMetricsProvider.getCurrentJvmMemoryPressureLevel(),
                    processId = Process.myPid(),
                )
            val deviceMetrics = createDeviceMetrics(builder, timestamp)
            // Facts were prepared at startup: the crashing thread only copies a string.
            // TODO: Supply trustworthy process-exit evidence for recovered JVM OOMs; see
            // report_candidate in shared-core/bd-artifact-upload/src/crash_profile_attribution.rs.
            // The exception time is not a death bound, and an unbounded run can match a reused PID.
            val crashProfileSource =
                CrashProfileSource.oomSource.takeIf {
                    reportType == ReportType.JVMCrash && throwable is OutOfMemoryError
                }
            val report =
                JvmProcessor.getJvmReport(
                    builder,
                    sdk,
                    appMetrics,
                    deviceMetrics,
                    throwable,
                    callerThread,
                    allThreads,
                    reportType,
                    isFileSizeOptimizationEnabled,
                    crashProfileSource,
                )
            builder.finish(report)

            if (isFatal) {
                reporterIssueStore.persistFatalIssue(
                    timestamp,
                    builder.sizedByteArray(),
                    reportType,
                )
            } else {
                reporterIssueStore.persistNonFatalIssue(
                    timestamp,
                    builder.sizedByteArray(),
                    reportType,
                )
            }
        }.onFailure {
            internalLogger.logInternalError(it, blocking = isFatal) {
                "Error while processing and persisting a JVM report"
            }
        }
    }

    private fun createSDKInfo(builder: FlatBufferBuilder): Int =
        SDKInfo.createSDKInfo(
            builder,
            builder.createString(ClientAttributes.SDK_LIBRARY_ID),
            builder.createString(BuildConstants.SDK_VERSION),
        )

    private fun createAppMetrics(
        builder: FlatBufferBuilder,
        memoryPressureLevel: io.bitdrift.capture.events.performance.MemoryPressureLevel,
        runningState: String? = null,
        processId: Int? = null,
    ): Int {
        val buildNumber =
            AppBuildNumber.createAppBuildNumber(builder, clientAttributes.appVersionCode, 0)
        val appId = builder.createString(clientAttributes.appId)
        val appVersion = builder.createString(clientAttributes.appVersion)
        val runningStateOffset = runningState?.let { builder.createString(it) }
        val regionFormatOffset = clientAttributes.localeCountryCode?.let { builder.createString(it) }
        io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppMetrics
            .startAppMetrics(builder)
        io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppMetrics
            .addAppId(builder, appId)
        io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppMetrics
            .addVersion(builder, appVersion)
        io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppMetrics
            .addBuildNumber(builder, buildNumber)
        if (regionFormatOffset != null) {
            io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppMetrics
                .addRegionFormat(builder, regionFormatOffset)
        }
        io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppMetrics
            .addMemoryPressureLevel(builder, memoryPressureLevel.nativeValue.toByte())
        if (runningStateOffset != null) {
            io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppMetrics
                .addRunningState(builder, runningStateOffset)
        }
        if (processId != null) {
            io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppMetrics
                .addProcessId(builder, processId.toUInt())
        }
        return io.bitdrift.capture.reports.binformat.v1.issue_reporting.AppMetrics
            .endAppMetrics(builder)
    }

    private fun createDeviceMetrics(
        builder: FlatBufferBuilder,
        timestampMillis: Long,
    ): Int {
        val duration = timestampMillis.toDuration(DurationUnit.MILLISECONDS)
        val cpuAbis =
            createCpuAbisVector(
                builder,
                clientAttributes.supportedAbis.map { builder.createString(it) }.toIntArray(),
            )
        val osBuildVersion = getOsBuildVersion(builder)

        DeviceMetrics.startDeviceMetrics(builder)
        DeviceMetrics.addOsBuild(builder, osBuildVersion)
        DeviceMetrics.addPlatform(builder, Platform.Android)
        DeviceMetrics.addArch(builder, architectureAsFbs(clientAttributes.architecture))
        DeviceMetrics.addCpuAbis(
            builder,
            cpuAbis,
        )
        DeviceMetrics.addTime(
            builder,
            duration.toComponents { seconds, nanoseconds ->
                Timestamp.createTimestamp(builder, seconds.toULong(), nanoseconds.toUInt())
            },
        )
        return DeviceMetrics.endDeviceMetrics(builder)
    }

    private fun getOsBuildVersion(flatBufferBuilder: FlatBufferBuilder): Int {
        val osVersionOffset = flatBufferBuilder.createString(clientAttributes.osVersion)
        OSBuild.startOSBuild(flatBufferBuilder)
        OSBuild.addVersion(flatBufferBuilder, osVersionOffset)
        return OSBuild.endOSBuild(flatBufferBuilder)
    }

    private fun architectureAsFbs(architecture: String): Byte =
        when (architecture.lowercase()) {
            "armeabi", "armeabi-v7a" -> Architecture.arm32
            "arm64-v8a" -> Architecture.arm64
            "x86" -> Architecture.x86
            "x86_64" -> Architecture.x86_64
            else -> Architecture.Unknown
        }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun ApplicationExitInfo.mapToFbsReportType(): Byte =
        when (reason) {
            ApplicationExitInfo.REASON_ANR -> ReportType.AppNotResponding
            ApplicationExitInfo.REASON_CRASH_NATIVE -> ReportType.NativeCrash
            else -> ReportType.Unknown
        }

    private fun Int.toRunningState(): String? =
        when (this) {
            RunningAppProcessInfo.IMPORTANCE_FOREGROUND -> "foreground"
            RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE -> "foreground_service"
            RunningAppProcessInfo.IMPORTANCE_PERCEPTIBLE -> "perceptible"
            RunningAppProcessInfo.IMPORTANCE_VISIBLE -> "visible"
            RunningAppProcessInfo.IMPORTANCE_SERVICE -> "service"
            RunningAppProcessInfo.IMPORTANCE_CACHED -> "cached"
            else -> null
        }
}
