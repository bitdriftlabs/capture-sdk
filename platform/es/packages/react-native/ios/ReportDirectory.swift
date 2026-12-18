// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import Foundation

enum ReportDirectory {
    private static let fileManager = FileManager.default

    // Run once, before returning a path to either SDK startup or an early JS report.
    private static let sdkDirectory: URL? = {
        guard let baseDir = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        let sdkDir = baseDir.appendingPathComponent("bitdrift_capture", isDirectory: true)
        for path in [ReportLayout.newDirectory, ReportLayout.currentSessionDirectory, ReportLayout.previousSessionDirectory] {
            let directory = sdkDir.appendingPathComponent(path, isDirectory: true)
            let files = try? fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isRegularFileKey])
            for file in files ?? [] where file.pathExtension == ReportLayout.stagingSuffix.dropFirst() {
                if (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true {
                    try? fileManager.removeItem(at: file)
                }
            }
        }
        return sdkDir
    }()
    
    static func setupWatcherDirectory(enableJsErrors: Bool) {
        guard let sdkDir = sdkDirectory else {
            return
        }
        let watcherDir = sdkDir.appendingPathComponent(ReportLayout.watcherDirectory, isDirectory: true)
        
        if enableJsErrors {
            if !fileManager.fileExists(atPath: watcherDir.path) {
                try? fileManager.createDirectory(at: watcherDir, withIntermediateDirectories: true)
            }
        } else {
            if fileManager.fileExists(atPath: watcherDir.path) {
                try? fileManager.removeItem(at: watcherDir)
            }
        }
    }
    
    private static func reportsDirectory(isFatal: Bool) -> URL? {
        guard let sdkDir = sdkDirectory else {
            return nil
        }

        let path = isFatal ? ReportLayout.newDirectory : ReportLayout.currentSessionDirectory
        let reportsDir = sdkDir.appendingPathComponent(path, isDirectory: true)
        
        if !fileManager.fileExists(atPath: reportsDir.path) {
            try? fileManager.createDirectory(at: reportsDir, withIntermediateDirectories: true)
        }
        
        guard fileManager.isWritableFile(atPath: reportsDir.path) else {
            return nil
        }
        
        return reportsDir
    }
    
    static func destinationPath(isFatal: Bool) -> String? {
        guard let reportsDir = reportsDirectory(isFatal: isFatal) else {
            return nil
        }
        
        let fileName = isFatal
            ? "javascript-fatal-\(UUID().uuidString).cap"
            : "javascript-non-fatal-\(UUID().uuidString).cap"
        
        return reportsDir.appendingPathComponent(fileName).path
    }
}

