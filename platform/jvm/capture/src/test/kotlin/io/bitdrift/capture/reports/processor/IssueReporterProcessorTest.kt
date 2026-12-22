// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt
package io.bitdrift.capture.reports.processor

import android.app.ActivityManager.RunningAppProcessInfo
import android.app.ApplicationExitInfo
import android.os.Process
import androidx.lifecycle.LifecycleOwner
import androidx.test.core.app.ApplicationProvider
import com.nhaarman.mockitokotlin2.any
import com.nhaarman.mockitokotlin2.argumentCaptor
import com.nhaarman.mockitokotlin2.doReturn
import com.nhaarman.mockitokotlin2.doThrow
import com.nhaarman.mockitokotlin2.eq
import com.nhaarman.mockitokotlin2.mock
import com.nhaarman.mockitokotlin2.never
import com.nhaarman.mockitokotlin2.verify
import com.nhaarman.mockitokotlin2.whenever
import io.bitdrift.capture.ContextHolder
import io.bitdrift.capture.ContextHolder.Companion.APP_CONTEXT
import io.bitdrift.capture.IInternalLogger
import io.bitdrift.capture.IRuntimeProvider
import io.bitdrift.capture.TombstoneProtos.Tombstone
import io.bitdrift.capture.attributes.ClientAttributes
import io.bitdrift.capture.common.RuntimeFeature
import io.bitdrift.capture.events.performance.IMemoryMetricsProvider
import io.bitdrift.capture.events.performance.MemoryPressureLevel
import io.bitdrift.capture.fakes.FakeDateProvider
import io.bitdrift.capture.fakes.FakeDateProvider.DEFAULT_TEST_TIMESTAMP
import io.bitdrift.capture.fakes.FakeJvmException
import io.bitdrift.capture.fakes.FakeLatestAppExitInfoProvider.Companion.createTraceInputStream
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.Architecture
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.Platform
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.Report
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.ReportType
import io.bitdrift.capture.reports.persistence.IIssueReporterStore
import io.bitdrift.capture.reports.profiling.CrashProfileSource
import org.assertj.core.api.Assertions.assertThat
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [31])
class IssueReporterProcessorTest {
    private lateinit var attributes: ClientAttributes
    private val issueReporterStorage: IIssueReporterStore = mock()
    private val streamingReportProcessor: IStreamingReportProcessor = mock()
    private val internalLogger: IInternalLogger =
        mock {
            on { getPreviousRunMemoryPressureLevel() } doReturn MemoryPressureLevel.Warning
        }
    private val memoryMetricsProvider: IMemoryMetricsProvider =
        mock {
            on { getCurrentJvmMemoryPressureLevel() } doReturn MemoryPressureLevel.Critical
        }
    private val lifecycleOwner: LifecycleOwner = mock()
    private val issueReportCaptor = argumentCaptor<ByteArray>()
    private val reportTypeCaptor = argumentCaptor<Byte>()
    private val anrReportCaptor = argumentCaptor<AnrReport>()
    private val javascriptErrorReportCaptor = argumentCaptor<JavaScriptErrorReport>()
    private val throwableCaptor = argumentCaptor<Throwable>()
    private val logMessageCaptor = argumentCaptor<() -> String>()

    private lateinit var processor: IssueReporterProcessor
    private val anrSource: (ApplicationExitInfo) -> ByteArray? = mock()
    private val tombstoneFallback: (ApplicationExitInfo) -> Tombstone? = mock()
    private val runtimeProvider: IRuntimeProvider =
        mock {
            on { isRuntimeFeatureEnabled(any()) } doReturn true
        }

    @Before
    fun setUp() {
        val initializer = ContextHolder()
        initializer.create(ApplicationProvider.getApplicationContext())
        attributes = ClientAttributes(APP_CONTEXT, lifecycleOwner)
        processor =
            IssueReporterProcessor(
                issueReporterStorage,
                attributes,
                streamingReportProcessor,
                FakeDateProvider,
                internalLogger,
                memoryMetricsProvider,
                FAKE_TEMP_DIRECTORY_PATH,
                runtimeProvider = runtimeProvider,
                anrSource = anrSource,
                tombstoneFallback = tombstoneFallback,
            )
    }

    @Test
    fun processJvmCrash_withFakeException_shouldCreateNonEmptyErrorModel() {
        val callerThread = Thread("crashing_thread")
        val fakeException = FakeJvmException()

        processor.processJvmCrash(
            callerThread,
            fakeException,
            null,
        )

        verify(issueReporterStorage).persistFatalIssue(
            eq(DEFAULT_TEST_TIMESTAMP),
            issueReportCaptor.capture(),
            reportTypeCaptor.capture(),
        )
        val buffer = ByteBuffer.wrap(issueReportCaptor.firstValue)
        val report = Report.getRootAsReport(buffer)
        val error = report.errors(0)!!
        assertThat(error.reason).isEqualTo("Fake JVM exception")
        assertThat(error.name).isEqualTo("io.bitdrift.capture.fakes.FakeJvmException")
        assertThat(error.stackTrace(0)!!.type).isEqualTo(1)
        assertThat(error.stackTrace(0)!!.state(0)).isNull()
        assertThat(
            error.stackTrace(0)!!.className,
        ).isEqualTo("io.bitdrift.capture.reports.processor.IssueReporterProcessorTest")
        assertThat(
            error.stackTrace(0)!!.symbolName,
        ).isEqualTo(
            "processJvmCrash_withFakeException_shouldCreateNonEmptyErrorModel",
        )
        assertThat(error.stackTrace(0)!!.sourceFile!!.path).isEqualTo("IssueReporterProcessorTest.kt")
        assertThat(error.stackTrace(0)!!.sourceFile!!.line).isEqualTo(fakeException.stackTrace[0].lineNumber.toLong())
        assertThat(error.stackTrace(0)!!.sourceFile!!.column).isEqualTo(0)
        assertThat(report.appMetrics?.memoryPressureLevel).isEqualTo(
            io.bitdrift.capture.reports.binformat.v1.issue_reporting.MemoryPressureLevel.Critical,
        )
    }

    @Test
    fun processJvmCrash_withChainedException_shouldBuildErrors() {
        val exception =
            RuntimeException(
                "OnErrorNotImplementedException",
                IllegalArgumentException("Artificial exception"),
            )
        val report =
            persistJvmCrashAndGetReport(
                callerThread = Thread("crashing-thread"),
                throwable = exception,
                allThreads = null,
            )
        val mainError = report.errors(0)!!
        val rootCause = report.errors(1)!!
        assertThat(mainError.name).isEqualTo("java.lang.RuntimeException")
        assertThat(mainError.reason).isEqualTo("OnErrorNotImplementedException")
        assertThat(rootCause.name).isEqualTo("java.lang.IllegalArgumentException")
        assertThat(rootCause.reason).isEqualTo("Artificial exception")
    }

    @Test
    fun processJvmCrash_withIdenticalThreadStacks_shouldBuildAllThreads() {
        val callerThread = Thread("crashing-thread")
        val sharedStackTrace =
            arrayOf(
                StackTraceElement("io.test.SharedClass", "sharedMethod", "SharedClass.kt", 42),
                StackTraceElement("java.lang.Thread", "run", "Thread.java", 840),
            )
        val allThreads =
            buildMap {
                repeat(200) { index ->
                    put(Thread("worker-$index"), sharedStackTrace)
                }
                put(callerThread, sharedStackTrace)
            }

        val report =
            persistJvmCrashAndGetReport(
                callerThread = callerThread,
                throwable = RuntimeException("crash"),
                allThreads = allThreads,
            )

        val threadDetails = requireNotNull(report.threadDetails)
        assertThat(threadDetails.threadsLength).isEqualTo(allThreads.size)

        val firstThread = requireNotNull(threadDetails.threads(0))
        assertThat(firstThread.stackTraceLength).isEqualTo(sharedStackTrace.size)
        assertThat(requireNotNull(firstThread.stackTrace(0)).className).isEqualTo("io.test.SharedClass")
        assertThat(requireNotNull(firstThread.stackTrace(0)).symbolName).isEqualTo("sharedMethod")
        assertThat(requireNotNull(firstThread.stackTrace(1)).className).isEqualTo("java.lang.Thread")
        assertThat(requireNotNull(firstThread.stackTrace(1)).symbolName).isEqualTo("run")

        val error = requireNotNull(report.errors(0))
        assertThat(
            requireNotNull(error.stackTrace(0)).className,
        ).isEqualTo("io.bitdrift.capture.reports.processor.IssueReporterProcessorTest")
        assertThat(
            requireNotNull(error.stackTrace(0)).symbolName,
        ).isEqualTo("processJvmCrash_withIdenticalThreadStacks_shouldBuildAllThreads")
    }

    @Test
    fun processJvmCrash_withDistinctThreadStacks_shouldBuildAllThreads() {
        val callerThread = Thread("crashing-thread")
        val allThreads =
            buildMap {
                repeat(200) { index ->
                    put(
                        Thread("worker-$index"),
                        arrayOf(
                            StackTraceElement("io.test.Worker$index", "run$index", "Worker$index.kt", index),
                            StackTraceElement("java.lang.Thread", "run", "Thread.java", 840),
                        ),
                    )
                }
                put(
                    callerThread,
                    arrayOf(
                        StackTraceElement("io.test.CrashingClass", "crash", "CrashingClass.kt", 99),
                        StackTraceElement("java.lang.Thread", "run", "Thread.java", 840),
                    ),
                )
            }

        val report =
            persistJvmCrashAndGetReport(
                callerThread = callerThread,
                throwable = RuntimeException("crash"),
                allThreads = allThreads,
            )

        val threadDetails = requireNotNull(report.threadDetails)
        assertThat(threadDetails.threadsLength).isEqualTo(allThreads.size)

        val firstThread = requireNotNull(threadDetails.threads(0))
        val secondThread = requireNotNull(threadDetails.threads(1))
        assertThat(firstThread.stackTraceLength).isEqualTo(2)
        assertThat(secondThread.stackTraceLength).isEqualTo(2)
        assertThat(requireNotNull(firstThread.stackTrace(0)).className).isEqualTo("io.test.Worker0")
        assertThat(requireNotNull(firstThread.stackTrace(0)).symbolName).isEqualTo("run0")
        assertThat(requireNotNull(secondThread.stackTrace(0)).className).isEqualTo("io.test.Worker1")
        assertThat(requireNotNull(secondThread.stackTrace(0)).symbolName).isEqualTo("run1")
        assertThat(requireNotNull(firstThread.stackTrace(1)).className).isEqualTo("java.lang.Thread")
        assertThat(requireNotNull(secondThread.stackTrace(1)).className).isEqualTo("java.lang.Thread")

        val error = requireNotNull(report.errors(0))
        assertThat(
            requireNotNull(error.stackTrace(0)).className,
        ).isEqualTo("io.bitdrift.capture.reports.processor.IssueReporterProcessorTest")
        assertThat(
            requireNotNull(error.stackTrace(0)).symbolName,
        ).isEqualTo("processJvmCrash_withDistinctThreadStacks_shouldBuildAllThreads")
    }

    @Test
    fun processJvmCrash_whenPersistFails_shouldLogInternalError() {
        doThrow(RuntimeException("persist failed"))
            .`when`(issueReporterStorage)
            .persistFatalIssue(any(), any(), any())

        processor.processJvmCrash(
            Thread("crashing-thread"),
            RuntimeException("crash"),
            null,
        )

        verify(internalLogger).logInternalError(
            throwable = throwableCaptor.capture(),
            blocking = eq(true),
            message = logMessageCaptor.capture(),
        )
        assertThat(throwableCaptor.firstValue).isInstanceOf(RuntimeException::class.java)
        assertThat(throwableCaptor.firstValue.message).isEqualTo("persist failed")
        assertThat(logMessageCaptor.firstValue())
            .isEqualTo("Error while processing and persisting a JVM report")
    }

    @Test
    fun processAppExitReport_whenAnr_withForegroundImportance() {
        doReturn("/some/path/foo.cap").`when`(issueReporterStorage).generateFatalIssueFilePath()
        val trace = buildTraceInputStringFromFile("app_exit_anr_deadlock_anr.txt")
        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    traceInputStream = trace,
                    reason = ApplicationExitInfo.REASON_ANR,
                    importance = RunningAppProcessInfo.IMPORTANCE_FOREGROUND,
                ),
        )

        assertAnrReport(trace, "foreground")
    }

    @Test
    fun processAppExitReport_whenAnr_shouldPassSavedSourceAndIgnoreHostSummary() {
        doReturn("/some/path/foo.cap").`when`(issueReporterStorage).generateFatalIssueFilePath()
        val exit = createApplicationExitInfo(reason = ApplicationExitInfo.REASON_ANR, processStateSummary = byteArrayOf(9))
        whenever(anrSource(exit)).thenReturn(FAKE_SOURCE)
        processor.processAppExitReport(exit)

        assertAnrReport(null, "foreground", FAKE_SOURCE)
        verify(exit, never()).processStateSummary
    }

    @Test
    fun processAppExitReport_whenOnlyLegacySummaryExists_shouldPersistOrdinaryAnr() {
        doReturn("/some/path/foo.cap").`when`(issueReporterStorage).generateFatalIssueFilePath()
        val exit = createApplicationExitInfo(reason = ApplicationExitInfo.REASON_ANR, processStateSummary = FAKE_SOURCE)
        processor.processAppExitReport(exit)

        assertAnrReport(null, "foreground")
        verify(exit, never()).processStateSummary
    }

    @Test
    fun processAppExitReport_whenSourceLookupThrows_shouldPersistOrdinaryAnr() {
        doReturn("/some/path/foo.cap").`when`(issueReporterStorage).generateFatalIssueFilePath()
        val exit = createApplicationExitInfo(reason = ApplicationExitInfo.REASON_ANR)
        val failure = IllegalStateException("Boot count provider failed")
        whenever(anrSource(exit)).thenThrow(failure)

        processor.processAppExitReport(exit)

        assertAnrReport(null, "foreground")
        verify(internalLogger).handleInternalError("resolve ANR source facts", failure)
    }

    @Test
    fun processJvmCrash_whenOomProfilesEnabled_shouldStoreProcessAndSource() {
        CrashProfileSource.oomSource = FAKE_SOURCE
        try {
            val report = persistJvmCrashAndGetReport(Thread("crashing_thread"), OutOfMemoryError("heap"), null)
            assertThat(report.appMetrics!!.processId).isEqualTo(Process.myPid().toUInt())
            val source = ByteArray(report.crashProfileSourceLength) { report.crashProfileSource(it).toByte() }
            assertThat(source).isEqualTo(FAKE_SOURCE)
        } finally {
            CrashProfileSource.oomSource = null
        }
    }

    @Test
    fun processJvmCrash_whenNotOom_shouldStoreProcessWithoutSource() {
        CrashProfileSource.oomSource = FAKE_SOURCE
        try {
            val report = persistJvmCrashAndGetReport(Thread("crashing_thread"), FakeJvmException(), null)
            assertThat(report.appMetrics!!.processId).isEqualTo(Process.myPid().toUInt())
            assertThat(report.crashProfileSourceLength).isEqualTo(0)
        } finally {
            CrashProfileSource.oomSource = null
        }
    }

    @Test
    fun processAppExitReport_whenAnr_withCachedImportance() {
        doReturn("/some/path/foo.cap").`when`(issueReporterStorage).generateFatalIssueFilePath()
        val trace = buildTraceInputStringFromFile("app_exit_anr_deadlock_anr.txt")
        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    traceInputStream = trace,
                    reason = ApplicationExitInfo.REASON_ANR,
                    importance = RunningAppProcessInfo.IMPORTANCE_CACHED,
                ),
        )

        assertAnrReport(trace, "cached")
    }

    @Test
    fun processAppExitReport_whenAnrAndInvalidTrace_withCachedImportance() {
        doReturn("/some/path/foo.cap").`when`(issueReporterStorage).generateFatalIssueFilePath()

        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    traceInputStream = null,
                    reason = ApplicationExitInfo.REASON_ANR,
                    importance = RunningAppProcessInfo.IMPORTANCE_CACHED,
                ),
        )

        assertAnrReport(null, "cached")
    }

    @Test
    fun processAppExitReport_whenAnr_withForegroundServiceImportance() {
        doReturn("/some/path/foo.cap").`when`(issueReporterStorage).generateFatalIssueFilePath()
        val trace = buildTraceInputStringFromFile("app_exit_anr_deadlock_anr.txt")
        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    traceInputStream = trace,
                    reason = ApplicationExitInfo.REASON_ANR,
                    importance = RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE,
                ),
        )

        assertAnrReport(trace, "foreground_service")
    }

    @Test
    fun processAppExitReport_whenAnrPersistThrowsRuntimeWithIOExceptionCause_shouldLogInternalErrorWithExpectedException() {
        val exception =
            RuntimeException(
                "jni persist ANR: wrapped",
                IOException("jni persist ANR: Permission denied (os error 13)"),
            )
        setReportDirectoryAndThrowException(exception)

        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    traceInputStream = buildTraceInputStringFromFile("app_exit_anr_deadlock_anr.txt"),
                    reason = ApplicationExitInfo.REASON_ANR,
                    description = "Input dispatching timeout",
                ),
        )

        verify(internalLogger).logInternalError(
            throwable = throwableCaptor.capture(),
            blocking = eq(false),
            message = logMessageCaptor.capture(),
        )
        assertThat(throwableCaptor.firstValue).isInstanceOf(RuntimeException::class.java)
        assertThat(throwableCaptor.firstValue.cause).isInstanceOf(IOException::class.java)
        assertThat(throwableCaptor.firstValue.cause?.message).contains("jni persist ANR")
        assertThat(logMessageCaptor.firstValue())
            .isEqualTo("Error while processing and persisting an AppExit report")
    }

    @Test
    fun processAppExitReport_whenAnrPersistThrowsIllegalArgumentException_shouldLogInternalErrorWithExpectedException() {
        val exception = IllegalArgumentException("jni persist ANR: failed to parse destination: bad value")
        setReportDirectoryAndThrowException(exception)

        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    traceInputStream = buildTraceInputStringFromFile("app_exit_anr_deadlock_anr.txt"),
                    reason = ApplicationExitInfo.REASON_ANR,
                    description = "Input dispatching timeout",
                ),
        )

        verify(internalLogger).logInternalError(
            throwable = throwableCaptor.capture(),
            blocking = eq(false),
            message = logMessageCaptor.capture(),
        )
        assertThat(throwableCaptor.firstValue).isInstanceOf(IllegalArgumentException::class.java)
        assertThat(throwableCaptor.firstValue.message).contains("jni persist ANR")
        assertThat(logMessageCaptor.firstValue())
            .isEqualTo("Error while processing and persisting an AppExit report")
    }

    @Test
    fun processAppExitReport_whenNativeCrash_shouldCreateNativeReport() {
        val description = "Native crash"
        val traceInputStream = buildTraceInputStringFromFile("app_exit_native_crash.bin")

        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    description = description,
                    traceInputStream = traceInputStream,
                    status = 0,
                    reason = ApplicationExitInfo.REASON_CRASH_NATIVE,
                ),
        )

        verify(issueReporterStorage).persistFatalIssue(
            eq(FAKE_TIME_STAMP),
            issueReportCaptor.capture(),
            reportTypeCaptor.capture(),
        )
        val buffer = ByteBuffer.wrap(issueReportCaptor.firstValue)
        val report = Report.getRootAsReport(buffer)
        assertThat(report.errorsLength).isEqualTo(1)

        val capturedError = report.errors(0)!!
        assertThat(capturedError.reason).isEqualTo("Segmentation violation (invalid memory reference)")
        assertThat(capturedError.name).isEqualTo("SIGSEGV")
        val errorStackTrace = capturedError.stackTrace(0)
        assertThat(errorStackTrace).isNotNull
        assertThat(errorStackTrace?.type).isEqualTo(3) // AndroidNative
        assertThat(errorStackTrace?.className).isNull()
        assertThat(errorStackTrace?.sourceFile).isNull()

        val activeThread = report.threadDetails?.threads(36)
        assertThat(activeThread).isNotNull
        assertThat(activeThread?.active).isEqualTo(true)
        assertThat(activeThread?.name).isEqualTo("Thread-3")
        assertThat(activeThread?.stackTrace(0)?.frameAddress).isEqualTo(512588718688UL)

        val binaryImage = report.binaryImages(0)
        assertThat(binaryImage).isNotNull
        assertThat(binaryImage?.path).isEqualTo("/apex/com.android.runtime/lib64/bionic/libc.so")
        assertThat(binaryImage?.id).isEqualTo("a87908b48b368e6282bcc9f34bcfc28c")

        val deviceMetrics = report.deviceMetrics
        assertThat(deviceMetrics).isNotNull
        assertThat(deviceMetrics?.platform).isEqualTo(Platform.Android)
        assertThat(deviceMetrics?.arch).isEqualTo(Architecture.arm32)
        assertThat(deviceMetrics?.cpuAbis(0)).isEqualTo("armeabi-v7a")

        assertThat(report.appMetrics?.runningState).isEqualTo("foreground")
        assertThat(report.appMetrics?.regionFormat).isEqualTo("US")
        assertThat(report.appMetrics?.memoryPressureLevel).isEqualTo(
            io.bitdrift.capture.reports.binformat.v1.issue_reporting.MemoryPressureLevel.Warning,
        )
    }

    @Test
    fun processAppExitReport_whenNativeCrash_withCachedImportance_shouldSetRunningState() {
        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    description = "Native crash",
                    traceInputStream = buildTraceInputStringFromFile("app_exit_native_crash.bin"),
                    status = 0,
                    reason = ApplicationExitInfo.REASON_CRASH_NATIVE,
                    importance = RunningAppProcessInfo.IMPORTANCE_CACHED,
                ),
        )

        verify(issueReporterStorage).persistFatalIssue(
            eq(FAKE_TIME_STAMP),
            issueReportCaptor.capture(),
            reportTypeCaptor.capture(),
        )
        val buffer = ByteBuffer.wrap(issueReportCaptor.firstValue)
        val report = Report.getRootAsReport(buffer)
        assertThat(report.appMetrics?.runningState).isEqualTo("cached")
    }

    @Test
    fun processAppExitReport_whenNativeCrash_withPerceptibleImportance_shouldSetRunningState() {
        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    description = "Native crash",
                    traceInputStream = buildTraceInputStringFromFile("app_exit_native_crash.bin"),
                    status = 0,
                    reason = ApplicationExitInfo.REASON_CRASH_NATIVE,
                    importance = RunningAppProcessInfo.IMPORTANCE_PERCEPTIBLE,
                ),
        )

        verify(issueReporterStorage).persistFatalIssue(
            eq(FAKE_TIME_STAMP),
            issueReportCaptor.capture(),
            reportTypeCaptor.capture(),
        )
        val buffer = ByteBuffer.wrap(issueReportCaptor.firstValue)
        val report = Report.getRootAsReport(buffer)
        assertThat(report.appMetrics?.runningState).isEqualTo("perceptible")
    }

    @Test
    fun processAppExitReport_whenNativeCrashWithNullTrace_shouldCreateSkeletonNativeReport() {
        val description = "Segmentation fault"

        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    description = description,
                    traceInputStream = null,
                    status = 11,
                    reason = ApplicationExitInfo.REASON_CRASH_NATIVE,
                ),
        )

        verify(issueReporterStorage).persistFatalIssue(
            eq(FAKE_TIME_STAMP),
            issueReportCaptor.capture(),
            reportTypeCaptor.capture(),
        )
        val buffer = ByteBuffer.wrap(issueReportCaptor.firstValue)
        val report = Report.getRootAsReport(buffer)
        assertThat(report.errorsLength).isEqualTo(1)
        assertThat(reportTypeCaptor.firstValue).isEqualTo(ReportType.NativeCrash)

        val capturedError = report.errors(0)!!
        assertThat(capturedError.name).isEqualTo("SIGSEGV")
        assertThat(capturedError.reason).isEqualTo("Segmentation violation (invalid memory reference)")
        assertThat(capturedError.stackTraceLength).isEqualTo(0)
        assertThat(report.threadDetails?.threadsLength).isEqualTo(0)
        assertThat(report.binaryImagesLength).isEqualTo(0)
    }

    @Test
    fun processAppExitReport_whenNativeCrashWithNullTrace_shouldUseTombstoneFallback() {
        val exit = createApplicationExitInfo(status = 11, reason = ApplicationExitInfo.REASON_CRASH_NATIVE)
        val tombstone = buildTraceInputStringFromFile("app_exit_native_crash.bin").use(Tombstone::parseFrom)
        whenever(tombstoneFallback(exit)).thenReturn(tombstone)

        processor.processAppExitReport(exit)

        val report = capturePersistedNativeReport()
        assertThat(report.errors(0)?.stackTraceLength).isGreaterThan(0)
        assertThat(report.threadDetails?.threadsLength).isEqualTo(tombstone.threadsCount)
    }

    @Test
    fun processAppExitReport_whenNativeCrashWithTrace_shouldNotQueryTombstoneFallback() {
        processor.processAppExitReport(
            createApplicationExitInfo(
                traceInputStream = buildTraceInputStringFromFile("app_exit_native_crash.bin"),
                reason = ApplicationExitInfo.REASON_CRASH_NATIVE,
            ),
        )

        verify(tombstoneFallback, never()).invoke(any())
    }

    @Test
    fun processAppExitReport_whenDropBoxTombstonesDisabled_shouldNotQueryTombstoneFallback() {
        whenever(runtimeProvider.isRuntimeFeatureEnabled(RuntimeFeature.DROPBOX_TOMBSTONES)).thenReturn(false)

        processor.processAppExitReport(
            createApplicationExitInfo(status = 11, reason = ApplicationExitInfo.REASON_CRASH_NATIVE),
        )

        verify(tombstoneFallback, never()).invoke(any())
        assertThat(capturePersistedNativeReport().errors(0)?.name).isEqualTo("SIGSEGV")
    }

    @Test
    fun processAppExitReport_whenTombstoneFallbackThrows_shouldCreateSkeletonNativeReport() {
        val exit = createApplicationExitInfo(status = 11, reason = ApplicationExitInfo.REASON_CRASH_NATIVE)
        whenever(tombstoneFallback(exit)).thenThrow(IllegalStateException("system server died"))

        processor.processAppExitReport(exit)

        val report = capturePersistedNativeReport()
        assertThat(report.errors(0)?.name).isEqualTo("SIGSEGV")
        assertThat(report.errors(0)?.stackTraceLength).isEqualTo(0)
    }

    @Test
    fun processAppExitReport_whenNativeCrashWithNullTraceAndUnknownSignal_shouldFallBackToDescription() {
        val description = "Segmentation fault"

        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    description = description,
                    traceInputStream = null,
                    status = 0,
                    reason = ApplicationExitInfo.REASON_CRASH_NATIVE,
                ),
        )

        verify(issueReporterStorage).persistFatalIssue(
            eq(FAKE_TIME_STAMP),
            issueReportCaptor.capture(),
            reportTypeCaptor.capture(),
        )
        val buffer = ByteBuffer.wrap(issueReportCaptor.firstValue)
        val report = Report.getRootAsReport(buffer)
        val capturedError = report.errors(0)!!
        assertThat(capturedError.name).isEqualTo(description)
        assertThat(capturedError.reason).isEqualTo("Native crash")
    }

    @Test
    fun processAppExitReport_withInvalidReason_shouldNotInteractWithStorage() {
        val description = null
        val traceInputStream = createTraceInputStream("sample native crash trace")

        processor.processAppExitReport(
            applicationExit =
                createApplicationExitInfo(
                    timestamp = FAKE_TIME_STAMP,
                    description = description,
                    traceInputStream = traceInputStream,
                    status = 0,
                    reason = ApplicationExitInfo.REASON_CRASH,
                ),
        )

        verify(issueReporterStorage, never())
            .persistFatalIssue(any(), any(), any())
    }

    @Test
    fun processJavaScriptReport_withFatalIssue_shouldCallStreamingProcessorWithCorrectArguments() {
        doReturn(FAKE_FATAL_PATH).`when`(issueReporterStorage).generateFatalIssueFilePath()

        persistJavaScriptError(isFatalIssue = true)

        assertJavaScriptArguments(expectedFatalIssue = true)
    }

    @Test
    fun processJavaScriptReport_withNonFatalIssue_shouldCallStreamingProcessorWithCorrectArguments() {
        doReturn(FAKE_NON_FATAL_PATH).`when`(issueReporterStorage).generateNonFatalIssueFilePath()

        persistJavaScriptError(isFatalIssue = false)

        assertJavaScriptArguments(expectedFatalIssue = false)
    }

    @Test
    fun processJavaScriptReport_whenStreamingProcessorFails_shouldLogInternalError() {
        doReturn(FAKE_FATAL_PATH).`when`(issueReporterStorage).generateFatalIssueFilePath()
        doThrow(RuntimeException("js persist failed"))
            .`when`(streamingReportProcessor)
            .processAndPersistJavaScriptError(any())

        persistJavaScriptError(isFatalIssue = true)

        verify(internalLogger).logInternalError(
            throwable = throwableCaptor.capture(),
            blocking = eq(false),
            message = logMessageCaptor.capture(),
        )
        assertThat(throwableCaptor.firstValue).isInstanceOf(RuntimeException::class.java)
        assertThat(throwableCaptor.firstValue.message).isEqualTo("js persist failed")
        assertThat(logMessageCaptor.firstValue())
            .isEqualTo("Error while persisting and processing a JavaScriptError")
    }

    private fun assertJavaScriptArguments(expectedFatalIssue: Boolean) {
        val expectedPath = if (expectedFatalIssue) FAKE_FATAL_PATH else FAKE_NON_FATAL_PATH
        verify(streamingReportProcessor).processAndPersistJavaScriptError(
            javascriptErrorReportCaptor.capture(),
        )
        assertThat(javascriptErrorReportCaptor.firstValue).isEqualTo(
            JavaScriptErrorReport(
                FAKE_ERROR_NAME,
                FAKE_ERROR_MESSAGE,
                FAKE_STACK_TRACE,
                expectedFatalIssue,
                FAKE_ENGINE_JSC,
                FAKE_DEBUG_ID,
                DEFAULT_TEST_TIMESTAMP,
                expectedPath,
                RN_BITDRIFT_VERSION,
            ),
        )
    }

    private fun persistJavaScriptError(isFatalIssue: Boolean) {
        processor.processJavaScriptReport(
            errorName = FAKE_ERROR_NAME,
            message = FAKE_ERROR_MESSAGE,
            stack = FAKE_STACK_TRACE,
            isFatalIssue = isFatalIssue,
            engine = FAKE_ENGINE_JSC,
            debugId = FAKE_DEBUG_ID,
            sdkVersion = RN_BITDRIFT_VERSION,
        )
    }

    private fun capturePersistedNativeReport(): Report {
        verify(issueReporterStorage).persistFatalIssue(
            eq(FAKE_TIME_STAMP),
            issueReportCaptor.capture(),
            eq(ReportType.NativeCrash),
        )
        return Report.getRootAsReport(ByteBuffer.wrap(issueReportCaptor.firstValue))
    }

    private fun buildTraceInputStringFromFile(rawFilePath: String): InputStream =
        io.bitdrift.capture.TestResourceHelper
            .getResourceAsStream(rawFilePath)

    private fun persistJvmCrashAndGetReport(
        callerThread: Thread,
        throwable: Throwable,
        allThreads: Map<Thread, Array<StackTraceElement>>?,
    ): Report {
        processor.processJvmCrash(
            callerThread,
            throwable,
            allThreads,
        )

        verify(issueReporterStorage).persistFatalIssue(
            eq(DEFAULT_TEST_TIMESTAMP),
            issueReportCaptor.capture(),
            reportTypeCaptor.capture(),
        )

        val buffer = ByteBuffer.wrap(issueReportCaptor.lastValue)
        return Report.getRootAsReport(buffer)
    }

    private fun setReportDirectoryAndThrowException(exception: Exception) {
        doReturn("/some/path/foo.cap").`when`(issueReporterStorage).generateFatalIssueFilePath()
        doThrow(exception)
            .`when`(streamingReportProcessor)
            .processAndPersistANR(any())
    }

    private fun assertAnrReport(
        stream: InputStream?,
        runningState: String,
        crashProfileSource: ByteArray? = null,
    ) {
        verify(streamingReportProcessor).processAndPersistANR(anrReportCaptor.capture())
        assertThat(anrReportCaptor.firstValue).isEqualTo(
            AnrReport(
                stream,
                FAKE_TIME_STAMP,
                "/some/path/foo.cap",
                FAKE_TEMP_DIRECTORY_PATH,
                runningState,
                null,
                MemoryPressureLevel.Warning.nativeValue,
                true,
                FAKE_PID,
                crashProfileSource,
            ),
        )
    }

    private fun createApplicationExitInfo(
        timestamp: Long = FAKE_TIME_STAMP,
        description: String? = null,
        traceInputStream: InputStream? = null,
        status: Int = 0,
        reason: Int = ApplicationExitInfo.REASON_UNKNOWN,
        importance: Int = RunningAppProcessInfo.IMPORTANCE_FOREGROUND,
        processStateSummary: ByteArray? = null,
    ): ApplicationExitInfo {
        val applicationExitInfo = mock<ApplicationExitInfo>()
        whenever(applicationExitInfo.pid).thenReturn(FAKE_PID)
        whenever(applicationExitInfo.processStateSummary).thenReturn(processStateSummary)
        whenever(applicationExitInfo.timestamp).thenReturn(timestamp)
        whenever(applicationExitInfo.description).thenReturn(description)
        whenever(applicationExitInfo.traceInputStream).thenReturn(traceInputStream)
        whenever(applicationExitInfo.status).thenReturn(status)
        whenever(applicationExitInfo.reason).thenReturn(reason)
        whenever(applicationExitInfo.importance).thenReturn(importance)
        return applicationExitInfo
    }

    private companion object {
        const val FAKE_PID = 4321
        val FAKE_SOURCE = byteArrayOf(1, 2, 3)
        const val FAKE_TIME_STAMP = 1241515210914L
        const val FAKE_FATAL_PATH = "/reports/new/fatal-report.cap"
        const val FAKE_NON_FATAL_PATH = "/reports/watcher/current_session/non-fatal-report.cap"
        const val FAKE_TEMP_DIRECTORY_PATH = "/cache"
        const val FAKE_ERROR_NAME = "TestError"
        const val FAKE_ERROR_MESSAGE = "Test error message"
        const val FAKE_STACK_TRACE = "at testFunction (test.js:1:1)"
        const val FAKE_ENGINE_JSC = "jsc"
        const val FAKE_DEBUG_ID = "test-debugger-id-12345"
        const val RN_BITDRIFT_VERSION = "8.1"
    }
}
