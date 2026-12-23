// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports.processor

import com.google.flatbuffers.FlatBufferBuilder
import io.bitdrift.capture.TombstoneProtos
import io.bitdrift.capture.TombstoneProtos.Tombstone
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.BinaryImage
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.Error
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.ErrorRelation
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.FrameType
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.Report
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.ReportType
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.Thread
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.ThreadDetails

/**
 * Converts the tombstone of a native crash (REASON_CRASH_NATIVE) to a FlatBuffer Report.
 */
internal object NativeCrashProcessor {
    // For REASON_CRASH_NATIVE, Android stores the terminating signal number in
    // ApplicationExitInfo.status after decoding the raw process exit status via WTERMSIG.
    private const val SIGNAL_ABORT = 6
    private const val SIGNAL_BUS_ERROR = 7
    private const val SIGNAL_FLOATING_POINT_EXCEPTION = 8
    private const val SIGNAL_ILLEGAL_INSTRUCTION = 4
    private const val SIGNAL_SEGMENTATION_VIOLATION = 11
    private const val SIGNAL_TRACE_TRAP = 5

    private const val UNMAPPED_FILE_NAME = "<unknown>"

    private val signalsByNumber =
        mapOf(
            SIGNAL_ABORT to SignalInfo("SIGABRT", "Abort program"),
            SIGNAL_BUS_ERROR to SignalInfo("SIGBUS", "Bus error (bad memory access)"),
            SIGNAL_FLOATING_POINT_EXCEPTION to SignalInfo("SIGFPE", "Floating-point exception"),
            SIGNAL_ILLEGAL_INSTRUCTION to SignalInfo("SIGILL", "Illegal instruction"),
            SIGNAL_SEGMENTATION_VIOLATION to SignalInfo("SIGSEGV", "Segmentation violation (invalid memory reference)"),
            SIGNAL_TRACE_TRAP to SignalInfo("SIGTRAP", "Trace/breakpoint trap"),
        )

    fun process(
        builder: FlatBufferBuilder,
        sdk: Int,
        appMetrics: Int,
        deviceMetrics: Int,
        description: String?,
        tombstone: Tombstone?,
        terminatingSignalNumber: Int,
        isFileSizeOptimizationEnabled: Boolean,
    ): Int {
        if (tombstone == null) {
            return createReportWithoutTraces(
                builder,
                sdk,
                appMetrics,
                deviceMetrics,
                description,
                terminatingSignalNumber,
                isFileSizeOptimizationEnabled,
            )
        }

        val nativeErrors = mutableListOf<Int>()
        val threadOffsets = mutableListOf<Int>()
        val binaryImageOffsets = mutableListOf<Int>()

        val mappingStarts = tombstone.memoryMappingsList.mapTo(mutableSetOf()) { it.beginAddress }
        val referencedImages = mutableSetOf<NativeImage>()
        val stackTraceOffsetsByFrames = mutableMapOf<List<Int>, Int>()

        tombstone.threadsMap.forEach { (tid, thread) ->
            val frameOffsets =
                thread.currentBacktraceList
                    .map { frame ->
                        val image = frame.image(mappingStarts)?.also(referencedImages::add)

                        val frameData =
                            FrameData(
                                symbolName = frame.functionName,
                                imageId = image?.id ?: frame.fileName,
                                frameAddress = frame.pc.toULong(),
                            )
                        ReportFrameBuilder.build(
                            FrameType.AndroidNative,
                            builder,
                            frameData,
                            isFileSizeOptimizationEnabled,
                        )
                    }.toIntArray()
            val stackTraceOffset =
                buildStackTraceVector(builder, frameOffsets, isFileSizeOptimizationEnabled, stackTraceOffsetsByFrames)

            val threadName = thread.name.ifEmpty { "native-thread-${thread.id}" }

            val threadOffset =
                Thread.createThread(
                    builder,
                    if (isFileSizeOptimizationEnabled) builder.createSharedString(threadName) else builder.createString(threadName),
                    isCrashingThread(tid, tombstone),
                    thread.id.toUInt(),
                    0,
                    0f,
                    0,
                    stackTraceOffset,
                    summaryOffset = 0,
                )
            threadOffsets.add(threadOffset)

            if (isCrashingThread(tid, tombstone)) {
                nativeErrors.add(createErrorOffset(builder, description, tombstone, stackTraceOffset, isFileSizeOptimizationEnabled))
            }
        }

        val threadDetailsOffset =
            ThreadDetails.createThreadDetails(
                builder,
                threadOffsets.size.toUShort(),
                ThreadDetails.createThreadsVector(builder, threadOffsets.toIntArray()),
            )

        referencedImages.forEach {
            binaryImageOffsets.add(
                BinaryImage.createBinaryImage(
                    builder,
                    if (isFileSizeOptimizationEnabled) builder.createSharedString(it.id) else builder.createString(it.id),
                    if (isFileSizeOptimizationEnabled) builder.createSharedString(it.path) else builder.createString(it.path),
                    it.loadAddress.toULong(),
                ),
            )
        }
        return Report.createReport(
            builder,
            sdk,
            ReportType.NativeCrash,
            appMetrics,
            deviceMetrics,
            Report.createErrorsVector(builder, nativeErrors.toIntArray()),
            threadDetailsOffset,
            Report.createBinaryImagesVector(builder, binaryImageOffsets.toIntArray()),
            stateOffset = 0,
            featureFlagsOffset = 0,
        )
    }

    /**
     * Creates a minimal native crash report for cases where tombstone data is unavailable
     * (e.g. native crashes on API level 30 where [android.app.ApplicationExitInfo.getTraceInputStream]
     * returns null). The report includes the crash description and uses empty stack traces,
     * empty thread details, and empty binary images. When a [terminatingSignalNumber] is available
     * (from [android.app.ApplicationExitInfo.getStatus], which Android already derives from
     * the process exit status via WTERMSIG for native crashes), the signal name and description
     * are used for the error name and reason fields.
     */
    private fun createReportWithoutTraces(
        builder: FlatBufferBuilder,
        sdk: Int,
        appMetrics: Int,
        deviceMetrics: Int,
        description: String?,
        terminatingSignalNumber: Int,
        isFileSizeOptimizationEnabled: Boolean,
    ): Int {
        val defaultReason = "Native crash"
        val signalInfo = signalsByNumber[terminatingSignalNumber]

        val extractedName = signalInfo?.name ?: description ?: defaultReason
        val extractedReason = signalInfo?.description ?: defaultReason

        val name = if (isFileSizeOptimizationEnabled) builder.createSharedString(extractedName) else builder.createString(extractedName)
        val reason =
            if (isFileSizeOptimizationEnabled) {
                builder.createSharedString(
                    extractedReason,
                )
            } else {
                builder.createString(extractedReason)
            }
        val errorOffset =
            Error.createError(
                builder,
                name,
                reason,
                Error.createStackTraceVector(builder, intArrayOf()),
                ErrorRelation.CausedBy,
            )
        val threadDetailsOffset =
            ThreadDetails.createThreadDetails(
                builder,
                0.toUShort(),
                ThreadDetails.createThreadsVector(builder, intArrayOf()),
            )
        return Report.createReport(
            builder,
            sdk,
            ReportType.NativeCrash,
            appMetrics,
            deviceMetrics,
            Report.createErrorsVector(builder, intArrayOf(errorOffset)),
            threadDetailsOffset,
            Report.createBinaryImagesVector(builder, intArrayOf()),
            stateOffset = 0,
            featureFlagsOffset = 0,
        )
    }

    private fun createErrorOffset(
        builder: FlatBufferBuilder,
        description: String?,
        tombstone: Tombstone,
        stackTraceOffset: Int,
        isFileSizeOptimizationEnabled: Boolean,
    ): Int {
        val signalName = tombstone.signalInfo.name
        val errorName = signalName.ifEmpty { description ?: "Native crash" }
        val reason = if (isFileSizeOptimizationEnabled) builder.createSharedString(errorName) else builder.createString(errorName)
        val causeText =
            tombstone.causesList.firstOrNull()?.humanReadable ?: tombstone.abortMessage.ifEmpty {
                signalsByNumber.values.firstOrNull { it.name == signalName }?.description ?: "Native crash"
            }
        val cause = if (isFileSizeOptimizationEnabled) builder.createSharedString(causeText) else builder.createString(causeText)
        return Error.createError(
            builder,
            reason,
            cause,
            stackTraceOffset,
            ErrorRelation.CausedBy,
        )
    }

    /**
     * Returns the image a frame belongs to, or null when its load address is unknown. Frames carry everything needed, so
     * this also works without the memory mappings, which some Android 16 builds strip.
     */
    private fun TombstoneProtos.BacktraceFrame.image(mappingStarts: Set<Long>): NativeImage? {
        if (fileName == UNMAPPED_FILE_NAME) return null
        // This is not where the image is mapped when its own addresses do not start at zero. Omit those images, as a
        // wrong load address gives wrong symbols.
        val loadAddress = pc - relPc
        if (mappingStarts.isNotEmpty() && loadAddress !in mappingStarts) return null
        // Android names libraries at an offset inside another file `base.apk!libfoo.so`. Issues are grouped by path, so
        // keep reporting just the file.
        val path = if (fileMapOffset != 0L) fileName.substringBefore('!') else fileName
        return NativeImage(id = buildId.ifBlank { path }, path = path, loadAddress = loadAddress)
    }

    private fun buildStackTraceVector(
        builder: FlatBufferBuilder,
        frameOffsets: IntArray,
        isFileSizeOptimizationEnabled: Boolean,
        stackTraceOffsetsByFrames: MutableMap<List<Int>, Int>,
    ): Int =
        if (isFileSizeOptimizationEnabled) {
            stackTraceOffsetsByFrames.getOrPut(frameOffsets.toList()) {
                Thread.createStackTraceVector(builder, frameOffsets)
            }
        } else {
            Thread.createStackTraceVector(builder, frameOffsets)
        }

    private fun isCrashingThread(
        threadId: Int,
        tombstone: Tombstone,
    ): Boolean = threadId == tombstone.tid

    private data class NativeImage(
        val id: String,
        val path: String,
        val loadAddress: Long,
    )

    private data class SignalInfo(
        val name: String,
        val description: String,
    )
}
