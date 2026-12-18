// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.reports.persistence

import io.bitdrift.capture.reports.ReportLayout
import io.bitdrift.capture.reports.binformat.v1.issue_reporting.ReportType
import java.io.File
import java.io.IOException
import java.util.UUID

internal class IssueReporterStore(
    sdkDirectory: String,
) : IIssueReporterStore {
    private val fatalDirectory by lazy {
        createReportDirectoryIfNeeded(sdkDirectory, ReportLayout.NEW_DIRECTORY)
    }
    private val nonFatalDirectory by lazy {
        createReportDirectoryIfNeeded(sdkDirectory, ReportLayout.CURRENT_SESSION_DIRECTORY)
    }

    override fun persistFatalIssue(
        terminationTimeStampInMilli: Long,
        data: ByteArray,
        reportType: Byte,
    ) {
        writeReportToDisk(
            terminationTimeStampInMilli,
            data,
            reportType,
            fatalDirectory,
        )
    }

    override fun persistNonFatalIssue(
        terminationTimeStampInMilli: Long,
        data: ByteArray,
        reportType: Byte,
    ) {
        writeReportToDisk(
            terminationTimeStampInMilli,
            data,
            reportType,
            nonFatalDirectory,
        )
    }

    override fun generateFatalIssueFilePath(): String = File(fatalDirectory, "${UUID.randomUUID()}.cap").path

    override fun generateNonFatalIssueFilePath(): String = File(nonFatalDirectory, "${UUID.randomUUID()}.cap").path

    private fun writeReportToDisk(
        terminationTimeStampInMilli: Long,
        data: ByteArray,
        reportType: Byte,
        directory: File,
    ) {
        val fileName =
            "${terminationTimeStampInMilli}_${mapToReadableType(reportType)}_${UUID.randomUUID()}.cap"
        val stagedFile = File.createTempFile("report-", ReportLayout.STAGING_SUFFIX, directory)
        try {
            stagedFile.writeBytes(data)
            if (!stagedFile.renameTo(File(directory, fileName))) {
                throw IOException("Could not publish issue report")
            }
        } finally {
            stagedFile.delete()
        }
    }

    private fun createReportDirectoryIfNeeded(
        sdkDirectory: String,
        destinationDirectory: String,
    ) = File(sdkDirectory, destinationDirectory).apply { if (!exists()) mkdirs() }

    private fun mapToReadableType(reportType: Byte): String =
        when (reportType) {
            ReportType.AppNotResponding -> "anr"
            ReportType.JVMCrash -> "crash"
            ReportType.NativeCrash -> "native_crash"
            ReportType.JavaScriptNonFatalError -> "java_script_non_fatal_error"
            ReportType.JavaScriptFatalError -> "java_script_fatal_error"
            ReportType.StrictModeViolation -> "strict_mode_violation"
            else -> "unknown"
        }

    companion object {
        fun removeAbandonedStagingFiles(sdkDirectory: String) {
            val directories =
                listOf(ReportLayout.NEW_DIRECTORY, ReportLayout.CURRENT_SESSION_DIRECTORY, ReportLayout.PREVIOUS_SESSION_DIRECTORY)
            for (path in directories) {
                File(sdkDirectory, path).listFiles()?.forEach { file ->
                    if (file.name.endsWith(ReportLayout.STAGING_SUFFIX) && file.isFile) file.delete()
                }
            }
        }
    }
}
