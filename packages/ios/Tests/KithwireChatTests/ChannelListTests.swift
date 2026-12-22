import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif
#if canImport(Glibc)
  import Glibc
#elseif canImport(Darwin)
  import Darwin
#endif

/// Loopback HTTP/1.1 stub server executing each request on a concurrent queue so a blocked
/// request never starves concurrent requests on the same URLSession, while keeping all
/// URLSession callbacks strictly on URLSession's internal work queue (eliminating Linux
/// FoundationNetworking URLProtocol races in `URLSession.behaviour(for:)`).
private final class ConcurrentStubHTTP: @unchecked Sendable {
  let baseURL: URL
  let session: URLSession

  private let listenFd: Int32
  private let lock = NSLock()
  private var closed = false
  private let respond: (URLRequest) -> (status: Int, body: String)

  init(_ respond: @escaping (URLRequest) -> (status: Int, body: String)) throws {
    self.respond = respond

    #if canImport(Glibc)
      let fd = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
    #else
      let fd = socket(AF_INET, SOCK_STREAM, 0)
    #endif
    guard fd >= 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }

    var reuse: Int32 = 1
    _ = setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

    var addr = sockaddr_in()
    #if canImport(Darwin)
      addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    #endif
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = 0
    addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

    let bindResult = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    guard bindResult == 0, listen(fd, 64) == 0 else {
      let err = Int(errno)
      close(fd)
      throw NSError(domain: NSPOSIXErrorDomain, code: err)
    }

    var boundAddr = sockaddr_in()
    var addrLen = socklen_t(MemoryLayout<sockaddr_in>.size)
    let nameResult = withUnsafeMutablePointer(to: &boundAddr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        getsockname(fd, $0, &addrLen)
      }
    }
    guard nameResult == 0 else {
      let err = Int(errno)
      close(fd)
      throw NSError(domain: NSPOSIXErrorDomain, code: err)
    }

    let port = UInt16(bigEndian: boundAddr.sin_port)
    self.listenFd = fd
    self.baseURL = URL(string: "http://127.0.0.1:\(port)/chat/v1")!
    let config = URLSessionConfiguration.ephemeral
    config.httpMaximumConnectionsPerHost = 16
    self.session = URLSession(configuration: config)

    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      self?.acceptLoop(port: port)
    }
  }

  deinit {
    shutdownAndClose()
  }

  func shutdownAndClose() {
    let shouldClose = lock.withLock { () -> Bool in
      if closed { return false }
      closed = true
      return true
    }
    if shouldClose {
      #if canImport(Glibc)
        _ = shutdown(listenFd, Int32(SHUT_RDWR))
      #else
        _ = shutdown(listenFd, SHUT_RDWR)
      #endif
      _ = close(listenFd)
    }
    session.finishTasksAndInvalidate()
  }

  private func acceptLoop(port: UInt16) {
    while true {
      let clientFd = accept(listenFd, nil, nil)
      if clientFd < 0 {
        if lock.withLock({ closed }) { return }
        if errno == EINTR { continue }
        return
      }
      #if canImport(Darwin)
        var noSigPipe: Int32 = 1
        _ = setsockopt(
          clientFd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
      #endif
      let server = self
      DispatchQueue.global(qos: .userInitiated).async {
        server.handleClient(clientFd, port: port)
      }
    }
  }

  private func handleClient(_ fd: Int32, port: UInt16) {
    defer { _ = close(fd) }
    var buffer = Data()
    var chunk = [UInt8](repeating: 0, count: 4096)
    let headerEnd = Data("\r\n\r\n".utf8)
    while buffer.range(of: headerEnd) == nil && buffer.count < 65_536 {
      let n = recv(fd, &chunk, chunk.count, 0)
      if n <= 0 { break }
      buffer.append(contentsOf: chunk[0..<n])
    }
    guard let headerStr = String(data: buffer, encoding: .utf8),
      let firstLine = headerStr.components(separatedBy: "\r\n").first
    else { return }
    let parts = firstLine.split(separator: " ")
    guard parts.count >= 2 else { return }
    let method = String(parts[0])
    let target = String(parts[1])
    guard let url = URL(string: "http://127.0.0.1:\(port)\(target)") else { return }
    var req = URLRequest(url: url)
    req.httpMethod = method

    let (status, body) = respond(req)
    let bodyData = Data(body.utf8)
    let header =
      "HTTP/1.1 \(status) OK\r\nContent-Type: application/json\r\n"
      + "Content-Length: \(bodyData.count)\r\nConnection: close\r\n\r\n"
    var payload = Data(header.utf8)
    payload.append(bodyData)

    payload.withUnsafeBytes { raw in
      guard let base = raw.baseAddress else { return }
      var sent = 0
      while sent < raw.count {
        #if canImport(Glibc)
          let flags = Int32(MSG_NOSIGNAL)
        #else
          let flags: Int32 = 0
        #endif
        let n = send(fd, base.advanced(by: sent), raw.count - sent, flags)
        if n <= 0 { break }
        sent += n
      }
    }
  }
}

final class ChannelListTests: XCTestCase {
  private let channelA = "aaaaaaaa-0000-4000-8000-000000000001"
  private let channelB = "bbbbbbbb-0000-4000-8000-000000000002"
  private let channelC = "cccccccc-0000-4000-8000-000000000003"

  private func wireSummaryJSON(
    id: String,
    name: String? = nil,
    lastActivityAt: String = "2026-09-19T00:01:00.000Z",
    lastMessageId: Int64? = nil,
    lastMessageContent: String = "hello",
    lastReadMsgId: Int64? = nil,
    unreadCount: Int = 0,
    unreadCountCapped: Bool = false
  ) -> String {
    let meta = name.map { #"{"name":"\#($0)"}"# } ?? "{}"
    let lastMsg: String
    if let lastMessageId {
      lastMsg = """
        {"id":\(lastMessageId),"channel_id":"\(id)","sender_id":"bob","type":"text",\
        "content":"\(lastMessageContent)","metadata":{},\
        "client_msg_id":"11111111-1111-4111-8111-111111111111",\
        "created_at":"\(lastActivityAt)","updated_at":"\(lastActivityAt)","is_deleted":false,\
        "sender":{"userId":"bob","nickname":"Bob"},"attachments":[]}
        """
    } else {
      lastMsg = "null"
    }
    let lastRead = lastReadMsgId.map(String.init) ?? "null"
    return """
      {"id":"\(id)","type":"direct","status":"active",\
      "participants":[{"user_id":"bob","role":"member","metadata":{},\
      "joined_at":"2026-09-19T00:00:00.000Z","nickname":"Bob",\
      "profile_url":"https://example.invalid/bob.png"},\
      {"user_id":"alice","role":"member","metadata":{},\
      "joined_at":"2026-09-19T00:00:00.000Z","nickname":"Alice"}],\
      "participant_count":2,"metadata":\(meta),\
      "created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z",\
      "last_activity_at":"\(lastActivityAt)","last_message":\(lastMsg),\
      "last_read_msg_id":\(lastRead),"unread_count":\(unreadCount),\
      "unread_count_capped":\(unreadCountCapped),\
      "my_capabilities":["channel.read","channel.list","message.send"]}
      """
  }

  func testChannelSummaryAndPageAndUnreadDecoding() throws {
    let pageJSON = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Friday plans", lastActivityAt: "2026-09-19T00:05:00.000Z",
        lastMessageId: 42, lastMessageContent: "See you at 8", lastReadMsgId: 40,
        unreadCount: 2, unreadCountCapped: false))],"next_cursor":"cur_123"}
      """
    let wireValue = try JSONValue.parse(Data(pageJSON.utf8))
    let decodedWire = try ChannelListPage.decode(wireValue)
    XCTAssertEqual(decodedWire.nextCursor, "cur_123")
    XCTAssertEqual(decodedWire.channels.count, 1)
    let summary = try XCTUnwrap(decodedWire.channels.first)
    XCTAssertEqual(summary.id, channelA)
    XCTAssertEqual(summary.type, "direct")
    XCTAssertEqual(summary.status, "active")
    XCTAssertEqual(summary.participantCount, 2)
    XCTAssertEqual(summary.participants.first?.nickname, "Bob")
    XCTAssertEqual(summary.participants.first?.profileUrl, "https://example.invalid/bob.png")
    XCTAssertEqual(summary.metadata["name"]?.string, "Friday plans")
    XCTAssertEqual(summary.lastActivityAt, "2026-09-19T00:05:00.000Z")
    XCTAssertEqual(summary.lastMessage?.id, 42)
    XCTAssertEqual(summary.lastMessage?.content, "See you at 8")
    XCTAssertEqual(summary.lastReadMsgId, 40)
    XCTAssertEqual(summary.unreadCount, 2)
    XCTAssertFalse(summary.unreadCountCapped)
    XCTAssertEqual(summary.myCapabilities, ["channel.read", "channel.list", "message.send"])

    // JSONDecoder decodes the exact same wire snake_case payload.
    let decodedCodable = try JSONDecoder().decode(ChannelListPage.self, from: Data(pageJSON.utf8))
    XCTAssertEqual(decodedCodable, decodedWire)

    // UnreadSummary wire + Codable decoding.
    let unreadJSON = #"{"unread_channels":3,"unread_messages":17,"capped":true}"#
    let unreadWire = try UnreadSummary.decode(try JSONValue.parse(Data(unreadJSON.utf8)))
    XCTAssertEqual(unreadWire, UnreadSummary(unreadChannels: 3, unreadMessages: 17, capped: true))
    let unreadCodable = try JSONDecoder().decode(UnreadSummary.self, from: Data(unreadJSON.utf8))
    XCTAssertEqual(unreadCodable, unreadWire)
  }

  func testInvalidChannelListAndUnreadPayloadsFailDecoding() throws {
    let base = """
      {"id":"c1","type":"custom","created_at":"2026-09-19T00:00:00.000Z",\
      "updated_at":"2026-09-19T00:00:00.000Z"}
      """
    XCTAssertNoThrow(try ChannelSummary.decode(try JSONValue.parse(Data(base.utf8))))

    XCTAssertThrowsError(
      try ChannelListPage.decode(try JSONValue.parse(Data(#"{"channels":"bad"}"#.utf8))))
    XCTAssertThrowsError(
      try ChannelListPage.decode(
        try JSONValue.parse(Data(#"{"channels":[],"next_cursor":123}"#.utf8))))
    // Missing/empty required strings.
    for invalid in [
      #"{"id":"","type":"custom","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"custom","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"custom","created_at":"2026-09-19T00:00:00.000Z"}"#,
      // Invalid status.
      #"{"id":"c1","type":"custom","status":"deleted","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"custom","status":null,"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      // Negative or non-integer counts.
      #"{"id":"c1","type":"custom","unread_count":-1,"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"custom","unread_count":"2","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"custom","participant_count":-1,"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      // Non-boolean unread_count_capped.
      #"{"id":"c1","type":"custom","unread_count_capped":"true","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      // Invalid last_activity_at.
      #"{"id":"c1","type":"custom","last_activity_at":"","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      // Unknown capability.
      #"{"id":"c1","type":"custom","my_capabilities":["message.pin"],"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
    ] {
      XCTAssertThrowsError(
        try ChannelSummary.decode(try JSONValue.parse(Data(invalid.utf8))),
        "Expected rejection for \(invalid)")
    }

    XCTAssertThrowsError(
      try UnreadSummary.decode(
        try JSONValue.parse(Data(#"{"unread_channels":-1,"unread_messages":0}"#.utf8))))
    XCTAssertThrowsError(
      try UnreadSummary.decode(
        try JSONValue.parse(Data(#"{"unread_channels":1,"unread_messages":"bad"}"#.utf8))))
    XCTAssertThrowsError(
      try UnreadSummary.decode(
        try JSONValue.parse(Data(#"{"unread_channels":1,"unread_messages":2,"capped":"yes"}"#.utf8))
      ))
    XCTAssertThrowsError(
      try UnreadSummary.decode(
        try JSONValue.parse(Data(#"{"unread_channels":1,"unread_messages":2,"capped":null}"#.utf8)))
    )
  }

  func testHonestUnreadBadgeFormatting() {
    XCTAssertNil(formatUnreadTotalBadge(0, capped: false))
    XCTAssertNil(formatUnreadTotalBadge(0, capped: true))
    XCTAssertEqual(formatUnreadTotalBadge(3, capped: false), "3")
    XCTAssertEqual(formatUnreadTotalBadge(3, capped: true), "3+")
    XCTAssertEqual(formatUnreadTotalBadge(99, capped: true), "99+")
    XCTAssertEqual(formatUnreadTotalBadge(120, capped: false), "99+")

    XCTAssertNil(formatChannelUnreadBadge(0, capped: false))
    XCTAssertEqual(formatChannelUnreadBadge(0, capped: true), "99+")
    XCTAssertEqual(formatChannelUnreadBadge(5, capped: false), "5")
    XCTAssertEqual(formatChannelUnreadBadge(99, capped: true), "99+")
    XCTAssertEqual(formatChannelUnreadBadge(105, capped: false), "99+")
  }

  @MainActor func testListChannelsAndUnreadSummaryQueryParameters() async throws {
    let pageBody = #"{"channels":[],"next_cursor":null}"#
    let unreadBody = #"{"unread_channels":1,"unread_messages":4,"capped":false}"#
    let session = StubHTTP.session { request in
      let path = request.url?.path ?? ""
      if path.hasSuffix("/channels/unread") { return (200, unreadBody) }
      return (200, pageBody)
    }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/chat/v1")!, session: session
    ) { "token" }

    let page = try await client.listChannels(
      ListChannelsParams(cursor: "c1", limit: 25, status: "active", type: "direct"))
    XCTAssertEqual(page, ChannelListPage(channels: [], nextCursor: nil))

    let summary = try await client.getUnreadSummary(
      UnreadSummaryParams(status: "active", type: "direct"))
    XCTAssertEqual(summary, UnreadSummary(unreadChannels: 1, unreadMessages: 4, capped: false))

    XCTAssertEqual(StubHTTP.requests.count, 2)
    let listComponents = try XCTUnwrap(
      URLComponents(url: try XCTUnwrap(StubHTTP.requests[0].url), resolvingAgainstBaseURL: false))
    XCTAssertEqual(listComponents.path, "/chat/v1/channels")
    let listQuery = Dictionary(
      uniqueKeysWithValues: (listComponents.queryItems ?? []).map { ($0.name, $0.value) })
    XCTAssertEqual(
      listQuery, ["cursor": "c1", "limit": "25", "status": "active", "type": "direct"])

    let unreadComponents = try XCTUnwrap(
      URLComponents(url: try XCTUnwrap(StubHTTP.requests[1].url), resolvingAgainstBaseURL: false))
    XCTAssertEqual(unreadComponents.path, "/chat/v1/channels/unread")
    XCTAssertEqual(
      Dictionary(
        uniqueKeysWithValues: (unreadComponents.queryItems ?? []).map { ($0.name, $0.value) }),
      ["status": "active", "type": "direct"])
  }

  @MainActor func testRemoveParticipantSelfPublishesLocalParticipantLeftEvent() async throws {
    let session = StubHTTP.session { _ in (204, "") }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/chat/v1")!, session: session
    ) { "token" }
    defer { client.disconnect() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    var leftEvents: [ParticipantLeft] = []
    client.onParticipantLeft { leftEvents.append($0) }

    try await client.removeParticipant(channelA, userId: "bob")
    XCTAssertTrue(leftEvents.isEmpty)

    try await client.removeParticipant(channelA, userId: "alice")
    XCTAssertEqual(
      leftEvents,
      [
        ParticipantLeft(
          wire: .object([
            "channel_id": .string(channelA),
            "user_id": .string("alice"),
          ]))
      ])
  }

  @MainActor func testStoreLoadsPagesAppliesLiveEventsAndReconcilesOnReconnect() async throws {
    var listCalls = 0
    let page1 = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, unreadCount: 1))],"next_cursor":"page2"}
      """
    let page2 = """
      {"channels":[\(wireSummaryJSON(
        id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:01:00.000Z",
        lastMessageId: 5, unreadCount: 0))],"next_cursor":null}
      """
    let refreshedPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelC, name: "Gamma", lastActivityAt: "2026-09-19T00:05:00.000Z",
        lastMessageId: 30, unreadCount: 4))],"next_cursor":null}
      """
    let session = StubHTTP.session { request in
      let url = request.url!
      if url.path.hasSuffix("/channels/unread") {
        return (200, #"{"unread_channels":1,"unread_messages":1,"capped":false}"#)
      }
      if url.query?.contains("cursor=page2") == true {
        return (200, page2)
      }
      listCalls += 1
      return (200, listCalls == 1 ? page1 : refreshedPage)
    }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/chat/v1")!, session: session
    ) { "token" }
    client.transport.newBackoff = { Backoff(base: 0.01, unit: { 0 }) }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])
    XCTAssertTrue(store.hasMore)
    XCTAssertFalse(store.isLoading)
    XCTAssertEqual(
      store.unreadSummary, UnreadSummary(unreadChannels: 1, unreadMessages: 1, capped: false))

    await store.loadMore()
    XCTAssertEqual(store.channels.map(\.id), [channelA, channelB])
    XCTAssertFalse(store.hasMore)
    XCTAssertFalse(store.isLoadingMore)

    // Live message.new bumps channelB above channelA and increments unread.
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(12),
        "channel_id": .string(channelB),
        "sender_id": .string("bob"),
        "content": .string("Ping"),
        "metadata": .object([:]),
        "client_msg_id": .string("22222222-2222-4222-8222-222222222222"),
        "created_at": .string("2026-09-19T00:03:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("channelB bumped") {
      store.channels.first?.id == self.channelB && store.channels.first?.unreadCount == 1
    }

    // Live read.updated by current user clears unread count.
    log.last.deliver(
      .object([
        "type": .string("read.updated"),
        "channel_id": .string(channelB),
        "user_id": .string("alice"),
        "last_read_msg_id": .integer(12),
      ]))
    try await awaitCondition("unread cleared") {
      store.channels.first(where: { $0.id == self.channelB })?.unreadCount == 0
    }

    // Live capabilities without channel.read removes channelA.
    log.last.deliver(
      .object([
        "type": .string("channel.capabilities"),
        "channel_id": .string(channelA),
        "capabilities": .array([]),
      ]))
    try await awaitCondition("channelA removed") {
      !store.channels.contains(where: { $0.id == self.channelA })
    }

    // Reconnect reconciles with server.
    log.last.fail(code: 1006)
    try await awaitCondition("reconnected and refreshed") {
      store.channels.contains(where: { $0.id == self.channelC })
    }
  }

  @MainActor func testStoreResetsOnIdentitySwitchAndUnauthorized() async throws {
    var activeUser = "alice"
    var rejectAuth = false
    let alicePage = """
      {"channels":[\(wireSummaryJSON(id: channelA, name: "Alice room"))],"next_cursor":null}
      """
    let bobPage = """
      {"channels":[\(wireSummaryJSON(id: channelB, name: "Bob room"))],"next_cursor":null}
      """
    let session = StubHTTP.session { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      return (200, activeUser == "alice" ? alicePage : bobPage)
    }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/chat/v1")!, session: session
    ) {
      if rejectAuth { throw KithwireError.unauthorized }
      return "token"
    }
    client.transport.newBackoff = { Backoff(base: 0.01, unit: { 0 }) }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])

    // Switching identity clears Alice's channels and loads Bob's.
    activeUser = "bob"
    try await client.connect(userId: "bob")
    try await awaitCondition("bob channels loaded") {
      store.channels.map(\.id) == [self.channelB]
    }

    // Terminal auth rejection empties channels and reports KithwireError.unauthorized.
    rejectAuth = true
    log.last.fail(code: 4001)
    try await awaitCondition("store unauthorized") {
      store.channels.isEmpty && (store.error as? KithwireError)?.code == 4001
    }
  }

  @MainActor func testRevocationFencingPreventsStaleRefreshFromResurrectingChannel() async throws {
    let lock = NSLock()
    var arrivedFlag = false
    let release = DispatchSemaphore(value: 0)
    var listCalls = 0
    let pageWithAAndB = """
      {"channels":[\(wireSummaryJSON(id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z")),\
      \(wireSummaryJSON(id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:01:00.000Z"))],"next_cursor":null}
      """
    let session = StubHTTP.session { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      lock.lock()
      listCalls += 1
      let call = listCalls
      if call == 2 { arrivedFlag = true }
      lock.unlock()
      if call == 2 {
        _ = release.wait(timeout: .now() + 5)
      }
      return (200, pageWithAAndB)
    }
    defer {
      release.signal()
      session.invalidateAndCancel()
    }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/chat/v1")!, session: session
    ) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA, channelB])

    // Start a second refresh whose REST response is delayed on the server.
    let refreshTask = Task { await store.refresh() }
    try await awaitCondition("second refresh request in flight") {
      lock.lock()
      defer { lock.unlock() }
      return arrivedFlag
    }

    // While the stale REST response (containing channelA) is in flight, revoke channelA.
    log.last.deliver(
      .object([
        "type": .string("channel.capabilities"),
        "channel_id": .string(channelA),
        "capabilities": .array([]),
      ]))
    try await awaitCondition("channelA removed immediately") {
      store.channels.map(\.id) == [self.channelB]
    }

    // Release the delayed REST response and ensure channelA stays removed.
    release.signal()
    await refreshTask.value
    XCTAssertEqual(store.channels.map(\.id), [channelB])
  }

  @MainActor func testLiveEventsReplayedOnTopOfInFlightRefresh() async throws {
    let lock = NSLock()
    var arrivedFlag = false
    let release = DispatchSemaphore(value: 0)
    var listCalls = 0
    let initialPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, lastMessageContent: "stale", unreadCount: 0))],"next_cursor":null}
      """
    let session = StubHTTP.session { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      lock.lock()
      listCalls += 1
      let call = listCalls
      if call == 2 { arrivedFlag = true }
      lock.unlock()
      if call == 2 {
        _ = release.wait(timeout: .now() + 5)
      }
      return (200, initialPage)
    }
    defer {
      release.signal()
      session.invalidateAndCancel()
    }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/chat/v1")!, session: session
    ) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 10)

    let refreshTask = Task { await store.refresh() }
    try await awaitCondition("second refresh request in flight") {
      lock.lock()
      defer { lock.unlock() }
      return arrivedFlag
    }

    // Deliver a newer live message while the stale page (msg 10) is in flight.
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(15),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("Live during refresh"),
        "metadata": .object([:]),
        "client_msg_id": .string("33333333-3333-4333-8333-333333333333"),
        "created_at": .string("2026-09-19T00:05:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("live msg applied during refresh") {
      store.channels.first?.lastMessage?.id == 15
    }

    // Release stale page: replayed live event must keep msg 15 and unreadCount 1.
    release.signal()
    await refreshTask.value
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 15)
    XCTAssertEqual(store.channels.first?.lastMessage?.content, "Live during refresh")
    XCTAssertEqual(store.channels.first?.unreadCount, 1)
  }

  @MainActor func testHttp403ClearsCachedChannelsAndUnreadSummaryWhileTransient500PreservesRows()
    async throws
  {
    var mode = "ok"
    let page = """
      {"channels":[\(wireSummaryJSON(id: channelA, name: "Alpha"))],"next_cursor":"next1"}
      """
    let session = StubHTTP.session { request in
      let isUnread = request.url?.path.hasSuffix("/channels/unread") == true
      switch mode {
      case "ok":
        return isUnread
          ? (200, #"{"unread_channels":1,"unread_messages":3,"capped":false}"#)
          : (200, page)
      case "transient":
        return (500, #"{"error":"server error"}"#)
      case "unread403":
        return isUnread ? (403, #"{"error":"forbidden"}"#) : (200, page)
      default:
        return (403, #"{"error":"channel.list revoked"}"#)
      }
    }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/chat/v1")!, session: session
    ) { "token" }

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])
    XCTAssertTrue(store.hasMore)
    XCTAssertEqual(store.unreadSummary.unreadMessages, 3)

    // Transient 500 preserves rows and surfaces error.
    mode = "transient"
    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])
    XCTAssertNotNil(store.error)
    XCTAssertNotNil(store.unreadError)

    // Unread-only 403 clears unreadSummary and surfaces error (not swallowed).
    mode = "unread403"
    await store.refresh()
    XCTAssertEqual(store.unreadSummary, .zero)
    XCTAssertEqual((store.unreadError as? KithwireError)?.code, 4003)
    XCTAssertEqual((store.error as? KithwireError)?.code, 4003)

    // Full HTTP 403 clears cached channels, cursor, hasMore, and unreadSummary.
    mode = "forbidden"
    await store.refresh()
    XCTAssertTrue(store.channels.isEmpty)
    XCTAssertFalse(store.hasMore)
    XCTAssertEqual(store.unreadSummary, .zero)
    XCTAssertEqual((store.error as? KithwireError)?.code, 4003)
  }

  @MainActor func testCancelledRefreshAndLoadMoreAlwaysClearLoadingFlags() async throws {
    var hangToken = true
    let page1 = """
      {"channels":[\(wireSummaryJSON(id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z"))],"next_cursor":"page2"}
      """
    let page2 = """
      {"channels":[\(wireSummaryJSON(id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:01:00.000Z"))],"next_cursor":null}
      """
    let session = StubHTTP.session { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      if request.url?.query?.contains("cursor=page2") == true {
        return (200, page2)
      }
      return (200, page1)
    }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/chat/v1")!, session: session
    ) {
      if hangToken {
        try await Task.sleep(nanoseconds: 10_000_000_000)
      }
      return "token"
    }

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    // Cancel an in-flight refresh and verify isLoading is cleared.
    let refreshTask = Task { await store.refresh() }
    try await awaitCondition("isLoading set") { store.isLoading }
    refreshTask.cancel()
    await refreshTask.value
    XCTAssertFalse(store.isLoading)

    // Subsequent refresh succeeds once tokenProvider responds.
    hangToken = false
    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])
    XCTAssertTrue(store.hasMore)

    // Cancel an in-flight loadMore and verify isLoadingMore is cleared.
    hangToken = true
    let loadMoreTask = Task { await store.loadMore() }
    try await awaitCondition("isLoadingMore set") { store.isLoadingMore }
    loadMoreTask.cancel()
    await loadMoreTask.value
    XCTAssertFalse(store.isLoadingMore)

    // Subsequent loadMore succeeds.
    hangToken = false
    await store.loadMore()
    XCTAssertEqual(store.channels.map(\.id), [channelA, channelB])
    XCTAssertFalse(store.isLoadingMore)
  }

  @MainActor func testVisibleToPrivacyDeleteBeforeInsertAndParticipantUpdatedInStore() async throws
  {
    let initialPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, lastMessageContent: "public", unreadCount: 0))],"next_cursor":null}
      """
    let session = StubHTTP.session { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      return (200, initialPage)
    }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/chat/v1")!, session: session
    ) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }
    await store.refresh()

    // Hidden message (visible_to excludes alice) must NOT update lastMessage or unreadCount.
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(11),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("Secret for bob only"),
        "metadata": .object(["visible_to": .array([.string("bob")])]),
        "client_msg_id": .string("44444444-4444-4444-8444-444444444444"),
        "created_at": .string("2026-09-19T00:03:00.000Z"),
        "msg_type": .string("text"),
      ]))

    // Delete-before-insert tombstone: message.deleted for 12 arrives before message.new for 12.
    log.last.deliver(
      .object([
        "type": .string("message.deleted"),
        "id": .integer(12),
        "channel_id": .string(channelA),
      ]))
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(12),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("Should stay deleted"),
        "metadata": .object([:]),
        "client_msg_id": .string("55555555-5555-4555-8555-555555555555"),
        "created_at": .string("2026-09-19T00:04:00.000Z"),
        "msg_type": .string("text"),
      ]))

    // participant.updated updates Bob's role/agent metadata without inflating participantCount.
    log.last.deliver(
      .object([
        "type": .string("participant.updated"),
        "channel_id": .string(channelA),
        "user_id": .string("bob"),
        "role": .string("admin"),
        "joined_at": .string("2026-09-19T00:00:00.000Z"),
        "metadata": .object(["agent": .bool(true)]),
      ]))

    try await awaitCondition("participant.updated applied") {
      let bob = store.channels.first?.participants.first(where: { $0.userId == "bob" })
      return bob?.role == "admin" && bob?.isAgent == true
    }
    XCTAssertEqual(store.channels.first?.participantCount, 2)
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 10)
    XCTAssertEqual(store.channels.first?.unreadCount, 0)
  }

  func testNestedMalformedChannelSummaryPayloadsFailDecoding() throws {
    let validWithNulls = """
      {"id":"c1","type":"direct","metadata":null,"last_message":null,"last_read_msg_id":null,\
      "created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}
      """
    XCTAssertNoThrow(
      try ChannelSummary.decode(try JSONValue.parse(Data(validWithNulls.utf8))))

    for invalid in [
      // participants not an array
      #"{"id":"c1","type":"direct","participants":"bad","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","participants":null,"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      // participant element not an object or bad nested fields
      #"{"id":"c1","type":"direct","participants":["bob"],"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","participants":[{"user_id":{"bad":true}}],"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","participants":[{"user_id":""}],"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","participants":[{"user_id":"bob","role":123}],"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","participants":[{"user_id":"bob","joined_at":""}],"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","participants":[{"user_id":"bob","metadata":"bad"}],"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      // my_capabilities not an array
      #"{"id":"c1","type":"direct","my_capabilities":"channel.read","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","my_capabilities":null,"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      // channel metadata not an object
      #"{"id":"c1","type":"direct","metadata":"bad","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","metadata":[],"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      // last_message malformed nested fields
      #"{"id":"c1","type":"direct","last_message":"bad","created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","last_message":{"id":0,"channel_id":"c1","sender_id":"bob","created_at":"2026-09-19T00:00:00.000Z"},"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","last_message":{"id":1,"channel_id":123,"sender_id":"bob","created_at":"2026-09-19T00:00:00.000Z"},"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","last_message":{"id":1,"channel_id":"c1","sender_id":"","created_at":"2026-09-19T00:00:00.000Z"},"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","last_message":{"id":1,"channel_id":"c1","sender_id":"bob","created_at":""},"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","last_message":{"id":1,"channel_id":"c1","sender_id":"bob","is_deleted":"false","created_at":"2026-09-19T00:00:00.000Z"},"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
      #"{"id":"c1","type":"direct","last_message":{"id":1,"channel_id":"c1","sender_id":"bob","metadata":[],"created_at":"2026-09-19T00:00:00.000Z"},"created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z"}"#,
    ] {
      XCTAssertThrowsError(
        try ChannelSummary.decode(try JSONValue.parse(Data(invalid.utf8))),
        "Expected rejection for \(invalid)")
    }
  }

  @MainActor func testOlderLoadMoreInvalidatedByRefreshNeverResurrectsRevokedChannel() async throws
  {
    let lock = NSLock()
    var page2Arrived = false
    var p1Calls = 0
    let releasePage2 = DispatchSemaphore(value: 0)
    let page1WithMore = """
      {"channels":[\(wireSummaryJSON(id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z"))],"next_cursor":"p2"}
      """
    let page1Fresh = """
      {"channels":[\(wireSummaryJSON(id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z"))],"next_cursor":null}
      """
    let stalePage2 = """
      {"channels":[\(wireSummaryJSON(id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:01:00.000Z"))],"next_cursor":null}
      """
    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      if request.url?.query?.contains("cursor=p2") == true {
        lock.withLock { page2Arrived = true }
        _ = releasePage2.wait(timeout: .now() + 5)
        return (200, stalePage2)
      }
      let call = lock.withLock {
        p1Calls += 1
        return p1Calls
      }
      return (200, call == 1 ? page1WithMore : page1Fresh)
    }
    defer {
      releasePage2.signal()
      stub.shutdownAndClose()
    }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])
    XCTAssertTrue(store.hasMore)

    // Start loadMore whose response (containing channelB) will arrive late.
    let loadMoreTask = Task { await store.loadMore() }
    try await awaitCondition("page 2 request in flight") {
      lock.withLock { page2Arrived }
    }

    // Revoke channelB and complete a newer refresh without channelB.
    log.last.deliver(
      .object([
        "type": .string("channel.capabilities"),
        "channel_id": .string(channelB),
        "capabilities": .array([]),
      ]))
    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])
    XCTAssertFalse(store.hasMore)

    // Now release the older loadMore containing channelB: it MUST NOT commit or resurrect channelB.
    releasePage2.signal()
    await loadMoreTask.value
    XCTAssertEqual(store.channels.map(\.id), [channelA])
    XCTAssertFalse(store.hasMore)
    XCTAssertFalse(store.isLoadingMore)
  }

  @MainActor func testDelayedLoadMoreNeverRepopulatesAfter403AndUnread403ClearsChannels()
    async throws
  {
    let lock = NSLock()
    var mode = "init"
    var page2Arrived = false
    var page2bArrived = false
    let releasePage2 = DispatchSemaphore(value: 0)
    let releasePage2b = DispatchSemaphore(value: 0)
    let page1WithP2 = """
      {"channels":[\(wireSummaryJSON(id: channelA, name: "Alpha"))],"next_cursor":"p2"}
      """
    let page1WithP2b = """
      {"channels":[\(wireSummaryJSON(id: channelA, name: "Alpha"))],"next_cursor":"p2b"}
      """
    let delayedPage2 = """
      {"channels":[\(wireSummaryJSON(id: channelC, name: "Gamma"))],"next_cursor":null}
      """
    let stub = try ConcurrentStubHTTP { request in
      let isUnread = request.url?.path.hasSuffix("/channels/unread") == true
      let query = request.url?.query ?? ""
      if query.contains("cursor=p2b") {
        lock.withLock { page2bArrived = true }
        _ = releasePage2b.wait(timeout: .now() + 5)
        return (200, delayedPage2)
      }
      if query.contains("cursor=p2") {
        lock.withLock { page2Arrived = true }
        _ = releasePage2.wait(timeout: .now() + 5)
        return (200, delayedPage2)
      }
      let currentMode = lock.withLock { mode }
      switch currentMode {
      case "init":
        return isUnread
          ? (200, #"{"unread_channels":1,"unread_messages":2,"capped":false}"#)
          : (200, page1WithP2)
      case "forbid":
        return (403, #"{"error":"denied"}"#)
      case "init2":
        return isUnread
          ? (200, #"{"unread_channels":1,"unread_messages":2,"capped":false}"#)
          : (200, page1WithP2b)
      case "unread403":
        return isUnread
          ? (403, #"{"error":"unread denied"}"#)
          : (200, page1WithP2b)
      default:
        return (200, page1WithP2)
      }
    }
    defer {
      releasePage2.signal()
      releasePage2b.signal()
      stub.shutdownAndClose()
    }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    // 1) Refresh 403 invalidates in-flight loadMore.
    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])

    let p2Task = Task { await store.loadMore() }
    try await awaitCondition("p2 in flight") {
      lock.withLock { page2Arrived }
    }

    lock.withLock { mode = "forbid" }
    await store.refresh()
    XCTAssertTrue(store.channels.isEmpty)
    XCTAssertFalse(store.hasMore)
    XCTAssertEqual((store.error as? KithwireError)?.code, 4003)

    releasePage2.signal()
    await p2Task.value
    XCTAssertTrue(store.channels.isEmpty)
    XCTAssertFalse(store.hasMore)
    XCTAssertEqual((store.error as? KithwireError)?.code, 4003)

    // 2) Unread 403 clears channels and invalidates in-flight loadMore.
    lock.withLock { mode = "init2" }
    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])
    XCTAssertTrue(store.hasMore)

    let p2bTask = Task { await store.loadMore() }
    try await awaitCondition("p2b in flight") {
      lock.withLock { page2bArrived }
    }

    lock.withLock { mode = "unread403" }
    await store.refresh()
    XCTAssertTrue(store.channels.isEmpty)
    XCTAssertFalse(store.hasMore)
    XCTAssertEqual(store.unreadSummary, .zero)
    XCTAssertEqual((store.error as? KithwireError)?.code, 4003)
    XCTAssertEqual((store.unreadError as? KithwireError)?.code, 4003)

    releasePage2b.signal()
    await p2bTask.value
    XCTAssertTrue(store.channels.isEmpty)
    XCTAssertEqual((store.error as? KithwireError)?.code, 4003)
  }

  @MainActor func testReplayDoesNotDoubleCountAndMultiPageReconcilesPage2Deletion() async throws {
    let lock = NSLock()
    var stage = 0
    var refreshP1Arrived = false
    let releaseRefreshP1 = DispatchSemaphore(value: 0)

    let initP1 = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, unreadCount: 0))],"next_cursor":"p2"}
      """
    let initP2 = """
      {"channels":[\(wireSummaryJSON(
        id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:01:00.000Z",
        lastMessageId: 20, unreadCount: 2))],"next_cursor":null}
      """
    let freshP1 = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:06:00.000Z",
        lastMessageId: 31, lastMessageContent: "Second", unreadCount: 2))],"next_cursor":"p2-fresh"}
      """
    let freshP2 = """
      {"channels":[\(wireSummaryJSON(
        id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:00:30.000Z",
        lastMessageId: 19, lastMessageContent: "Before deleted", unreadCount: 1))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":2,"unread_messages":3,"capped":false}"#)
      }
      let query = request.url?.query ?? ""
      let currentStage = lock.withLock { stage }
      if currentStage == 0 {
        return (200, query.contains("cursor=p2") ? initP2 : initP1)
      }
      if query.contains("cursor=p2-fresh") {
        return (200, freshP2)
      }
      lock.withLock { refreshP1Arrived = true }
      _ = releaseRefreshP1.wait(timeout: .now() + 5)
      return (200, freshP1)
    }
    defer {
      releaseRefreshP1.signal()
      stub.shutdownAndClose()
    }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    await store.loadMore()
    XCTAssertEqual(store.channels.map(\.id), [channelA, channelB])

    // Trigger page-2 deletion -> multi-page silent refresh starts.
    lock.withLock { stage = 1 }
    log.last.deliver(
      .object([
        "type": .string("message.deleted"),
        "id": .integer(20),
        "channel_id": .string(channelB),
      ]))
    try await awaitCondition("multi-page silent refresh in flight") {
      lock.withLock { refreshP1Arrived }
    }

    // Two messages arrive on channelA while refresh is in flight; server snapshot already includes both!
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(30),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("First"),
        "metadata": .object([:]),
        "client_msg_id": .string("66666666-6666-4666-8666-666666666661"),
        "created_at": .string("2026-09-19T00:05:00.000Z"),
        "msg_type": .string("text"),
      ]))
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(31),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("Second"),
        "metadata": .object([:]),
        "client_msg_id": .string("66666666-6666-4666-8666-666666666662"),
        "created_at": .string("2026-09-19T00:06:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("live messages applied before refresh settles") {
      store.channels.first(where: { $0.id == self.channelA })?.lastMessage?.id == 31
    }

    // Release refresh: channelA must NOT double-count (unreadCount == 2, not 3 or 4)
    // and page-2 channelB must reconcile to message 19 / unreadCount 1.
    releaseRefreshP1.signal()
    try await awaitCondition("page-2 channelB reconciled") {
      store.channels.first(where: { $0.id == self.channelB })?.lastMessage?.id == 19
    }
    let chA = try XCTUnwrap(store.channels.first(where: { $0.id == channelA }))
    let chB = try XCTUnwrap(store.channels.first(where: { $0.id == channelB }))
    XCTAssertEqual(chA.lastMessage?.id, 31)
    XCTAssertEqual(chA.unreadCount, 2)
    XCTAssertEqual(chB.lastMessage?.id, 19)
    XCTAssertEqual(chB.unreadCount, 1)
  }

  @MainActor func testRestDeletionTombstoneScrubsLaggedResponseAndSchedulesOneFollowUp()
    async throws
  {
    let lock = NSLock()
    var listCalls = 0
    var followUpArrived = false
    let releaseFollowUp = DispatchSemaphore(value: 0)

    let laggedPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 20, lastMessageContent: "Secret to delete", unreadCount: 1))],"next_cursor":null}
      """
    let reconciledPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:01:00.000Z",
        lastMessageId: 19, lastMessageContent: "Earlier message", unreadCount: 0))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      let call = lock.withLock {
        listCalls += 1
        if listCalls == 3 { followUpArrived = true }
        return listCalls
      }
      if call == 1 { return (200, laggedPage) }
      if call == 2 { return (200, laggedPage) }  // Lagged server still returns deleted msg 20!
      _ = releaseFollowUp.wait(timeout: .now() + 5)
      return (200, reconciledPage)
    }
    defer {
      releaseFollowUp.signal()
      stub.shutdownAndClose()
    }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.first?.lastMessage?.content, "Secret to delete")

    // Delete message 20: call #2 returns lagged msg 20, which must be scrubbed (never leak content)
    // and trigger exactly one follow-up refresh (call #3).
    log.last.deliver(
      .object([
        "type": .string("message.deleted"),
        "id": .integer(20),
        "channel_id": .string(channelA),
      ]))
    try await awaitCondition("follow-up refresh triggered after lagged REST response") {
      lock.withLock { followUpArrived }
    }
    // After lagged REST response #2 committed, msg 20 MUST remain scrubbed!
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 20)
    XCTAssertEqual(store.channels.first?.lastMessage?.isDeleted, true)
    XCTAssertEqual(store.channels.first?.lastMessage?.content, "")

    // Release follow-up refresh #3 -> converges to msg 19.
    releaseFollowUp.signal()
    try await awaitCondition("converged to earlier message") {
      store.channels.first?.lastMessage?.id == 19
    }
    XCTAssertEqual(store.channels.first?.lastMessage?.content, "Earlier message")
    XCTAssertEqual(store.channels.first?.lastMessage?.isDeleted, false)
  }

  @MainActor func testSupersededLoadMore403InvalidatesRefreshAndSiblingStore() async throws {
    let lock = NSLock()
    var page2Arrived = false
    var refresh2Arrived = false
    var p1Calls = 0
    let releasePage2 = DispatchSemaphore(value: 0)
    let releaseRefresh2 = DispatchSemaphore(value: 0)
    let page1WithP2 = """
      {"channels":[\(wireSummaryJSON(id: channelA, name: "Alpha"))],"next_cursor":"p2"}
      """
    let archivedPage = """
      {"channels":[\(wireSummaryJSON(id: channelB, name: "Archived"))],"next_cursor":null}
      """
    let stub = try ConcurrentStubHTTP { request in
      let url = request.url!
      let query = url.query ?? ""
      if url.path.hasSuffix("/channels/unread") {
        return (200, #"{"unread_channels":1,"unread_messages":2,"capped":false}"#)
      }
      if query.contains("status=archived") {
        return (200, archivedPage)
      }
      if query.contains("cursor=p2") {
        lock.withLock { page2Arrived = true }
        _ = releasePage2.wait(timeout: .now() + 5)
        return (403, #"{"error":"channel.list revoked"}"#)
      }
      let call = lock.withLock {
        p1Calls += 1
        if p1Calls == 2 { refresh2Arrived = true }
        return p1Calls
      }
      if call == 2 {
        _ = releaseRefresh2.wait(timeout: .now() + 5)
      }
      return (200, page1WithP2)
    }
    defer {
      releasePage2.signal()
      releaseRefresh2.signal()
      stub.shutdownAndClose()
    }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }

    let activeStore = KithwireChannelListStore(
      client: client, status: "active", refreshDebounce: 0, autoLoad: false)
    let siblingStore = KithwireChannelListStore(
      client: client, status: "archived", refreshDebounce: 0, autoLoad: false)
    defer {
      activeStore.close()
      siblingStore.close()
    }

    await activeStore.refresh()
    await siblingStore.refresh()
    XCTAssertEqual(activeStore.channels.map(\.id), [channelA])
    XCTAssertEqual(siblingStore.channels.map(\.id), [channelB])
    XCTAssertTrue(activeStore.hasMore)

    // Start loadMore (p2), then supersede it with a same-identity refresh().
    let loadMoreTask = Task { await activeStore.loadMore() }
    try await awaitCondition("p2 loadMore in flight") {
      lock.withLock { page2Arrived }
    }

    let refreshTask = Task { await activeStore.refresh() }
    try await awaitCondition("superseding refresh in flight") {
      lock.withLock { refresh2Arrived }
    }

    // Superseded loadMore fails with 403 -> must clear BOTH stores and invalidate refreshTask.
    releasePage2.signal()
    await loadMoreTask.value

    XCTAssertTrue(activeStore.channels.isEmpty)
    XCTAssertFalse(activeStore.hasMore)
    XCTAssertEqual((activeStore.error as? KithwireError)?.code, 4003)
    XCTAssertTrue(siblingStore.channels.isEmpty)
    XCTAssertEqual(siblingStore.unreadSummary, .zero)
    XCTAssertEqual((siblingStore.error as? KithwireError)?.code, 4003)

    // Now release the superseded-refresh's 200 response: it MUST NOT repopulate activeStore.
    releaseRefresh2.signal()
    await refreshTask.value

    XCTAssertTrue(activeStore.channels.isEmpty)
    XCTAssertFalse(activeStore.hasMore)
    XCTAssertEqual((activeStore.error as? KithwireError)?.code, 4003)
  }

  @MainActor func testOutOfOrderReplayAndDelayedOlderLiveMessageHighWaterBoundary() async throws {
    let lock = NSLock()
    var listCalls = 0
    var refresh2Arrived = false
    let releaseRefresh2 = DispatchSemaphore(value: 0)

    let basePage20 = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 20, lastMessageContent: "base 20", lastReadMsgId: 20,
        unreadCount: 0))],"next_cursor":null}
      """
    let restPage22 = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:05:00.000Z",
        lastMessageId: 22, lastMessageContent: "msg 22", lastReadMsgId: 20,
        unreadCount: 2))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":1,"unread_messages":2,"capped":false}"#)
      }
      let call = lock.withLock {
        listCalls += 1
        if listCalls == 2 { refresh2Arrived = true }
        return listCalls
      }
      if call == 1 { return (200, basePage20) }
      if call == 2 {
        _ = releaseRefresh2.wait(timeout: .now() + 5)
        return (200, basePage20)
      }
      return (200, restPage22)
    }
    defer {
      releaseRefresh2.signal()
      stub.shutdownAndClose()
    }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 20)
    XCTAssertEqual(store.channels.first?.unreadCount, 0)

    // Start refresh #2 returning base 20 while live messages arrive out of order: 22 then 21.
    let refreshTask = Task { await store.refresh() }
    try await awaitCondition("refresh #2 in flight") {
      lock.withLock { refresh2Arrived }
    }

    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(22),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("msg 22"),
        "metadata": .object([:]),
        "client_msg_id": .string("77777777-7777-4777-8777-777777777722"),
        "created_at": .string("2026-09-19T00:05:00.000Z"),
        "msg_type": .string("text"),
      ]))
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(21),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("msg 21"),
        "metadata": .object([:]),
        "client_msg_id": .string("77777777-7777-4777-8777-777777777721"),
        "created_at": .string("2026-09-19T00:04:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("live 22 and 21 applied") {
      store.channels.first?.lastMessage?.id == 22 && store.channels.first?.unreadCount == 2
    }

    // Release base 20: out-of-order replay (22 then 21 over base 20) MUST produce unread 2.
    releaseRefresh2.signal()
    await refreshTask.value
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 22)
    XCTAssertEqual(store.channels.first?.unreadCount, 2)

    // Now test part 2 on a fresh store: REST returns msg 22 / unread 2, then delayed live 21 arrives.
    let store2 = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store2.close() }
    await store2.refresh()
    XCTAssertEqual(store2.channels.first?.lastMessage?.id, 22)
    XCTAssertEqual(store2.channels.first?.unreadCount, 2)

    let callsBeforeDelayed = lock.withLock { listCalls }
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(21),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("delayed 21"),
        "metadata": .object([:]),
        "client_msg_id": .string("77777777-7777-4777-8777-777777777799"),
        "created_at": .string("2026-09-19T00:04:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("delayed older live msg triggered silent reconciliation") {
      lock.withLock { listCalls > callsBeforeDelayed }
    }
    // Must never double-count 2 -> 3.
    XCTAssertEqual(store2.channels.first?.lastMessage?.id, 22)
    XCTAssertEqual(store2.channels.first?.unreadCount, 2)
  }

  @MainActor func testChannelMovingAcrossPageBoundariesDuringRefreshIsRescued() async throws {
    let lock = NSLock()
    var listCalls = 0
    var refresh2Arrived = false
    var followUpArrived = false
    let releaseRefresh2 = DispatchSemaphore(value: 0)
    let releaseFollowUp = DispatchSemaphore(value: 0)

    let initP1 = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, unreadCount: 0))],"next_cursor":"p2"}
      """
    let initP2 = """
      {"channels":[\(wireSummaryJSON(
        id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:01:00.000Z",
        lastMessageId: 5, unreadCount: 0))],"next_cursor":null}
      """
    // Refresh #2 only returns page 1 (channelA) because resetWindow = true; channelB isn't in it.
    let staleP1Only = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, unreadCount: 0))],"next_cursor":"p2"}
      """
    // Follow-up refresh sees channelB bumped to page 1.
    let reconciledP1 = """
      {"channels":[\(wireSummaryJSON(
        id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:06:00.000Z",
        lastMessageId: 25, lastMessageContent: "Bumped to page 1", unreadCount: 1)),\
      \(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, unreadCount: 0))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":1,"unread_messages":1,"capped":false}"#)
      }
      if request.url?.query?.contains("cursor=p2") == true {
        return (200, initP2)
      }
      let call = lock.withLock {
        listCalls += 1
        if listCalls == 2 { refresh2Arrived = true }
        if listCalls == 3 { followUpArrived = true }
        return listCalls
      }
      if call == 1 { return (200, initP1) }
      if call == 2 {
        _ = releaseRefresh2.wait(timeout: .now() + 5)
        return (200, staleP1Only)
      }
      _ = releaseFollowUp.wait(timeout: .now() + 5)
      return (200, reconciledP1)
    }
    defer {
      releaseRefresh2.signal()
      releaseFollowUp.signal()
      stub.shutdownAndClose()
    }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    await store.loadMore()
    XCTAssertEqual(store.channels.map(\.id), [channelA, channelB])

    // Start refresh #2 (page 1 only). While in flight, channelB receives live message 25.
    let refreshTask = Task { await store.refresh() }
    try await awaitCondition("refresh #2 in flight") {
      lock.withLock { refresh2Arrived }
    }

    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(25),
        "channel_id": .string(channelB),
        "sender_id": .string("bob"),
        "content": .string("Bumped to page 1"),
        "metadata": .object([:]),
        "client_msg_id": .string("88888888-8888-4888-8888-888888888825"),
        "created_at": .string("2026-09-19T00:06:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("channelB bumped live") {
      store.channels.first?.id == self.channelB && store.channels.first?.lastMessage?.id == 25
    }

    // Release stale page 1: channelB MUST be rescued (not dropped) and trigger follow-up refresh.
    releaseRefresh2.signal()
    await refreshTask.value
    XCTAssertEqual(store.channels.map(\.id), [channelB, channelA])
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 25)
    XCTAssertEqual(store.channels.first?.unreadCount, 1)

    try await awaitCondition("follow-up refresh triggered after rescue") {
      lock.withLock { followUpArrived }
    }
    releaseFollowUp.signal()
    try await awaitCondition("reconciled cursor settled") {
      !store.hasMore && store.channels.map(\.id) == [self.channelB, self.channelA]
    }
  }

  @MainActor func testVisibilityChangingMessageUpdatedReconcilesPreviewAndUnread() async throws {
    let lock = NSLock()
    var listCalls = 0
    var unreadCalls = 0

    let initialPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 20, lastMessageContent: "Initially public", unreadCount: 1))],"next_cursor":null}
      """
    let reconciledPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:01:00.000Z",
        lastMessageId: 19, lastMessageContent: "Previous visible", unreadCount: 0))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        let count = lock.withLock {
          unreadCalls += 1
          return unreadCalls
        }
        return count == 1
          ? (200, #"{"unread_channels":1,"unread_messages":1,"capped":false}"#)
          : (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      let call = lock.withLock {
        listCalls += 1
        return listCalls
      }
      return (200, call == 1 ? initialPage : reconciledPage)
    }
    defer { stub.shutdownAndClose() }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 20)
    XCTAssertEqual(store.unreadSummary.unreadMessages, 1)

    // Edit hides msg 20 from alice via metadata.visible_to -> triggers silent + unread refresh.
    log.last.deliver(
      .object([
        "type": .string("message.updated"),
        "id": .integer(20),
        "channel_id": .string(channelA),
        "content": .string("Now private to bob"),
        "metadata": .object(["visible_to": .array([.string("bob")])]),
        "updated_at": .string("2026-09-19T00:03:00.000Z"),
      ]))
    try await awaitCondition("reconciled previous visible preview and unread summary") {
      store.channels.first?.lastMessage?.id == 19
        && store.channels.first?.unreadCount == 0
        && store.unreadSummary.unreadMessages == 0
    }
    XCTAssertEqual(store.channels.first?.lastMessage?.content, "Previous visible")
  }

  @MainActor func test205DeletionTombstonesPinnedDuringInFlightRest() async throws {
    let lock = NSLock()
    var listCalls = 0
    var refresh2Arrived = false
    var followUpArrived = false
    let releaseRefresh2 = DispatchSemaphore(value: 0)
    let releaseFollowUp = DispatchSemaphore(value: 0)

    let laggedPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 20, lastMessageContent: "Must stay scrubbed", unreadCount: 1))],"next_cursor":null}
      """
    let reconciledPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:01:00.000Z",
        lastMessageId: 19, lastMessageContent: "Earlier msg", unreadCount: 0))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      let call = lock.withLock {
        listCalls += 1
        if listCalls == 2 { refresh2Arrived = true }
        if listCalls == 3 { followUpArrived = true }
        return listCalls
      }
      if call == 1 { return (200, laggedPage) }
      if call == 2 {
        _ = releaseRefresh2.wait(timeout: .now() + 5)
        return (200, laggedPage)
      }
      _ = releaseFollowUp.wait(timeout: .now() + 5)
      return (200, reconciledPage)
    }
    defer {
      releaseRefresh2.signal()
      releaseFollowUp.signal()
      stub.shutdownAndClose()
    }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.first?.lastMessage?.content, "Must stay scrubbed")

    // Start refresh #2 (returning lagged msg 20).
    let refreshTask = Task { await store.refresh() }
    try await awaitCondition("refresh #2 in flight") {
      lock.withLock { refresh2Arrived }
    }

    // Delete msg 20, then flood 205 more deletion tombstones (21..225) while REST is in flight.
    log.last.deliver(
      .object([
        "type": .string("message.deleted"),
        "id": .integer(20),
        "channel_id": .string(channelA),
      ]))
    for extraId: Int64 in 21...225 {
      log.last.deliver(
        .object([
          "type": .string("message.deleted"),
          "id": .integer(extraId),
          "channel_id": .string(channelA),
        ]))
    }
    try await awaitCondition("msg 20 marked deleted locally") {
      store.channels.first?.lastMessage?.isDeleted == true
    }

    // Release lagged refresh #2: msg 20 tombstone must STILL be pinned and scrub the response!
    releaseRefresh2.signal()
    await refreshTask.value
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 20)
    XCTAssertEqual(store.channels.first?.lastMessage?.isDeleted, true)
    XCTAssertEqual(store.channels.first?.lastMessage?.content, "")

    try await awaitCondition("follow-up refresh triggered") {
      lock.withLock { followUpArrived }
    }
    releaseFollowUp.signal()
    try await awaitCondition("converged to earlier message") {
      store.channels.first?.lastMessage?.id == 19
    }
  }

  @MainActor func testRetryAfterBackgroundRefreshFailureCallsRefreshNotLoadMore() async throws {
    let lock = NSLock()
    var mode = "init"
    var seenCursors: [String?] = []

    let page1 = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, unreadCount: 0))],"next_cursor":"p2"}
      """
    let page2 = """
      {"channels":[\(wireSummaryJSON(
        id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:01:00.000Z",
        lastMessageId: 5, unreadCount: 0))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      let url = request.url!
      if url.path.hasSuffix("/channels/unread") {
        return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
      }
      let cursor = URLComponents(url: url, resolvingAgainstBaseURL: false)?
        .queryItems?.first(where: { $0.name == "cursor" })?.value
      let currentMode = lock.withLock {
        seenCursors.append(cursor)
        return mode
      }
      switch currentMode {
      case "failRefresh":
        return (500, #"{"error":"refresh boom"}"#)
      case "failLoadMore":
        if cursor != nil { return (500, #"{"error":"loadMore boom"}"#) }
        return (200, page1)
      default:
        return (200, cursor == "p2" ? page2 : page1)
      }
    }
    defer { stub.shutdownAndClose() }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(store.channels.map(\.id), [channelA])
    XCTAssertTrue(store.hasMore)

    // Trigger a background silent refresh (via message.updated) that fails with 500.
    lock.withLock { mode = "failRefresh" }
    log.last.deliver(
      .object([
        "type": .string("message.updated"),
        "id": .integer(10),
        "channel_id": .string(channelA),
        "content": .string("edited"),
        "metadata": .object([:]),
        "updated_at": .string("2026-09-19T00:03:00.000Z"),
      ]))
    try await awaitCondition("background refresh error surfaced") {
      store.error != nil
    }
    XCTAssertTrue(store.hasMore)

    // Calling retry() after a refresh failure MUST call refresh (cursor == nil), NOT loadMore!
    lock.withLock {
      seenCursors.removeAll()
      mode = "ok"
    }
    await store.retry()
    XCTAssertNil(store.error)
    XCTAssertEqual(lock.withLock { seenCursors }, [nil])
    XCTAssertEqual(store.channels.map(\.id), [channelA])

    // Now fail loadMore() with 500; retry() MUST call loadMore (cursor == "p2")!
    lock.withLock {
      seenCursors.removeAll()
      mode = "failLoadMore"
    }
    await store.loadMore()
    XCTAssertNotNil(store.error)

    lock.withLock {
      seenCursors.removeAll()
      mode = "ok"
    }
    await store.retry()
    XCTAssertNil(store.error)
    XCTAssertEqual(lock.withLock { seenCursors }, ["p2"])
    XCTAssertEqual(store.channels.map(\.id), [channelA, channelB])
    XCTAssertFalse(store.hasMore)
  }

  func testChannelSummaryInitWirePrefersRestTypeOverMsgType() throws {
    let payload = """
      {"id":"\(channelA)","type":"direct","status":"active",\
      "created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z",\
      "last_message":{"id":1,"channel_id":"\(channelA)","sender_id":"bob","type":"text",\
      "msg_type":"file","content":"hello","metadata":{},\
      "client_msg_id":"11111111-1111-4111-8111-111111111111",\
      "created_at":"2026-09-19T00:00:00.000Z","updated_at":"2026-09-19T00:00:00.000Z",\
      "is_deleted":false,"sender":{"userId":"bob","nickname":"Bob"},"attachments":[]}}
      """
    let wire = try JSONValue.parse(Data(payload.utf8))
    XCTAssertThrowsError(try ChannelSummary.decode(wire))
    let summary = ChannelSummary(wire: wire)
    XCTAssertEqual(summary.lastMessage?.type, "text")
  }

  @MainActor func testInitialLoadFullAndPartialReadAndNonLastDeletionReconciliation() async throws {
    // Case 1: Full read arrives while initial load is in flight (channels is empty).
    do {
      let lock = NSLock()
      var listCalls = 0
      var initArrived = false
      let releaseInit = DispatchSemaphore(value: 0)
      let staleInitialPage = """
        {"channels":[\(wireSummaryJSON(
          id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
          lastMessageId: 20, lastMessageContent: "latest", lastReadMsgId: 10,
          unreadCount: 2, unreadCountCapped: true))],"next_cursor":null}
        """
      let stub = try ConcurrentStubHTTP { request in
        if request.url?.path.hasSuffix("/channels/unread") == true {
          return (200, #"{"unread_channels":0,"unread_messages":0,"capped":false}"#)
        }
        lock.withLock {
          listCalls += 1
          if listCalls == 1 { initArrived = true }
        }
        _ = releaseInit.wait(timeout: .now() + 5)
        return (200, staleInitialPage)
      }
      defer {
        releaseInit.signal()
        stub.shutdownAndClose()
      }
      let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
      defer { client.disconnect() }
      let log = ScriptedSocket.install(client)
      try await client.connect(userId: "alice")

      let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
      defer { store.close() }
      var eventSeen = false
      let obs = client.onEvent { if $0.type == "read.updated" { eventSeen = true } }
      defer { client.removeObserver(obs) }

      let initTask = Task { await store.refresh() }
      try await awaitCondition("full-read initial load in flight") {
        lock.withLock { initArrived }
      }
      log.last.deliver(
        .object([
          "type": .string("read.updated"),
          "channel_id": .string(channelA),
          "user_id": .string("alice"),
          "last_read_msg_id": .integer(20),
        ]))
      try await awaitCondition("full-read event processed") { eventSeen }

      releaseInit.signal()
      await initTask.value
      XCTAssertEqual(store.channels.first?.lastReadMsgId, 20)
      XCTAssertEqual(store.channels.first?.unreadCount, 0)
      XCTAssertEqual(store.channels.first?.unreadCountCapped, false)
      XCTAssertEqual(lock.withLock { listCalls }, 1)
    }

    // Case 2: Partial read arrives while initial load is in flight -> triggers follow-up refresh.
    do {
      let lock = NSLock()
      var listCalls = 0
      var initArrived = false
      let releaseInit = DispatchSemaphore(value: 0)
      let staleInitialPage = """
        {"channels":[\(wireSummaryJSON(
          id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
          lastMessageId: 20, lastMessageContent: "latest", lastReadMsgId: 10,
          unreadCount: 3))],"next_cursor":null}
        """
      let reconciledPage = """
        {"channels":[\(wireSummaryJSON(
          id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
          lastMessageId: 20, lastMessageContent: "latest", lastReadMsgId: 15,
          unreadCount: 1))],"next_cursor":null}
        """
      let stub = try ConcurrentStubHTTP { request in
        if request.url?.path.hasSuffix("/channels/unread") == true {
          return (200, #"{"unread_channels":1,"unread_messages":1,"capped":false}"#)
        }
        let call = lock.withLock {
          listCalls += 1
          if listCalls == 1 { initArrived = true }
          return listCalls
        }
        if call == 1 {
          _ = releaseInit.wait(timeout: .now() + 5)
          return (200, staleInitialPage)
        }
        return (200, reconciledPage)
      }
      defer {
        releaseInit.signal()
        stub.shutdownAndClose()
      }
      let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
      defer { client.disconnect() }
      let log = ScriptedSocket.install(client)
      try await client.connect(userId: "alice")

      let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
      defer { store.close() }
      var eventSeen = false
      let obs = client.onEvent { if $0.type == "read.updated" { eventSeen = true } }
      defer { client.removeObserver(obs) }

      let initTask = Task { await store.refresh() }
      try await awaitCondition("partial-read initial load in flight") {
        lock.withLock { initArrived }
      }
      log.last.deliver(
        .object([
          "type": .string("read.updated"),
          "channel_id": .string(channelA),
          "user_id": .string("alice"),
          "last_read_msg_id": .integer(15),
        ]))
      try await awaitCondition("partial-read event processed") { eventSeen }

      releaseInit.signal()
      await initTask.value
      try await awaitCondition("partial read reconciled unreadCount to 1") {
        store.channels.first?.lastReadMsgId == 15 && store.channels.first?.unreadCount == 1
      }
      XCTAssertGreaterThanOrEqual(lock.withLock { listCalls }, 2)
    }

    // Case 3: Non-last unread deletion arrives while initial load is in flight -> follow-up refresh.
    do {
      let lock = NSLock()
      var listCalls = 0
      var initArrived = false
      let releaseInit = DispatchSemaphore(value: 0)
      let staleInitialPage = """
        {"channels":[\(wireSummaryJSON(
          id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
          lastMessageId: 20, lastMessageContent: "latest", lastReadMsgId: 10,
          unreadCount: 3))],"next_cursor":null}
        """
      let reconciledPage = """
        {"channels":[\(wireSummaryJSON(
          id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
          lastMessageId: 20, lastMessageContent: "latest", lastReadMsgId: 10,
          unreadCount: 2))],"next_cursor":null}
        """
      let stub = try ConcurrentStubHTTP { request in
        if request.url?.path.hasSuffix("/channels/unread") == true {
          return (200, #"{"unread_channels":1,"unread_messages":2,"capped":false}"#)
        }
        let call = lock.withLock {
          listCalls += 1
          if listCalls == 1 { initArrived = true }
          return listCalls
        }
        if call == 1 {
          _ = releaseInit.wait(timeout: .now() + 5)
          return (200, staleInitialPage)
        }
        return (200, reconciledPage)
      }
      defer {
        releaseInit.signal()
        stub.shutdownAndClose()
      }
      let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
      defer { client.disconnect() }
      let log = ScriptedSocket.install(client)
      try await client.connect(userId: "alice")

      let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
      defer { store.close() }
      var eventSeen = false
      let obs = client.onEvent { if $0.type == "message.deleted" { eventSeen = true } }
      defer { client.removeObserver(obs) }

      let initTask = Task { await store.refresh() }
      try await awaitCondition("non-last deletion initial load in flight") {
        lock.withLock { initArrived }
      }
      log.last.deliver(
        .object([
          "type": .string("message.deleted"),
          "id": .integer(18),
          "channel_id": .string(channelA),
        ]))
      try await awaitCondition("non-last deletion event processed") { eventSeen }

      releaseInit.signal()
      await initTask.value
      try await awaitCondition("non-last deletion reconciled unreadCount to 2") {
        store.channels.first?.lastMessage?.id == 20 && store.channels.first?.unreadCount == 2
      }
      XCTAssertGreaterThanOrEqual(lock.withLock { listCalls }, 2)
    }
  }

  @MainActor func testPaginationFullAndPartialReadAndNonLastDeletionReconciliation() async throws {
    // Case 4: Full read + partial read arrive while loadMore (page 2) is in flight.
    do {
      let lock = NSLock()
      var stage = 0
      var p2Arrived = false
      let releaseP2 = DispatchSemaphore(value: 0)

      let p1 = """
        {"channels":[\(wireSummaryJSON(
          id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:05:00.000Z",
          lastMessageId: 10, lastReadMsgId: 10, unreadCount: 0))],"next_cursor":"p2"}
        """
      let staleP2 = """
        {"channels":[\(wireSummaryJSON(
          id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:03:00.000Z",
          lastMessageId: 20, lastReadMsgId: 10, unreadCount: 2, unreadCountCapped: true)),\
        \(wireSummaryJSON(
          id: channelC, name: "Gamma", lastActivityAt: "2026-09-19T00:02:00.000Z",
          lastMessageId: 30, lastReadMsgId: 10, unreadCount: 4))],"next_cursor":null}
        """
      let freshP1 = """
        {"channels":[\(wireSummaryJSON(
          id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:05:00.000Z",
          lastMessageId: 10, lastReadMsgId: 10, unreadCount: 0))],"next_cursor":"p2-fresh"}
        """
      let freshP2 = """
        {"channels":[\(wireSummaryJSON(
          id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:03:00.000Z",
          lastMessageId: 20, lastReadMsgId: 20, unreadCount: 0)),\
        \(wireSummaryJSON(
          id: channelC, name: "Gamma", lastActivityAt: "2026-09-19T00:02:00.000Z",
          lastMessageId: 30, lastReadMsgId: 25, unreadCount: 1))],"next_cursor":null}
        """

      let stub = try ConcurrentStubHTTP { request in
        if request.url?.path.hasSuffix("/channels/unread") == true {
          return (200, #"{"unread_channels":1,"unread_messages":1,"capped":false}"#)
        }
        let query = request.url?.query ?? ""
        if query.contains("cursor=p2-fresh") {
          return (200, freshP2)
        }
        if query.contains("cursor=p2") {
          lock.withLock { p2Arrived = true }
          _ = releaseP2.wait(timeout: .now() + 5)
          return (200, staleP2)
        }
        let currentStage = lock.withLock { stage }
        return (200, currentStage == 0 ? p1 : freshP1)
      }
      defer {
        releaseP2.signal()
        stub.shutdownAndClose()
      }
      let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
      defer { client.disconnect() }
      let log = ScriptedSocket.install(client)
      try await client.connect(userId: "alice")

      let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
      defer { store.close() }
      var readsSeen = 0
      let obs = client.onEvent { if $0.type == "read.updated" { readsSeen += 1 } }
      defer { client.removeObserver(obs) }

      await store.refresh()
      XCTAssertEqual(store.channels.map(\.id), [channelA])
      lock.withLock { stage = 1 }

      let loadMoreTask = Task { await store.loadMore() }
      try await awaitCondition("page 2 in flight for read reconciliation") {
        lock.withLock { p2Arrived }
      }
      // Full read on channelB (20) and partial read on channelC (25) while page 2 is in flight.
      log.last.deliver(
        .object([
          "type": .string("read.updated"),
          "channel_id": .string(channelB),
          "user_id": .string("alice"),
          "last_read_msg_id": .integer(20),
        ]))
      log.last.deliver(
        .object([
          "type": .string("read.updated"),
          "channel_id": .string(channelC),
          "user_id": .string("alice"),
          "last_read_msg_id": .integer(25),
        ]))
      try await awaitCondition("page 2 read events processed") { readsSeen == 2 }

      releaseP2.signal()
      await loadMoreTask.value
      // Full read on channelB is immediately 0 upon loadMore commit.
      let chBImmediate = try XCTUnwrap(store.channels.first(where: { $0.id == channelB }))
      XCTAssertEqual(chBImmediate.lastReadMsgId, 20)
      XCTAssertEqual(chBImmediate.unreadCount, 0)
      XCTAssertFalse(chBImmediate.unreadCountCapped)

      // Partial read on channelC triggers follow-up refresh reconciling unreadCount to 1.
      try await awaitCondition("page 2 partial read reconciled") {
        let chC = store.channels.first(where: { $0.id == self.channelC })
        return chC?.lastReadMsgId == 25 && chC?.unreadCount == 1
      }
    }

    // Case 5: Non-last unread deletion arrives while loadMore (page 2) is in flight.
    do {
      let lock = NSLock()
      var stage = 0
      var p2Arrived = false
      let releaseP2 = DispatchSemaphore(value: 0)

      let p1 = """
        {"channels":[\(wireSummaryJSON(
          id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:05:00.000Z",
          lastMessageId: 10, lastReadMsgId: 10, unreadCount: 0))],"next_cursor":"p2"}
        """
      let staleP2 = """
        {"channels":[\(wireSummaryJSON(
          id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:03:00.000Z",
          lastMessageId: 20, lastReadMsgId: 10, unreadCount: 3))],"next_cursor":null}
        """
      let freshP1 = """
        {"channels":[\(wireSummaryJSON(
          id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:05:00.000Z",
          lastMessageId: 10, lastReadMsgId: 10, unreadCount: 0))],"next_cursor":"p2-fresh"}
        """
      let freshP2 = """
        {"channels":[\(wireSummaryJSON(
          id: channelB, name: "Beta", lastActivityAt: "2026-09-19T00:03:00.000Z",
          lastMessageId: 20, lastReadMsgId: 10, unreadCount: 2))],"next_cursor":null}
        """

      let stub = try ConcurrentStubHTTP { request in
        if request.url?.path.hasSuffix("/channels/unread") == true {
          return (200, #"{"unread_channels":1,"unread_messages":2,"capped":false}"#)
        }
        let query = request.url?.query ?? ""
        if query.contains("cursor=p2-fresh") {
          return (200, freshP2)
        }
        if query.contains("cursor=p2") {
          lock.withLock { p2Arrived = true }
          _ = releaseP2.wait(timeout: .now() + 5)
          return (200, staleP2)
        }
        let currentStage = lock.withLock { stage }
        return (200, currentStage == 0 ? p1 : freshP1)
      }
      defer {
        releaseP2.signal()
        stub.shutdownAndClose()
      }
      let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
      defer { client.disconnect() }
      let log = ScriptedSocket.install(client)
      try await client.connect(userId: "alice")

      let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
      defer { store.close() }
      var eventSeen = false
      let obs = client.onEvent { if $0.type == "message.deleted" { eventSeen = true } }
      defer { client.removeObserver(obs) }

      await store.refresh()
      lock.withLock { stage = 1 }

      let loadMoreTask = Task { await store.loadMore() }
      try await awaitCondition("page 2 in flight for non-last deletion") {
        lock.withLock { p2Arrived }
      }
      log.last.deliver(
        .object([
          "type": .string("message.deleted"),
          "id": .integer(17),
          "channel_id": .string(channelB),
        ]))
      try await awaitCondition("page 2 deletion event processed") { eventSeen }

      releaseP2.signal()
      await loadMoreTask.value
      try await awaitCondition("page 2 non-last deletion reconciled unreadCount to 2") {
        let chB = store.channels.first(where: { $0.id == self.channelB })
        return chB?.lastMessage?.id == 20 && chB?.unreadCount == 2
      }
    }
  }

  @MainActor func testCappedUnreadSummaryRefreshesOnOutgoingAndSystemMessages() async throws {
    let lock = NSLock()
    var unreadCalls = 0

    let page = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, lastReadMsgId: 10, unreadCount: 0))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        let call = lock.withLock {
          unreadCalls += 1
          return unreadCalls
        }
        switch call {
        case 1:
          return (200, #"{"unread_channels":10,"unread_messages":42,"capped":true}"#)
        case 2:
          return (200, #"{"unread_channels":11,"unread_messages":45,"capped":true}"#)
        default:
          return (200, #"{"unread_channels":12,"unread_messages":48,"capped":false}"#)
        }
      }
      return (200, page)
    }
    defer { stub.shutdownAndClose() }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    await store.refresh()
    XCTAssertEqual(
      store.unreadSummary, UnreadSummary(unreadChannels: 10, unreadMessages: 42, capped: true))

    // Outgoing message while unreadSummary.capped == true MUST refresh unread summary.
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(11),
        "channel_id": .string(channelA),
        "sender_id": .string("alice"),
        "content": .string("My own message"),
        "metadata": .object([:]),
        "client_msg_id": .string("99999999-9999-4999-8999-999999999911"),
        "created_at": .string("2026-09-19T00:03:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("outgoing message refreshed capped unread summary") {
      store.unreadSummary == UnreadSummary(unreadChannels: 11, unreadMessages: 45, capped: true)
    }

    // System message while unreadSummary.capped == true MUST refresh unread summary.
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(12),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("Channel renamed"),
        "metadata": .object([:]),
        "client_msg_id": .string("99999999-9999-4999-8999-999999999912"),
        "created_at": .string("2026-09-19T00:04:00.000Z"),
        "msg_type": .string("system"),
      ]))
    try await awaitCondition("system message refreshed capped unread summary") {
      store.unreadSummary == UnreadSummary(unreadChannels: 12, unreadMessages: 48, capped: false)
    }
    XCTAssertEqual(lock.withLock { unreadCalls }, 3)
  }

  @MainActor func testDuplicateLiveMessageAfter200InterveningOutgoingMessagesStaysUnreadOne()
    async throws
  {
    let lock = NSLock()
    var listCalls = 0

    let initialPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:01:00.000Z",
        lastMessageId: 10, lastReadMsgId: 10, unreadCount: 0))],"next_cursor":null}
      """
    let reconciledPage = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:10:00.000Z",
        lastMessageId: 211, lastMessageContent: "outgoing 211", lastReadMsgId: 10,
        unreadCount: 1))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        return (200, #"{"unread_channels":1,"unread_messages":1,"capped":false}"#)
      }
      let call = lock.withLock {
        listCalls += 1
        return listCalls
      }
      return (200, call == 1 ? initialPage : reconciledPage)
    }
    defer { stub.shutdownAndClose() }
    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }

    var maxObservedUnread = 0
    store.onChange {
      if let unread = store.channels.first(where: { $0.id == self.channelA })?.unreadCount {
        maxObservedUnread = max(maxObservedUnread, unread)
      }
    }

    await store.refresh()
    XCTAssertEqual(store.channels.first?.unreadCount, 0)

    // 1) Incoming message 11 from bob -> unreadCount becomes 1.
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(11),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("unread msg 11"),
        "metadata": .object([:]),
        "client_msg_id": .string("aaaaaaaa-1111-4111-8111-000000000011"),
        "created_at": .string("2026-09-19T00:02:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("msg 11 sets unreadCount to 1") {
      store.channels.first?.lastMessage?.id == 11 && store.channels.first?.unreadCount == 1
    }

    // 2) 200 intervening outgoing messages (12...211) from alice evict id 11 from seenMsgIds.
    for msgId: Int64 in 12...211 {
      log.last.deliver(
        .object([
          "type": .string("message.new"),
          "id": .integer(msgId),
          "channel_id": .string(channelA),
          "sender_id": .string("alice"),
          "content": .string("outgoing \(msgId)"),
          "metadata": .object([:]),
          "client_msg_id": .string(String(format: "aaaaaaaa-1111-4111-8111-%012lld", msgId)),
          "created_at": .string("2026-09-19T00:05:00.000Z"),
          "msg_type": .string("text"),
        ]))
    }
    try await awaitCondition("outgoing msg 211 applied") {
      store.channels.first?.lastMessage?.id == 211 && store.channels.first?.unreadCount == 1
    }

    // 3) Duplicate live delivery of msg 11 MUST NOT increment unreadCount to 2 (even transiently).
    let callsBeforeDuplicate = lock.withLock { listCalls }
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(11),
        "channel_id": .string(channelA),
        "sender_id": .string("bob"),
        "content": .string("unread msg 11"),
        "metadata": .object([:]),
        "client_msg_id": .string("aaaaaaaa-1111-4111-8111-000000000011"),
        "created_at": .string("2026-09-19T00:02:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("duplicate evicted msg triggered reconciliation") {
      lock.withLock { listCalls > callsBeforeDuplicate }
    }
    XCTAssertEqual(maxObservedUnread, 1)
    XCTAssertEqual(store.channels.first?.lastMessage?.id, 211)
    XCTAssertEqual(store.channels.first?.unreadCount, 1)
  }

  @MainActor func testCancellingInFlightHttpRequestCancelsUnderlyingURLSessionDataTask()
    async throws
  {
    let lock = NSLock()
    var arrived = false
    let release = DispatchSemaphore(value: 0)

    let stub = try ConcurrentStubHTTP { _ in
      lock.withLock { arrived = true }
      _ = release.wait(timeout: .now() + 5)
      return (200, #"{"channels":[],"next_cursor":null}"#)
    }
    defer {
      release.signal()
      stub.shutdownAndClose()
    }

    let http = HttpClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    let requestTask = Task { try await http.listChannels() }

    try await awaitCondition("slow HTTP request reached stub server") {
      lock.withLock { arrived }
    }

    requestTask.cancel()
    do {
      _ = try await requestTask.value
      XCTFail("Expected cancelled HTTP request to throw")
    } catch {
      let isExpectedCancel =
        error is CancellationError || (error as? URLError)?.code == .cancelled
      XCTAssertTrue(isExpectedCancel, "Unexpected error: \(error)")
    }

    // While the stub server is STILL blocked on `release`, the underlying URLSessionDataTask
    // must be cancelled and removed from `session.getAllTasks` promptly!
    var drained = false
    let deadline = Date().addingTimeInterval(2.0)
    while Date() < deadline {
      let activeCount: Int = await withCheckedContinuation { cont in
        stub.session.getAllTasks { tasks in
          cont.resume(returning: tasks.count)
        }
      }
      if activeCount == 0 {
        drained = true
        break
      }
      try await Task.sleep(nanoseconds: 20_000_000)
    }
    XCTAssertTrue(drained, "Expected session.getAllTasks to become empty after task cancellation")
  }

  @MainActor func testOutgoingAndSystemMessagesDuringInFlightUnreadFetchScheduleTrailingRefresh()
    async throws
  {
    let lock = NSLock()
    var unreadCalls = 0
    var firstUnreadArrived = false
    let releaseFirstUnread = DispatchSemaphore(value: 0)

    let page = """
      {"channels":[\(wireSummaryJSON(
        id: channelA, name: "Alpha", lastActivityAt: "2026-09-19T00:02:00.000Z",
        lastMessageId: 10, lastReadMsgId: 10, unreadCount: 0))],"next_cursor":null}
      """

    let stub = try ConcurrentStubHTTP { request in
      if request.url?.path.hasSuffix("/channels/unread") == true {
        let call = lock.withLock {
          unreadCalls += 1
          if unreadCalls == 1 { firstUnreadArrived = true }
          return unreadCalls
        }
        if call == 1 {
          _ = releaseFirstUnread.wait(timeout: .now() + 5)
          return (200, #"{"unread_channels":10,"unread_messages":42,"capped":true}"#)
        }
        return (200, #"{"unread_channels":11,"unread_messages":45,"capped":true}"#)
      }
      return (200, page)
    }
    defer {
      releaseFirstUnread.signal()
      stub.shutdownAndClose()
    }

    let client = KithwireChatClient(baseURL: stub.baseURL, session: stub.session) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")

    let store = KithwireChannelListStore(client: client, refreshDebounce: 0, autoLoad: false)
    defer { store.close() }
    var msgSeen = false
    let obs = client.onEvent { if $0.type == "message.new" { msgSeen = true } }
    defer { client.removeObserver(obs) }

    // Start refresh: /channels resolves immediately (isLoading becomes false) while
    // /channels/unread stays blocked in flight.
    let refreshTask = Task { await store.refresh() }
    try await awaitCondition("channels loaded and unread still in flight") {
      !store.isLoading && !store.channels.isEmpty && lock.withLock { firstUnreadArrived }
    }

    // Deliver an outgoing message while activeUnreadToken != nil (even though isLoading == false).
    log.last.deliver(
      .object([
        "type": .string("message.new"),
        "id": .integer(11),
        "channel_id": .string(channelA),
        "sender_id": .string("alice"),
        "content": .string("outgoing during unread fetch"),
        "metadata": .object([:]),
        "client_msg_id": .string("bbbbbbbb-1111-4111-8111-000000000011"),
        "created_at": .string("2026-09-19T00:03:00.000Z"),
        "msg_type": .string("text"),
      ]))
    try await awaitCondition("outgoing message processed") { msgSeen }

    releaseFirstUnread.signal()
    await refreshTask.value

    try await awaitCondition("trailing unread refresh reconciled to 45") {
      lock.withLock { unreadCalls >= 2 } && store.unreadSummary.unreadMessages == 45
    }
    XCTAssertEqual(store.unreadSummary.unreadMessages, 45)
  }
}
