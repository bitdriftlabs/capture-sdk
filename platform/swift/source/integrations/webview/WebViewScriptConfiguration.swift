// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import Foundation

/// Controls which query parameters automatic WebView URL fields include.
public enum WebViewQueryParameters: Equatable, Codable {
    /// Omit the query string.
    case none
    /// Include all query parameters.
    case all
    /// Include only these case-sensitive, decoded parameter names.
    case allowList([String])

    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let captureAll = try? container.decode(Bool.self) {
            self = captureAll ? .all : .none
        } else {
            self = try .allowList(container.decode([String].self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .none:
            try container.encode(false)
        case .all:
            try container.encode(true)
        case .allowList(let names):
            try container.encode(names)
        }
    }
}

struct WebViewScriptConfiguration: Equatable, Codable {
    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return encoder
    }()

    private let capturePageViews: Bool
    private let captureNetworkRequests: Bool
    private let captureNavigationEvents: Bool
    private let captureWebVitals: Bool
    private let captureLongTasks: Bool
    private let captureConsoleLogs: Bool
    private let captureUserInteractions: Bool
    private let captureErrors: Bool
    private let captureQueryParameters: WebViewQueryParameters?

    init(
        capturePageViews: Bool = true,
        captureNetworkRequests: Bool = true,
        captureNavigationEvents: Bool = true,
        captureWebVitals: Bool = true,
        captureLongTasks: Bool = true,
        captureConsoleLogs: Bool = true,
        captureUserInteractions: Bool = true,
        captureErrors: Bool = true,
        captureQueryParameters: WebViewQueryParameters? = nil
    ) {
        self.capturePageViews = capturePageViews
        self.captureNetworkRequests = captureNetworkRequests
        self.captureNavigationEvents = captureNavigationEvents
        self.captureWebVitals = captureWebVitals
        self.captureLongTasks = captureLongTasks
        self.captureConsoleLogs = captureConsoleLogs
        self.captureUserInteractions = captureUserInteractions
        self.captureErrors = captureErrors
        self.captureQueryParameters = captureQueryParameters
    }

    func toJSONString() -> String {
        let json = try? Self.encoder.encode(self)
        if let json {
            return String(data: json, encoding: .utf8) ?? "{}"
        }
        return "{}"
    }
}
