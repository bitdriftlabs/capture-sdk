// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import Foundation

/// A configuration representing the feature set enabled for Capture.
public struct Configuration {
    /// The session replay configuration. Pass `nil` to disable session replay.
    public var sessionReplayConfiguration: SessionReplayConfiguration?

    /// .enabled if Capture should initialize in minimal activity mode
    public var sleepMode: SleepMode

    /// true if Capture should enable Fatal Issue Reporting
    public var enableFatalIssueReporting: Bool

    /// If specified, this path will be used to store all SDK internal files instead of the default location (i.e. The app's document directory).
    public var rootFileURL: URL?

    /// Optional callback configuration used for issue report callbacks.
    /// This API is in experimental phase and may change in the future.
    /// This is only effective when `enableFatalIssueReporting` is true.
    public var issueCallbackConfiguration: IssueCallbackConfiguration?

    /// The base URL of Capture API. Depend on its default value unless specifically instructed otherwise during discussions with
    /// bitdrift. Defaults to bitdrift's hosted API base URL.
    let apiURL: URL

    /// Platform built-in commands to omit at startup. Commands not registered by the platform,
    /// including `BuiltinCommandType.dumpDeviceBuffer`, have no effect. An empty set preserves
    /// default registration. Custom commands still run, but cannot use omitted built-ins as
    /// attachments. Features such as session replay are unaffected.
    public var disabledBuiltinCommands: Set<BuiltinCommandType> = []

    /// Application labels to apply at startup, for server-side targeting rather than log fields.
    /// Set to `nil` to restore saved labels or an empty dictionary to clear them.
    public var initialLabels: [String: String]?

    /// Initializes a new instance of the Capture configuration.
    ///
    /// - parameter sessionReplayConfiguration: The session replay configuration to use. Passing `nil` disables the feature.
    /// - parameter sleepMode:                  .enabled if Capture should initialize in minimal activity mode
    /// - parameter enableFatalIssueReporting:  true if Capture should enable Fatal Issue Reporting
    /// - parameter apiURL:                     The base URL of Capture API. Depend on its default value unless
    ///                                         specifically instructed otherwise during discussions with bitdrift. Defaults
    ///                                         to bitdrift's SaaS API base URL.
    /// - parameter rootFileURL:                If specified, this path will be used to store all SDK internal files instead of
    ///                                         the default location (i.e. The app's document directory).
    /// - parameter issueCallbackConfiguration: Optional callback configuration for issue reports.
    ///                                         This API is in experimental phase and may change in the future.
    /// - parameter initialLabels:              Labels to apply at startup, or nil to restore saved labels.
    public init(
        sessionReplayConfiguration: SessionReplayConfiguration? = .init(),
        sleepMode: SleepMode = .disabled,
        enableFatalIssueReporting: Bool = true,
        // swiftlint:disable:next force_unwrapping use_static_string_url_init
        apiURL: URL = URL(string: "https://api.bitdrift.io")!,
        rootFileURL: URL? = nil,
        issueCallbackConfiguration: IssueCallbackConfiguration? = nil,
        initialLabels: [String: String]? = nil
    ) {
        self.sessionReplayConfiguration = sessionReplayConfiguration
        self.sleepMode = sleepMode
        self.enableFatalIssueReporting = enableFatalIssueReporting
        self.apiURL = apiURL
        self.rootFileURL = rootFileURL
        self.issueCallbackConfiguration = issueCallbackConfiguration
        self.initialLabels = initialLabels
    }
}
