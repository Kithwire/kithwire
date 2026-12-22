import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

private final class RejectedSessionProtocol: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    let response = HTTPURLResponse(
      url: request.url!, statusCode: 401, httpVersion: "HTTP/1.1", headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

private final class RefreshNetworkFailureProtocol: URLProtocol {
  static var requests = 0
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    Self.requests += 1
    if Self.requests == 1 {
      let response = HTTPURLResponse(
        url: request.url!, statusCode: 401, httpVersion: "HTTP/1.1", headerFields: nil)!
      client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
      client?.urlProtocolDidFinishLoading(self)
    } else {
      client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
    }
  }
  override func stopLoading() {}
}

private final class CountingStorage: CacheStorage {
  var values: [String: Data] = [:]
  var reads = 0, scans = 0
  func getItem(_ key: String) throws -> Data? {
    reads += 1
    return values[key]
  }
  func setItem(_ key: String, _ value: Data) throws { values[key] = value }
  func removeItem(_ key: String) throws { values.removeValue(forKey: key) }
  func getAllKeys() throws -> [String] {
    scans += 1
    return Array(values.keys)
  }
}
final class ReviewRegressionTests: XCTestCase {
  @MainActor func testCancellingRefreshAfterHttpRejectionPreservesCachedChat() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [RejectedSessionProtocol.self]
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }
    let storage = CountingStorage()
    storage.values["kithwire_messages_secret"] = Data("cached".utf8)
    var calls = 0
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage, session: session
    ) {
      calls += 1
      if calls == 1 { return "invalid-test-fixture" }
      throw CancellationError()
    }
    do {
      _ = try await client.getChannel(UUID().uuidString)
      XCTFail("Expected cancellation")
    } catch { XCTAssertTrue(error is CancellationError) }
    XCTAssertEqual(calls, 2)
    XCTAssertEqual(client.connectionState, .disconnected)
    XCTAssertEqual(storage.values["kithwire_messages_secret"], Data("cached".utf8))
  }

  @MainActor func testTransientWebSocketRefreshPreservesPendingAndCachedChat() async throws {
    var calls = 0
    let storage = CountingStorage()
    var options = ChatClientOptions()
    options.connectTimeout = 0.2
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, options: options, storage: storage
    ) {
      calls += 1
      if calls == 1 { return "revoked" }
      throw URLError(.cannotConnectToHost)
    }
    client.transport.openSocket = { _, _ in
      let rejected = ScriptedSocket()
      rejected.fail(code: 4001)
      return rejected
    }
    // No third attempt within the connect timeout.
    client.transport.newBackoff = { Backoff(base: 60, unit: { 1 }) }
    storage.values["kithwire_messages_secret"] = Data("cached".utf8)
    // The cached chat is alice's: her session record names the storage's owner.
    try SessionRecord.write(
      storage, scope: testScope("alice"), now: Int64(Date().timeIntervalSince1970 * 1000))
    let pending = client.sendMessage(channelId: UUID().uuidString, content: "queued")
    var settled = false
    let observer = Task {
      _ = try? await pending.task.value
      settled = true
    }
    await Task.yield()
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
    do {
      try await client.connect(userId: "alice")
      XCTFail("Expected transient network failure")
    } catch { XCTAssertEqual((error as? URLError)?.code, .cannotConnectToHost) }
    XCTAssertEqual(client.connectionState, .disconnected)
    XCTAssertEqual(calls, 2)
    XCTAssertEqual(storage.values["kithwire_messages_secret"], Data("cached".utf8))
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
    XCTAssertFalse(settled)
    client.disconnect()
    await observer.value
  }

  @MainActor func testProviderLocalCancellationRetriesWithoutCancellingConnectCaller() async throws
  {
    for cancellation: Error in [CancellationError(), URLError(.cancelled)] {
      let storage = CountingStorage()
      var calls = 0
      let client = KithwireChatClient(
        baseURL: URL(string: "https://example.invalid")!, storage: storage
      ) {
        calls += 1
        if calls == 1 { throw cancellation }
        throw KithwireError(4000, "Controlled test stop after provider retry")
      }
      storage.values["kithwire_messages_secret"] = Data("cached".utf8)
      // The cached chat is alice's: her session record names the storage's owner.
      try SessionRecord.write(
        storage, scope: testScope("alice"), now: Int64(Date().timeIntervalSince1970 * 1000))
      let pending = client.sendMessage(channelId: UUID().uuidString, content: "queued")
      var settled = false
      let observer = Task {
        _ = try? await pending.task.value
        settled = true
      }
      await Task.yield()
      XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
      do {
        try await client.connect(userId: "alice")
        XCTFail("Expected controlled stop")
      } catch { XCTAssertEqual((error as? KithwireError)?.code, 4000) }
      XCTAssertFalse(Task.isCancelled)
      XCTAssertEqual(calls, 2)
      XCTAssertEqual(client.connectionState, .disconnected)
      XCTAssertEqual(storage.values["kithwire_messages_secret"], Data("cached".utf8))
      XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
      XCTAssertFalse(settled)
      client.disconnect()
      await observer.value
    }
  }

  @MainActor func testProviderLocalCancellationTimesOutAsTransientNetworkFailure() async throws {
    let storage = CountingStorage()
    var options = ChatClientOptions()
    options.connectTimeout = 0.2
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, options: options, storage: storage
    ) { throw CancellationError() }
    storage.values["kithwire_messages_secret"] = Data("cached".utf8)
    // The cached chat is alice's: her session record names the storage's owner.
    try SessionRecord.write(
      storage, scope: testScope("alice"), now: Int64(Date().timeIntervalSince1970 * 1000))
    let pending = client.sendMessage(channelId: UUID().uuidString, content: "queued")
    var settled = false
    let observer = Task {
      _ = try? await pending.task.value
      settled = true
    }
    await Task.yield()
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
    do {
      try await client.connect(userId: "alice")
      XCTFail("Expected transient network failure")
    } catch {
      XCTAssertEqual((error as? URLError)?.code, .networkConnectionLost)
      XCTAssertTrue((error as? URLError)?.userInfo[NSUnderlyingErrorKey] is CancellationError)
    }
    XCTAssertFalse(Task.isCancelled)
    XCTAssertEqual(client.connectionState, .disconnected)
    XCTAssertEqual(storage.values["kithwire_messages_secret"], Data("cached".utf8))
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
    XCTAssertFalse(settled)
    client.disconnect()
    await observer.value
  }

  @MainActor func testTransientInitialProviderFailurePreservesPendingAndCachedChat() async throws {
    let storage = CountingStorage()
    var calls = 0
    let failure = URLError(.notConnectedToInternet)
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage
    ) {
      calls += 1
      throw failure
    }
    storage.values["kithwire_messages_secret"] = Data("cached".utf8)
    let pending = client.sendMessage(channelId: UUID().uuidString, content: "queued")
    var settled = false
    let observer = Task {
      _ = try? await pending.task.value
      settled = true
    }
    await Task.yield()
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
    do {
      _ = try await client.getChannel(UUID().uuidString)
      XCTFail("Expected provider failure")
    } catch { XCTAssertEqual((error as? URLError)?.code, failure.code) }
    XCTAssertEqual(calls, 1)
    XCTAssertEqual(client.connectionState, .disconnected)
    XCTAssertEqual(storage.values["kithwire_messages_secret"], Data("cached".utf8))
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
    XCTAssertFalse(settled)
    client.disconnect()
    await observer.value
  }

  @MainActor func testTransientRestRefreshFailurePreservesPendingAndCachedChat() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [RejectedSessionProtocol.self]
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }
    let storage = CountingStorage()
    var calls = 0
    let failure = URLError(.notConnectedToInternet)
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage, session: session
    ) {
      calls += 1
      if calls == 1 { return "revoked" }
      throw failure
    }
    storage.values["kithwire_messages_secret"] = Data("cached".utf8)
    let pending = client.sendMessage(channelId: UUID().uuidString, content: "queued")
    var settled = false
    let observer = Task {
      _ = try? await pending.task.value
      settled = true
    }
    await Task.yield()
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
    do {
      _ = try await client.getChannel(UUID().uuidString)
      XCTFail("Expected provider failure")
    } catch { XCTAssertEqual((error as? URLError)?.code, failure.code) }
    XCTAssertEqual(calls, 2)
    XCTAssertEqual(client.connectionState, .disconnected)
    XCTAssertEqual(storage.values["kithwire_messages_secret"], Data("cached".utf8))
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["queued"])
    XCTAssertFalse(settled)
    client.disconnect()
    await observer.value
  }

  @MainActor func testNetworkFailureDuringRestRefreshDoesNotBecomeUnauthorized() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [RefreshNetworkFailureProtocol.self]
    RefreshNetworkFailureProtocol.requests = 0
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }
    let http = HttpClient(baseURL: URL(string: "https://example.invalid")!, session: session) {
      "token"
    }
    var unauthorized = 0
    http.onUnauthorized = { unauthorized += 1 }
    do {
      _ = try await http.request("GET", "history")
      XCTFail("Expected network failure")
    } catch { XCTAssertEqual((error as? URLError)?.code, .notConnectedToInternet) }
    XCTAssertEqual(RefreshNetworkFailureProtocol.requests, 2)
    XCTAssertEqual(unauthorized, 0)
  }

  @MainActor func testRestAuthFailureClearsPendingAndFutureSendsBeforeReturning() async throws {
    let storage = CountingStorage()
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage
    ) {
      throw KithwireError.unauthorized
    }
    let channel = UUID().uuidString
    storage.values["kithwire_messages_secret"] = Data("cached".utf8)
    storage.values["product_preference"] = Data("preserve".utf8)
    let pending = client.sendMessage(channelId: channel, content: "queued")
    await Task.yield()
    do {
      _ = try await client.getChannel(channel)
      XCTFail("Expected auth failure")
    } catch { XCTAssertEqual((error as? KithwireError)?.code, 4001) }
    XCTAssertEqual(client.connectionState, .unauthorized)
    do {
      _ = try await pending.task.value
      XCTFail("Expected pending send rejection")
    } catch { XCTAssertEqual((error as? KithwireError)?.code, 4001) }
    XCTAssertFalse(storage.values.keys.contains { $0.hasPrefix("kithwire_") })
    XCTAssertEqual(storage.values["product_preference"], Data("preserve".utf8))
    let future = client.sendMessage(channelId: channel, content: "blocked")
    do {
      _ = try await future.task.value
      XCTFail("Expected future send rejection")
    } catch { XCTAssertEqual((error as? KithwireError)?.code, 4001) }
    XCTAssertFalse(storage.values.keys.contains { $0.hasPrefix("kithwire_") })
  }
  @MainActor func testCancellingTokenProviderDoesNotInvalidateCachedChat() async throws {
    let storage = CountingStorage()
    storage.values["kithwire_messages_secret"] = Data("cached".utf8)
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage
    ) {
      throw CancellationError()
    }
    do {
      _ = try await client.getChannel(UUID().uuidString)
      XCTFail("Expected cancellation")
    } catch { XCTAssertTrue(error is CancellationError) }
    XCTAssertEqual(client.connectionState, .disconnected)
    XCTAssertEqual(storage.values["kithwire_messages_secret"], Data("cached".utf8))
  }

  @MainActor func testCacheUsesIndexAcrossWritesAndRestarts() async throws {
    let storage = CountingStorage()
    let cache = MessageCache(storage: storage)
    try cache.save("first", messages: [])
    storage.reads = 0
    storage.scans = 0
    for index in 0..<100 { try cache.save("channel-\(index)", messages: []) }
    XCTAssertEqual(storage.reads, 0)
    XCTAssertEqual(storage.scans, 0)
    XCTAssertEqual(storage.values.keys.filter { $0.hasPrefix("kithwire_messages_") }.count, 100)
    try MessageCache(storage: storage).save("restart", messages: [])
    XCTAssertEqual(storage.reads, 1)
    XCTAssertEqual(storage.scans, 0)
  }
  @MainActor func testAuthenticationFailureIsTerminalAndCanReconnectExplicitly() async throws {
    var calls = 0
    let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) {
      calls += 1
      throw KithwireError.unauthorized
    }
    for expected in 1...2 {
      do {
        try await client.connect(userId: "alice")
        XCTFail("Expected auth failure")
      } catch { XCTAssertEqual((error as? KithwireError)?.code, 4001) }
      XCTAssertEqual(client.connectionState, .unauthorized)
      XCTAssertEqual(calls, expected)
      XCTAssertFalse(client.transport.isRunning)
    }
  }
  @MainActor func testExplicitProviderRejectionIsTerminalWithoutAnotherProviderCall()
    async throws
  {
    for operation in ["rest", "socket"] {
      var calls = 0
      let storage = CountingStorage()
      storage.values["kithwire_messages_secret"] = Data("cached".utf8)
      let client = KithwireChatClient(
        baseURL: URL(string: "https://example.invalid")!, storage: storage
      ) {
        calls += 1
        throw KithwireError(4001, "Session denied")
      }
      do {
        if operation == "rest" {
          _ = try await client.getChannel("channel")
        } else {
          try await client.connect(userId: "alice")
        }
        XCTFail("Expected the provider rejection")
      } catch { XCTAssertEqual((error as? KithwireError)?.code, 4001, operation) }
      XCTAssertEqual(calls, 1, operation)
      XCTAssertEqual(client.connectionState, .unauthorized, operation)
      XCTAssertNil(storage.values["kithwire_messages_secret"], operation)
    }
  }
  @MainActor func testCancelledConnectResumesWaiter() async throws {
    let entered = expectation(description: "token provider entered")
    let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) {
      entered.fulfill()
      try await Task.sleep(nanoseconds: 10_000_000_000)
      return "token"
    }
    let task = Task { try await client.connect(userId: "alice") }
    await fulfillment(of: [entered], timeout: 2)
    task.cancel()
    do {
      try await task.value
      XCTFail("Expected cancellation")
    } catch { XCTAssertTrue(error is CancellationError) }
    XCTAssertEqual(client.connectionState, .disconnected)
  }
  func testMalformedBaseUrlThrowsInsteadOfCrashing() async {
    let http = HttpClient(baseURL: URL(fileURLWithPath: "/invalid")) { "token" }
    do {
      _ = try await http.request("GET", "channels")
      XCTFail("Expected validation error")
    } catch { XCTAssertEqual((error as? KithwireError)?.code, 4000) }
  }
}
