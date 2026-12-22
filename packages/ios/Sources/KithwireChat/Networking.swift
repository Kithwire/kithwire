import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

func recoveryChannel(_ reason: String) -> String? {
  guard reason.hasPrefix("sync:") else { return nil }
  let channel = String(reason.dropFirst(5))
  guard channel.count == 36, let id = UUID(uuidString: channel),
    id.uuidString.lowercased() == channel
  else { return nil }
  return channel
}

func recoveryCloseReason(_ code: Int, _ data: Data?) -> String? {
  guard code == 1011, let data, let reason = String(data: data, encoding: .utf8),
    recoveryChannel(reason) != nil
  else { return nil }
  return reason
}

public final class HttpClient {
  public let baseURL: URL
  public let session: URLSession
  /// Called for each request and connection attempt; return a cached token and coalesce refreshes.
  public var onUnauthorized: (() async -> Void)?
  /// Throw KithwireError.unauthorized only for rejected authentication; transient errors remain unchanged.
  public let tokenProvider: () async throws -> String
  var authenticationEpoch: () async -> UInt64 = { 0 }
  var onUnauthorizedForEpoch: ((UInt64) async -> Bool)?
  /// Changes when the signed-in identity does. A request started under an older epoch is not
  /// transmitted, and its answer is not delivered: it throws `RequestSupersededError`.
  var identityEpoch: () async -> UInt64 = { 0 }
  /// True while the session is refused for good: every request then fails with
  /// `KithwireError.unauthorized` without reaching the gateway.
  var refused: () async -> Bool = { false }
  private func notifyUnauthorized(_ epoch: UInt64) async throws {
    try Task.checkCancellation()
    guard epoch == (await authenticationEpoch()) else { return }
    if await onUnauthorizedForEpoch?(epoch) != false { await onUnauthorized?() }
  }
  public init(
    baseURL: URL, session: URLSession = .shared, tokenProvider: @escaping () async throws -> String
  ) {
    // A gateway root in its canonical spelling (`GatewayURL`): `HTTPS://Chat.Example.com:443/` is
    // `https://chat.example.com`.
    self.baseURL = GatewayURL.root(baseURL.absoluteString).flatMap { URL(string: $0) } ?? baseURL
    self.session = session
    self.tokenProvider = tokenProvider
  }
  public func request(
    _ method: String, _ path: String, body: JSONValue? = nil, query: [URLQueryItem] = [],
    refreshed: Bool = false
  ) async throws -> JSONValue {
    try await request(
      method, segments: path.split(separator: "/").map(String.init), body: body, query: query,
      refreshed: refreshed)
  }
  /// A request made for the identity of `identity` (an `identityEpoch` value), which the caller
  /// read when its work started: it is neither sent nor answered once that identity has ended.
  func request(
    _ method: String, _ path: String, body: JSONValue? = nil, identity: UInt64
  ) async throws -> JSONValue {
    try await request(
      method, segments: path.split(separator: "/").map(String.init), body: body,
      identity: identity)
  }
  /// Each of `segments` is one path segment, percent-encoded as a whole (including "/").
  func request(
    _ method: String, segments: [String], body: JSONValue? = nil, query: [URLQueryItem] = [],
    refreshed: Bool = false, identity: UInt64? = nil
  ) async throws -> JSONValue {
    let current = await identityEpoch()
    return try await requestAttempt(
      method, segments, body: body, query: query, refreshed: refreshed,
      epoch: await authenticationEpoch(), identity: identity ?? current)
  }
  /// Throws unless the identity that made the request is still the signed-in one.
  private func assertCurrent(_ identity: UInt64) async throws {
    guard identity == (await identityEpoch()) else { throw RequestSupersededError() }
  }
  private static let segmentAllowed = CharacterSet.urlPathAllowed.subtracting(["/"])
  private func requestAttempt(
    _ method: String, _ segments: [String], body: JSONValue?, query: [URLQueryItem],
    refreshed: Bool, epoch: UInt64, identity: UInt64
  ) async throws -> JSONValue {
    try Task.checkCancellation()
    try await assertCurrent(identity)
    if await refused() { throw KithwireError.unauthorized }
    guard var c = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
      let scheme = c.scheme?.lowercased(), ["http", "https"].contains(scheme), c.host != nil
    else { throw KithwireError(4000, "Invalid base URL") }
    c.scheme = scheme
    var path =
      c.percentEncodedPath.hasSuffix("/")
      ? String(c.percentEncodedPath.dropLast()) : c.percentEncodedPath
    for segment in segments {
      guard let encoded = segment.addingPercentEncoding(withAllowedCharacters: Self.segmentAllowed)
      else { throw KithwireError(4000, "Invalid request path") }
      path += "/" + encoded
    }
    c.percentEncodedPath = path
    c.queryItems = query.isEmpty ? nil : query
    guard let url = c.url else { throw KithwireError(4000, "Invalid request URL") }
    var request = URLRequest(url: url)
    request.httpMethod = method
    let token: String
    do { token = try await tokenProvider() } catch {
      try Task.checkCancellation()
      try await assertCurrent(identity)
      guard let rejection = error as? KithwireError, rejection.code == 4001 else { throw error }
      guard epoch == (await authenticationEpoch()) else { throw rejection }
      try await notifyUnauthorized(epoch)
      throw rejection
    }
    try Task.checkCancellation()
    // The token may by now be another user's: nothing is sent for the old one.
    try await assertCurrent(identity)
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    if let body {
      request.httpBody = try body.data()
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let data: Data
    let response: URLResponse
    do { (data, response) = try await performDataRequest(request) } catch {
      // The network error of an ended identity's request tells its caller nothing.
      try await assertCurrent(identity)
      throw error
    }
    try Task.checkCancellation()
    try await assertCurrent(identity)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    let blank = data.allSatisfy { [0x20, 0x09, 0x0A, 0x0D].contains($0) }
    let json = blank ? JSONValue.null : try? JSONValue.parse(data)
    if status == 401 {
      guard epoch == (await authenticationEpoch()) else { throw KithwireError.unauthorized }
      if !refreshed {
        return try await requestAttempt(
          method, segments, body: body, query: query, refreshed: true, epoch: epoch,
          identity: identity)
      }
      try await notifyUnauthorized(epoch)
      throw KithwireError.unauthorized
    }
    guard (200..<300).contains(status) else {
      let message = json?["error"].string ?? ""
      throw KithwireError(
        [400: 4000, 422: 4000, 403: 4003, 404: 4004, 409: 4090, 429: 4029][status] ?? 5000,
        message.isEmpty ? "HTTP \(status)" : message, httpStatusCode: status)
    }
    guard let json else {
      throw KithwireError(5000, "Invalid JSON response", httpStatusCode: status)
    }
    return json
  }

  private func performDataRequest(_ request: URLRequest) async throws -> (Data, URLResponse) {
    #if canImport(FoundationNetworking)
      final class Box: @unchecked Sendable {
        let lock = NSLock()
        var continuation: CheckedContinuation<(Data, URLResponse), Error>?
        var task: URLSessionDataTask?
        var cancelled = false
      }
      let box = Box()
      return try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { continuation in
          let alreadyCancelled = box.lock.withLock { () -> Bool in
            if box.cancelled { return true }
            box.continuation = continuation
            return false
          }
          if alreadyCancelled {
            continuation.resume(throwing: CancellationError())
            return
          }
          let dataTask = session.dataTask(with: request) { data, response, error in
            let cont = box.lock.withLock { () -> CheckedContinuation<(Data, URLResponse), Error>? in
              box.task = nil
              let current = box.continuation
              box.continuation = nil
              return current
            }
            guard let cont else { return }
            if let error {
              cont.resume(throwing: error)
            } else if let data, let response {
              cont.resume(returning: (data, response))
            } else {
              cont.resume(throwing: URLError(.badServerResponse))
            }
          }
          let shouldResume = box.lock.withLock { () -> Bool in
            if box.cancelled { return false }
            box.task = dataTask
            return true
          }
          if shouldResume {
            dataTask.resume()
          } else {
            dataTask.cancel()
          }
        }
      } onCancel: {
        let (cont, task) = box.lock.withLock {
          () -> (CheckedContinuation<(Data, URLResponse), Error>?, URLSessionDataTask?) in
          box.cancelled = true
          let currentCont = box.continuation
          let currentTask = box.task
          box.continuation = nil
          box.task = nil
          return (currentCont, currentTask)
        }
        task?.cancel()
        if let cont {
          DispatchQueue.global().async { cont.resume(throwing: CancellationError()) }
        }
      }
    #else
      return try await session.data(for: request)
    #endif
  }
  /// Lists channels visible to the signed-in user (`GET /chat/v1/channels`).
  public func listChannels(_ params: ListChannelsParams = .init()) async throws -> ChannelListPage {
    var query: [URLQueryItem] = []
    if let cursor = params.cursor, !cursor.isEmpty {
      query.append(URLQueryItem(name: "cursor", value: cursor))
    }
    if let limit = params.limit {
      query.append(URLQueryItem(name: "limit", value: String(limit)))
    }
    if let status = params.status, !status.isEmpty {
      query.append(URLQueryItem(name: "status", value: status))
    }
    if let type = params.type, !type.isEmpty {
      query.append(URLQueryItem(name: "type", value: type))
    }
    return try ChannelListPage.decode(
      try await request("GET", segments: ["channels"], query: query))
  }
  /// Returns aggregated unread counts across channels (`GET /chat/v1/channels/unread`).
  public func getUnreadSummary(_ params: UnreadSummaryParams = .init()) async throws
    -> UnreadSummary
  {
    var query: [URLQueryItem] = []
    if let status = params.status, !status.isEmpty {
      query.append(URLQueryItem(name: "status", value: status))
    }
    if let type = params.type, !type.isEmpty {
      query.append(URLQueryItem(name: "type", value: type))
    }
    return try UnreadSummary.decode(
      try await request("GET", segments: ["channels", "unread"], query: query))
  }
}
