// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import Foundation
import Network

public final class LocalHTTPServer: @unchecked Sendable {
    public static let host = "127.0.0.1"
    /// Requests to this path never get a response, so a task stays in flight until the client cancels it.
    public static let unansweredPath = "/hang"

    public static let shared = LocalHTTPServer()

    public typealias Response = (contentType: String, body: Data)
    private static let headersTerminator = Data("\r\n\r\n".utf8)
    private static let chunkedTerminator = Data("0\r\n\r\n".utf8)
    private static let readChunkSize = 64 * 1024

    let port: UInt16
    private let listener: NWListener
    private let queue = DispatchQueue(label: "io.bitdrift.capture.tests.local-http-server")

    public func url(path: String, query: String? = nil) -> URL {
        var components = URLComponents()
        components.scheme = "http"
        components.host = Self.host
        components.port = Int(self.port)
        components.path = path
        components.percentEncodedQuery = query
        // swiftlint:disable:next force_unwrapping
        return components.url!
    }

    public init(
        response: @escaping @Sendable (String) -> Response = { _ in ("text/plain", Data("ok".utf8)) }
    ) {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(Self.host), port: .any)

        guard let listener = try? NWListener(using: parameters) else {
            fatalError("[LocalHTTPServer] failed to create the listener")
        }
        self.listener = listener

        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { state in
            switch state {
            case .ready:
                ready.signal()
            case let .failed(error):
                fatalError("[LocalHTTPServer] listener failed: \(error)")
            default:
                break
            }
        }
        listener.newConnectionHandler = { [queue] connection in
            connection.start(queue: queue)
            Self.receiveRequest(on: connection, buffered: Data(), response: response)
        }
        listener.start(queue: self.queue)

        guard ready.wait(timeout: .now() + 5) == .success, let port = listener.port?.rawValue else {
            fatalError("[LocalHTTPServer] listener did not become ready")
        }
        self.port = port
    }

    deinit {
        self.listener.cancel()
    }

    // MARK: - Private

    /// Reads until the whole request (headers and body) has arrived, then responds. Draining the body
    /// before responding matters: closing a socket with unread bytes resets the connection, and the
    /// client would then see an error instead of the response.
    ///
    /// - parameter connection: The accepted client connection.
    /// - parameter buffered:   The request bytes received so far.
    /// - parameter response:   The response to serve for a request path.
    private static func receiveRequest(
        on connection: NWConnection,
        buffered: Data,
        response: @escaping @Sendable (String) -> Response
    ) {
        connection.receive(
            minimumIncompleteLength: 1,
            maximumLength: self.readChunkSize
        ) { data, _, isComplete, error in
            var buffered = buffered
            if let data {
                buffered.append(data)
            }

            if error != nil {
                connection.cancel()
                return
            }

            if self.isCompleteRequest(buffered) {
                let path = self.path(of: buffered)
                if path == self.unansweredPath {
                    self.discardUntilClosed(connection)
                } else {
                    self.respond(on: connection, with: response(path))
                }
            } else if isComplete {
                connection.cancel()
            } else {
                self.receiveRequest(on: connection, buffered: buffered, response: response)
            }
        }
    }

    private static func isCompleteRequest(_ request: Data) -> Bool {
        guard let headersEnd = request.range(of: self.headersTerminator) else {
            return false
        }

        let headers = String(decoding: request[..<headersEnd.lowerBound], as: UTF8.self).lowercased()
        let body = request[headersEnd.upperBound...]

        if headers.contains("transfer-encoding: chunked") {
            // swiftlint:disable:next contains_over_range_nil_comparison
            return body.range(of: self.chunkedTerminator) != nil
        }

        return body.count >= self.contentLength(in: headers)
    }

    private static func discardUntilClosed(_ connection: NWConnection) {
        connection.receive(
            minimumIncompleteLength: 1,
            maximumLength: self.readChunkSize
        ) { _, _, isComplete, error in
            if isComplete || error != nil {
                connection.cancel()
            } else {
                self.discardUntilClosed(connection)
            }
        }
    }

    private static func path(of request: Data) -> String {
        let requestLine = String(decoding: request.prefix { $0 != UInt8(ascii: "\r") }, as: UTF8.self)
        let target = requestLine.split(separator: " ").dropFirst().first ?? ""
        return String(target.split(separator: "?", maxSplits: 1).first ?? "")
    }

    private static func contentLength(in headers: String) -> Int {
        for line in headers.split(separator: "\r\n") where line.hasPrefix("content-length:") {
            let value = line.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)
            return Int(value) ?? 0
        }
        return 0
    }

    private static func respond(on connection: NWConnection, with fixture: Response) {
        var response = Data(
            (
                "HTTP/1.1 200 OK\r\n"
                    + "Content-Type: \(fixture.contentType)\r\n"
                    + "Content-Length: \(fixture.body.count)\r\n"
                    + "Connection: close\r\n"
                    + "\r\n"
            ).utf8
        )
        response.append(fixture.body)

        connection.send(content: response, isComplete: true, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }
}
