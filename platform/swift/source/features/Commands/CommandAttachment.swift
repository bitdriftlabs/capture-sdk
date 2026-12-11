// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import Foundation

@_spi(ExperimentalAPI) public struct CommandAttachment: Equatable, Sendable {
    /// The in-memory payload, or empty data for a file or deferred built-in.
    public let data: Data
    public let mimeType: String
    public let fileURL: URL?
    let builtin: Builtin?

    struct Builtin: Equatable, Sendable {
        let command: BuiltinCommandType
        let arguments: CommandArguments
    }

    public init(data: Data, mimeType: String) {
        self.data = data
        self.mimeType = mimeType
        self.fileURL = nil
        self.builtin = nil
    }

    /// Creates a file-backed attachment without reading it. Returning the attachment transfers
    /// ownership of this dedicated local file to the SDK. Do not modify or reuse its path.
    ///
    /// - parameter url:      The dedicated local file to transfer when the attachment is returned.
    /// - parameter mimeType: The MIME type of the file contents.
    ///
    /// - returns: An attachment whose data accessor is empty and whose source is the file URL.
    public static func file(url: URL, mimeType: String) -> CommandAttachment {
        CommandAttachment(fileURL: url, mimeType: mimeType)
    }

    /// Requests a built-in when returned in a successful result. Creating the request doesn't run it.
    /// Its attachment and fields become part of the parent result; parent context wins on duplicate
    /// keys. Its failure fails the parent. Dump Buffer takes no arguments and fails in workflows.
    /// The built-in must be available on this SDK but need not be enabled for standalone invocation.
    ///
    /// - parameter command:   The built-in to run, not an invocation ID.
    /// - parameter arguments: Named, typed arguments. Omitted values use the built-in's defaults.
    ///
    /// - returns: A deferred request with no local payload or file.
    public static func builtInCommand(
        _ command: BuiltinCommandType,
        arguments: CommandArguments = [:]
    ) -> CommandAttachment {
        CommandAttachment(builtin: Builtin(command: command, arguments: arguments))
    }

    private init(builtin: Builtin) {
        self.data = Data()
        self.mimeType = ""
        self.fileURL = nil
        self.builtin = builtin
    }

    private init(fileURL: URL, mimeType: String) {
        self.data = Data()
        self.mimeType = mimeType
        self.fileURL = fileURL.isFileURL ? fileURL.standardizedFileURL : fileURL
        self.builtin = nil
    }

    func discardOwnedFile(using fileManager: FileManager = .default) {
        guard let fileURL, fileURL.isFileURL,
              (try? fileURL.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
        else { return }
        try? fileManager.removeItem(at: fileURL)
    }
}
