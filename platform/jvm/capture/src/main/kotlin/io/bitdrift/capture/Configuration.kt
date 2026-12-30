// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture

import io.bitdrift.capture.commands.BuiltinCommandType
import io.bitdrift.capture.experimental.ExperimentalBitdriftApi
import io.bitdrift.capture.replay.SessionReplayConfiguration
import io.bitdrift.capture.reports.IssueCallbackConfiguration
import io.bitdrift.capture.reports.profiling.CrashProfilingMode
import io.bitdrift.capture.webview.WebViewQueryParameters

/**
 * A configuration object representing the feature set enabled for Capture.
 * @param sessionReplayConfiguration The resource reporting configuration to use. Passing `null` disables the feature.
 * @param enableFatalIssueReporting When set to true captures fatal issues automatically (JVM crash, ANR, etc.)
 *                                  without requiring third-party integrations.
 * @param sleepMode SleepMode.ENABLED if Capture should initialize in minimal activity mode
 * @param issueCallbackConfiguration Optional callback configuration used for issue report callbacks.
 *                                   This is only effective when [enableFatalIssueReporting] is true.
 * @param crashProfilingMode Opts into system-triggered ANR (Android 16+) and OOM (Android 17+)
 *                           profiles; `null` disables profiling (the default). Requires fatal issue
 *                           reporting and the corresponding runtime flags at listener startup.
 *                           Automatic mode manages triggers, listeners, and original files; manual
 *                           mode leaves collection to the app and imports private copies. Neither
 *                           mode modifies the app's process-state summary. Runtime flag changes reconfigure OS
 *                           registrations at the next listener start (normally the next process);
 *                           native attribution separately checks live flags. On-demand profiling is
 *                           unaffected.
 * @param disabledBuiltinCommands Platform built-ins to omit at startup. Commands not registered by the platform,
 *                                including [BuiltinCommandType.DUMP_DEVICE_BUFFER], have no effect. An empty set
 *                                preserves default registration. Custom commands still run, but cannot use omitted
 *                                built-ins as attachments. Session replay is unaffected.
 * @param webViewQueryParameters Controls query parameter capture in automatically collected WebView URLs.
 */
data class Configuration
    @JvmOverloads
    constructor(
        val sessionReplayConfiguration: SessionReplayConfiguration? = SessionReplayConfiguration(),
        val enableFatalIssueReporting: Boolean = true,
        val sleepMode: SleepMode = SleepMode.DISABLED,
        @property:ExperimentalBitdriftApi
        val issueCallbackConfiguration: IssueCallbackConfiguration? = null,
        val crashProfilingMode: CrashProfilingMode? = null,
        val disabledBuiltinCommands: Set<BuiltinCommandType> = emptySet(),
        val webViewQueryParameters: WebViewQueryParameters = WebViewQueryParameters.None,
    )
