#if canImport(Network)
  import CryptoKit
  import Network
  import XCTest

  @testable import KithwireChat

  // Raw frames keep close codes and reasons exact on the wire for URLSessionWebSocketTask.
  private final class LoopbackSocketServer: @unchecked Sendable {
    private final class ResumeGate: @unchecked Sendable {
      private let lock = NSLock()
      private var resumed = false
      func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if resumed { return false }
        resumed = true
        return true
      }
    }
    private let queue = DispatchQueue(label: "kithwire.tests.loopback-ws")
    private let listener: NWListener
    private var peers: [Int: NWConnection] = [:]
    private var buffers: [Int: Data] = [:]
    private var upgraded: Set<Int> = []
    private var closing: Set<Int> = []
    private var frames: [(Int, JSONValue)] = []
    private var socketPeers: [Int: NWConnection] = [:]
    private var socketIndexByRaw: [Int: Int] = [:]
    private var paths: [String] = []
    var http: ((String) -> JSONValue)?
    var httpStatus: ((String) -> Int)?
    var httpDelay: ((String) -> TimeInterval)?
    var opened: ((LoopbackSocketServer, Int) -> Void)?
    var received: ((LoopbackSocketServer, Int, JSONValue) -> Void)?
    init() throws {
      let parameters = NWParameters.tcp
      parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
      listener = try NWListener(using: parameters)
    }
    func start() async throws -> URL {
      try await withCheckedThrowingContinuation { continuation in
        let gate = ResumeGate()
        listener.stateUpdateHandler = { [weak self] state in
          guard let self else { return }
          if case .ready = state {
            guard gate.claim() else { return }
            continuation.resume(
              returning: URL(string: "http://127.0.0.1:\(self.listener.port!.rawValue)")!)
          } else if case .failed(let error) = state {
            guard gate.claim() else { return }
            continuation.resume(throwing: error)
          }
        }
        listener.newConnectionHandler = { [weak self] connection in
          guard let self else {
            connection.cancel()
            return
          }
          let index = self.peers.count + 1
          self.peers[index] = connection
          self.buffers[index] = Data()
          connection.stateUpdateHandler = { [weak self] state in
            if case .ready = state { self?.read(connection, index) }
          }
          connection.start(queue: self.queue)
        }
        listener.start(queue: queue)
      }
    }
    private func read(_ connection: NWConnection, _ index: Int) {
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) {
        [weak self] data, _, complete, error in
        guard let self else { return }
        if let data {
          self.buffers[index, default: Data()].append(data)
          self.consume(connection, index)
        }
        if !complete && error == nil { self.read(connection, index) }
      }
    }
    private func consume(_ connection: NWConnection, _ index: Int) {
      if !upgraded.contains(index) {
        guard let data = buffers[index], let end = data.range(of: Data("\r\n\r\n".utf8)),
          let headers = String(data: data[..<end.lowerBound], encoding: .utf8)
        else { return }
        guard
          let keyLine = headers.components(separatedBy: "\r\n").first(where: {
            $0.lowercased().hasPrefix("sec-websocket-key:")
          }), let colon = keyLine.firstIndex(of: ":")
        else {
          let path = String(headers.components(separatedBy: "\r\n").first!.split(separator: " ")[1])
          paths.append(path)
          let body = (try? http?(path).data()) ?? Data("{}".utf8)
          let response =
            "HTTP/1.1 \(httpStatus?(path) ?? 200) Fixture\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
          buffers[index] = Data()
          let reply = {
            connection.send(
              content: Data(response.utf8) + body, contentContext: .finalMessage, isComplete: true,
              completion: .contentProcessed { _ in })
          }
          if let delay = httpDelay?(path), delay > 0 {
            queue.asyncAfter(deadline: .now() + delay, execute: reply)
          } else {
            reply()
          }
          return
        }
        let socketIndex = socketPeers.count + 1
        socketPeers[socketIndex] = connection
        socketIndexByRaw[index] = socketIndex
        let key = keyLine[keyLine.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        let digest = Insecure.SHA1.hash(
          data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8))
        let accept = Data(digest).base64EncodedString()
        let response =
          "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\nSec-WebSocket-Protocol: kithwire\r\n\r\n"
        buffers[index] = Data(data[end.upperBound...])
        upgraded.insert(index)
        connection.send(
          content: Data(response.utf8),
          completion: .contentProcessed { [weak self] error in
            guard error == nil, let self else { return }
            self.opened?(self, socketIndex)
          })
      }
      guard let socketIndex = socketIndexByRaw[index] else { return }
      while let data = buffers[index], data.count >= 2 {
        let bytes = [UInt8](data)
        let opcode = bytes[0] & 0x0f
        let masked = bytes[1] & 0x80 != 0
        var length = Int(bytes[1] & 0x7f)
        var offset = 2
        if length == 126 {
          guard bytes.count >= 4 else { return }
          length = Int(bytes[2]) << 8 | Int(bytes[3])
          offset = 4
        } else if length == 127 {
          guard bytes.count >= 10 else { return }
          guard bytes[2..<8].allSatisfy({ $0 == 0 }) else {
            connection.cancel()
            return
          }
          length = Int(bytes[8]) << 8 | Int(bytes[9])
          offset = 10
        }
        let maskOffset = offset
        if masked { offset += 4 }
        guard bytes.count >= offset + length else { return }
        var payload = Array(bytes[offset..<(offset + length)])
        if masked {
          for i in payload.indices { payload[i] ^= bytes[maskOffset + i % 4] }
        }
        buffers[index] = Data(bytes[(offset + length)...])
        if opcode == 8 {
          if !closing.contains(index) { sendFrame(8, Data(payload), to: socketIndex) }
          closing.insert(index)
          connection.send(
            content: nil, contentContext: .finalMessage, isComplete: true,
            completion: .contentProcessed { _ in })
          return
        } else if opcode == 9 {
          sendFrame(10, Data(payload), to: socketIndex)
        } else if [1, 2].contains(opcode), let frame = try? JSONValue.parse(Data(payload)) {
          frames.append((socketIndex, frame))
          received?(self, socketIndex, frame)
        }
      }
    }
    private func sendFrame(_ opcode: UInt8, _ payload: Data, to index: Int) {
      var wire = Data([0x80 | opcode])
      if payload.count < 126 {
        wire.append(UInt8(payload.count))
      } else {
        wire.append(contentsOf: [126, UInt8(payload.count >> 8), UInt8(payload.count & 255)])
      }
      wire.append(payload)
      socketPeers[index]?.send(content: wire, completion: .contentProcessed { _ in })
    }
    func send(_ frame: JSONValue, to index: Int) {
      guard let data = try? frame.data() else { return }
      sendFrame(1, data, to: index)
    }
    func close(_ index: Int, reason: String) {
      queue.async {
        if let raw = self.socketIndexByRaw.first(where: { $0.value == index })?.key {
          self.closing.insert(raw)
        }
        self.sendFrame(8, Data([0x03, 0xf3]) + Data(reason.utf8), to: index)
      }
    }
    var connectionCount: Int { queue.sync { socketPeers.count } }
    var requestPaths: [String] { queue.sync { paths } }
    func sync(_ index: Int, channel: String? = nil) -> JSONValue? {
      queue.sync {
        frames.first {
          $0.0 == index && $0.1["type"].string == "sync.request"
            && (channel == nil
              || $0.1["channels"].array.contains { $0["channel_id"].string == channel })
        }?.1
      }
    }
    func stop() {
      queue.sync {
        listener.cancel()
        for peer in peers.values { peer.cancel() }
      }
    }
  }

  private final class RecoveryStorage: CacheStorage {
    private var values: [String: Data] = [:]
    func getItem(_ key: String) throws -> Data? { values[key] }
    func setItem(_ key: String, _ value: Data) throws { values[key] = value }
    func removeItem(_ key: String) throws { values.removeValue(forKey: key) }
    func getAllKeys() throws -> [String] { Array(values.keys) }
  }

  final class ResyncRecoveryTests: XCTestCase {
    @MainActor private func waitUntil(_ condition: () -> Bool) async throws {
      let deadline = Date().addingTimeInterval(10)
      while !condition() {
        guard Date() < deadline else { throw KithwireError(0, "Controlled socket test timed out") }
        try await Task.sleep(nanoseconds: 10_000_000)
      }
    }
    private func message(_ channel: String, _ id: Int64, _ content: String) -> JSONValue {
      .object([
        "type": .string("message.new"), "channel_id": .string(channel), "id": .integer(id),
        "content": .string(content), "sender_id": .string("fixture-user"),
        "msg_type": .string("text"), "metadata": .object([:]),
        "created_at": .string("2026-10-05T00:00:00Z"),
        "client_msg_id": .string(String(format: "00000000-0000-4000-8000-%012lld", id)),
      ])
    }
    /// The row form REST pages and sync.response carry: `type` is the message type.
    private func row(_ channel: String, _ id: Int64, _ content: String) -> JSONValue {
      var fields = message(channel, id, content).object
      fields["type"] = .string("text")
      return .object(fields)
    }
    @MainActor func testUnseenRecoveryFetchesOnlyLatestPageAndKeepsHintPrivate() async throws {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let tracked = (0..<100).map { _ in UUID().uuidString.lowercased() }
      let server = try LoopbackSocketServer()
      server.opened = { server, index in
        server.send(established(), to: index)
        if index == 1 {
          for channel in tracked { server.send(self.message(channel, 1, "tracked"), to: index) }

        }
      }
      server.http = { _ in
        .object([
          "messages": .array(
            (19901...20000).map { self.message(target, Int64($0), "latest-\($0)") }),
          "has_more": .bool(true),
        ])
      }
      server.received = { server, index, frame in
        if index == 2 && frame["type"].string == "sync.request"
          && frame["channels"].array.contains(where: { $0["channel_id"].string == target })
        {
          server.send(
            .object([
              "type": .string("sync.response"), "channel_id": .string(target),
              "messages": .array([]), "has_more": .bool(false),
            ]), to: index)
        }
      }
      let baseURL = try await server.start()
      defer { server.stop() }
      let storage = RecoveryStorage()
      let client = KithwireChatClient(baseURL: baseURL, storage: storage) {
        "NON_CREDENTIAL_LOOPBACK_MARKER"
      }
      defer { client.disconnect() }
      var events: [ChatEvent] = []
      let observer = client.onEvent { events.append($0) }
      defer { client.removeObserver(observer) }
      try await client.connect(userId: "fixture-user")
      try await waitUntil {
        tracked.allSatisfy { client.messages(channelId: $0).messages.last?.id == 1 }
      }
      server.close(1, reason: "sync:" + target)
      try await waitUntil {
        client.messages(channelId: target).messages.last?.id == 20000
          && server.sync(2, channel: target) != nil
      }
      let sync = try XCTUnwrap(server.sync(2, channel: target))["channels"].array
      XCTAssertEqual(sync.count, 1)
      XCTAssertEqual(sync.first?["channel_id"].string, target)
      XCTAssertEqual(sync.first?["last_msg_id"].int, 20000)
      XCTAssertEqual(client.messages(channelId: target).messages.count, 100)
      XCTAssertEqual(server.requestPaths, ["/channels/\(target)/messages?limit=100"])
      XCTAssertFalse(events.contains { $0.type == "connection.closing" })
      XCTAssertFalse(
        events.contains { $0.type == "message.new" && $0.payload["channel_id"].string == target })
      XCTAssertEqual(try MessageCache(storage: storage).load(target).count, 100)
      XCTAssertEqual(client.connectionState, .connected)
    }
    @MainActor func testKnownRecoveryRefreshesMutationsAndKeepsCatchUpCursorAndPublicShutdown()
      async throws
    {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      server.opened = { server, index in
        server.send(established(), to: index)
        if index == 1 {
          for id in 400...402 {
            server.send(self.message(target, Int64(id), "old-\(id)"), to: index)
          }

        } else {
          server.send(
            .object(["type": .string("connection.closing"), "reason": .string("Server restarting")]
            ),
            to: index)
        }
      }
      server.http = { _ in
        var actioned = self.message(target, 402, "actioned").object
        actioned["metadata"] = .object([
          "_actions": .array([.object(["action": .string("confirm")])])
        ]
        )
        return .object([
          "messages": .array([
            self.message(target, 400, "edited"), .object(actioned),
            self.message(target, 403, "new since cursor"),
          ]), "has_more": .bool(false),
        ])
      }
      server.received = { server, index, frame in
        if index == 2 && frame["type"].string == "sync.request"
          && frame["channels"].array.contains(where: { $0["channel_id"].string == target })
        {
          server.send(
            .object([
              "type": .string("sync.response"), "channel_id": .string(target),
              "messages": .array([self.row(target, 403, "new since cursor")]),
              "has_more": .bool(false),
            ]), to: index)
        }
      }
      let baseURL = try await server.start()
      defer { server.stop() }
      let storage = RecoveryStorage()
      let client = KithwireChatClient(baseURL: baseURL, storage: storage) {
        "NON_CREDENTIAL_LOOPBACK_MARKER"
      }
      defer { client.disconnect() }
      var events: [ChatEvent] = []
      let observer = client.onEvent { events.append($0) }
      defer { client.removeObserver(observer) }
      try await client.connect(userId: "fixture-user")
      try await waitUntil { client.messages(channelId: target).messages.count == 3 }
      server.close(1, reason: "sync:" + target)
      try await waitUntil {
        client.messages(channelId: target).messages.first?.content == "edited"
          && server.sync(2, channel: target) != nil
      }
      let sync = try XCTUnwrap(server.sync(2, channel: target))["channels"].array
      XCTAssertEqual(sync.first?["channel_id"].string, target)
      XCTAssertEqual(sync.first?["last_msg_id"].int, 402)
      XCTAssertEqual(client.messages(channelId: target).messages.map(\.id), [400, 402, 403])
      XCTAssertEqual(
        client.messages(channelId: target).messages.first { $0.id == 402 }?.metadata["_actions"]?
          .array.first?["action"].string, "confirm")
      XCTAssertEqual(server.requestPaths, ["/channels/\(target)/messages?limit=100"])
      XCTAssertEqual(
        events.filter { $0.type == "connection.closing" }.map { $0.payload["reason"].string },
        ["Server restarting"])
      XCTAssertFalse(events.contains { $0.type == "message.new" && $0.payload["id"].int == 403 })
      XCTAssertEqual(try MessageCache(storage: storage).load(target).map(\.id), [400, 402, 403])
    }
    @MainActor func testRecoveryRefreshUsesOfflineBaseWithLiveMutationsDuringActualHttpRequest()
      async throws
    {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      let applied = DispatchSemaphore(value: 0)
      var liveEvents = 0
      func card(_ id: Int64, _ at: String) -> JSONValue {
        .object([
          "type": .string("card.actioned"), "channel_id": .string(target),
          "message_id": .integer(id),
          "user_id": .string("live-user"), "at": .string(at), "action": .string("confirm"),
          "data": .object([:]),
        ])
      }
      server.opened = { server, index in
        server.send(established(), to: index)
        if index == 1 {
          server.send(self.message(target, 400, "revision1"), to: index)
          server.send(self.message(target, 502, "deleted"), to: index)
          server.send(
            .object([
              "type": .string("message.updated"), "channel_id": .string(target),
              "id": .integer(400), "content": .string("pre-request older edit"),
              "metadata": .object(["revision": .integer(1)]), "updated_at": .string("before"),
            ]), to: index)
        }
      }
      server.received = { server, index, frame in
        if index == 2 && frame["type"].string == "sync.request" {
          server.send(
            .object([
              "type": .string("sync.response"), "channel_id": .string(target),
              "messages": .array([]), "has_more": .bool(false),
            ]), to: index)
        }
      }
      server.http = { _ in
        server.send(card(400, "live"), to: 2)
        server.send(
          .object([
            "type": .string("message.updated"), "channel_id": .string(target), "id": .integer(500),
            "content": .string("live edit for uncached row"),
            "metadata": .object(["live": .bool(true)]),
            "updated_at": .string("during"),
          ]), to: 2)
        server.send(card(501, "uncached-live"), to: 2)
        server.send(
          .object([
            "type": .string("message.deleted"), "channel_id": .string(target), "id": .integer(502),
          ]), to: 2)
        _ = applied.wait(timeout: .now() + 3)
        var offline = self.message(target, 400, "revision2").object
        offline["metadata"] = .object([
          "revision": .integer(2),
          "_actions": .array([
            .object([
              "user_id": .string("offline-user"), "at": .string("earlier"),
              "action": .string("confirm"), "data": .object([:]),
            ])
          ]),
        ])
        return .object([
          "messages": .array([
            .object(offline), self.message(target, 500, "stale fetched"),
            self.message(target, 501, "uncached card"), self.message(target, 502, "stale deleted"),
          ]), "has_more": .bool(false),
        ])
      }
      let baseURL = try await server.start()
      let client = KithwireChatClient(baseURL: baseURL) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
      let observing = Task { @MainActor in
        for await event in client.events() {
          if event.type == "card.actioned" || event.type == "message.deleted"
            || (event.type == "message.updated" && event.payload["id"].int == 500)
          {
            liveEvents += 1
            if liveEvents == 4 { applied.signal() }
          }
        }
      }
      defer {
        observing.cancel()
        client.disconnect()
        server.stop()
      }
      try await client.connect(userId: "fixture-user")
      try await waitUntil {
        client.messages(channelId: target).messages.first { $0.id == 400 }?.content
          == "pre-request older edit"
      }
      server.close(1, reason: "sync:" + target)
      try await waitUntil {
        client.messages(channelId: target).messages.first { $0.id == 400 }?.content == "revision2"
      }
      let values = client.messages(channelId: target).messages
      XCTAssertEqual(liveEvents, 4)
      XCTAssertEqual(values.first { $0.id == 400 }?.metadata["revision"]?.int, 2)
      XCTAssertEqual(
        values.first { $0.id == 400 }?.metadata["_actions"]?.array.map { $0["at"].string },
        ["earlier", "live"])
      XCTAssertEqual(values.first { $0.id == 500 }?.content, "live edit for uncached row")
      XCTAssertEqual(
        values.first { $0.id == 501 }?.metadata["_actions"]?.array.first?["at"].string,
        "uncached-live")
      XCTAssertFalse(values.contains { $0.id == 502 })
    }
    @MainActor func testBoundedLatestProviderTimeoutPreservesCacheAndIgnoresLateProviderResult()
      async throws
    {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      server.opened = { server, index in
        server.send(established(), to: index)
        server.send(self.message(target, 1, "saved"), to: index)
      }
      server.http = { _ in
        .object([
          "messages": .array([self.message(target, 999, "stale late page")]),
          "has_more": .bool(false),
        ])
      }
      let baseURL = try await server.start()
      let storage = RecoveryStorage()
      var calls = 0
      var blockedProvider: CheckedContinuation<String, Never>?
      let client = KithwireChatClient(baseURL: baseURL, storage: storage) {
        calls += 1
        if calls == 3 { return await withCheckedContinuation { blockedProvider = $0 } }
        return "NON_CREDENTIAL_LOOPBACK_MARKER"
      }
      client.recoveryRefreshTimeout = 0.05
      client.recoveryRetryDelay = 60
      var events: [ChatEvent] = []
      let observing = Task { @MainActor in
        for await event in client.events() { events.append(event) }
      }
      defer {
        blockedProvider?.resume(returning: "NON_CREDENTIAL_LOOPBACK_MARKER")
        observing.cancel()
        client.disconnect()
        server.stop()
      }
      try await client.connect(userId: "fixture-user")
      try await waitUntil { !client.messages(channelId: target).messages.isEmpty }
      server.close(1, reason: "sync:" + target)
      try await waitUntil {
        calls == 3
          && events.contains {
            $0.type == "error"
              && $0.payload["message"].string == URLError(.timedOut).localizedDescription
          }
      }
      XCTAssertEqual(client.connectionState, .connected)
      XCTAssertEqual(client.messages(channelId: target).messages.first?.content, "saved")
      XCTAssertEqual(try MessageCache(storage: storage).load(target).first?.content, "saved")
      XCTAssertFalse(events.contains { $0.type == "error" && $0.payload["code"].int == 4001 })
      let continuation = blockedProvider
      blockedProvider = nil
      continuation?.resume(returning: "NON_CREDENTIAL_LOOPBACK_MARKER")
      try await Task.sleep(nanoseconds: 100_000_000)
      XCTAssertFalse(client.messages(channelId: target).messages.contains { $0.id == 999 })
    }
    @MainActor func testDelayedSyncPageCannotRepopulateCacheAfterTerminalAuthCleanup() async throws
    {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      server.opened = { server, index in
        server.send(established(), to: index)
      }
      server.received = { server, index, frame in
        if frame["type"].string == "sync.request" {
          server.send(
            .object([
              "type": .string("sync.response"), "channel_id": .string(target),
              "messages": .array([self.row(target, 1, "saved")]), "has_more": .bool(true),
            ]), to: index)
        }
      }
      server.http = { _ in
        .object([
          "messages": .array([self.message(target, 999, "obsolete page")]),
          "has_more": .bool(false),
        ])
      }
      server.httpStatus = { $0 == "/reject" ? 401 : 200 }
      server.httpDelay = { $0 == "/reject" ? 0 : 0.5 }
      let baseURL = try await server.start()
      let storage = RecoveryStorage()
      let client = KithwireChatClient(baseURL: baseURL, storage: storage) {
        "NON_CREDENTIAL_LOOPBACK_MARKER"
      }
      defer {
        client.disconnect()
        server.stop()
      }
      try await client.connect(userId: "fixture-user")
      try await waitUntil { server.requestPaths.contains { $0.contains("after=1") } }
      do {
        _ = try await client.http.request("GET", "reject")
        XCTFail("Expected rejection")
      } catch { XCTAssertEqual((error as? KithwireError)?.code, 4001) }
      try await Task.sleep(nanoseconds: 650_000_000)
      XCTAssertEqual(client.connectionState, .unauthorized)
      XCTAssertFalse(try storage.getAllKeys().contains { $0.hasPrefix("kithwire_") })
      XCTAssertTrue(client.messages(channelId: target).messages.isEmpty)
      XCTAssertTrue(try MessageCache(storage: storage).load(target).isEmpty)
    }
    @MainActor
    func testStableDisconnectedRestWorksButStalePublicRestCannotRepopulateAfterAuthCleanup()
      async throws
    {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      var pages = 0
      server.http = { _ in
        .object(["messages": .array([self.message(target, 1, "saved")]), "has_more": .bool(false)])
      }
      server.httpStatus = { $0 == "/reject" ? 401 : 200 }
      server.httpDelay = { path in
        if path == "/reject" { return 0 }
        pages += 1
        return pages == 2 ? 0.5 : 0
      }
      let baseURL = try await server.start()
      let storage = RecoveryStorage()
      let client = KithwireChatClient(baseURL: baseURL, storage: storage) {
        "NON_CREDENTIAL_LOOPBACK_MARKER"
      }
      defer {
        client.disconnect()
        server.stop()
      }
      let page = try await client.getMessages(target)
      XCTAssertEqual(page.messages.first?.content, "saved")
      let stale = Task { try await client.getMessages(target) }
      try await waitUntil { server.requestPaths.count == 2 }
      do {
        _ = try await client.http.request("GET", "reject")
        XCTFail("Expected rejection")
      } catch {}
      do {
        _ = try await stale.value
        XCTFail("Expected obsolete request to fail")
      } catch {}
      XCTAssertTrue(client.messages(channelId: target).messages.isEmpty)
      XCTAssertTrue(try MessageCache(storage: storage).load(target).isEmpty)
    }
    @MainActor func testCancelledNoncooperativeProviderCannotRejectCurrentAuthentication()
      async throws
    {
      var release: CheckedContinuation<String, Error>?
      var calls = 0
      var callbacks = 0
      let http = HttpClient(baseURL: URL(string: "http://127.0.0.1:1")!) {
        calls += 1
        return try await withCheckedThrowingContinuation { release = $0 }
      }
      http.onUnauthorized = { callbacks += 1 }
      let request = Task { try await http.request("GET", "channels") }
      try await waitUntil { release != nil }
      request.cancel()
      release?.resume(throwing: KithwireError.unauthorized)
      do {
        _ = try await request.value
        XCTFail("Expected cancelled request")
      } catch {}
      XCTAssertEqual(calls, 1)
      XCTAssertEqual(callbacks, 0)
    }
    @MainActor func testAutomaticReconnectMakesOldRestRejectionHarmless() async throws {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      server.opened = { server, index in
        server.send(established(), to: index)
        server.send(self.message(target, 1, "saved"), to: index)
      }
      server.httpStatus = { _ in 401 }
      server.httpDelay = { _ in 2 }
      let baseURL = try await server.start()
      let storage = RecoveryStorage()
      let client = KithwireChatClient(baseURL: baseURL, storage: storage) {
        "NON_CREDENTIAL_LOOPBACK_MARKER"
      }
      var events: [ChatEvent] = []
      let observing = Task { @MainActor in
        for await event in client.events() { events.append(event) }
      }
      defer {
        observing.cancel()
        client.disconnect()
        server.stop()
      }
      try await client.connect(userId: "fixture-user")
      try await waitUntil { !client.messages(channelId: target).messages.isEmpty }
      let old = Task { try await client.getMessages(target) }
      try await waitUntil { !server.requestPaths.isEmpty }
      server.close(1, reason: "Connection reset")
      try await waitUntil { server.connectionCount == 2 && client.connectionState == .connected }
      do {
        _ = try await old.value
        XCTFail("Expected old REST rejection")
      } catch {}
      XCTAssertEqual(server.requestPaths.count, 1)
      XCTAssertEqual(client.connectionState, .connected)
      XCTAssertEqual(try MessageCache(storage: storage).load(target).first?.content, "saved")
      XCTAssertFalse(events.contains { $0.type == "auth.error" })
    }
    @MainActor func testInitialRestBeforeAndDuringFirstBlockedConnectStillLoadsHistory()
      async throws
    {
      for beforeConnect in [true, false] {
        let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let server = try LoopbackSocketServer()
        server.http = { _ in
          .object([
            "messages": .array([self.message(target, 1, "REST history")]), "has_more": .bool(false),
          ])
        }
        server.httpDelay = { _ in 0.25 }
        let baseURL = try await server.start()
        var options = ChatClientOptions()
        options.connectTimeout = 0.15
        let storage = RecoveryStorage()
        let client = KithwireChatClient(baseURL: baseURL, options: options, storage: storage) {
          "NON_CREDENTIAL_LOOPBACK_MARKER"
        }
        var history: Task<MessagePage, Error>?
        if beforeConnect {
          history = Task { try await client.getMessages(target) }
          try await waitUntil { !server.requestPaths.isEmpty }
        }
        let connecting = Task { try await client.connect(userId: "fixture-user") }
        if !beforeConnect {
          try await waitUntil { client.connectionState != .disconnected }
          history = Task { try await client.getMessages(target) }
        }
        do {
          try await connecting.value
          XCTFail("Blocked socket must time out")
        } catch {}
        let page = try await history!.value
        XCTAssertEqual(page.messages.first?.content, "REST history")
        XCTAssertEqual(client.messages(channelId: target).messages.first?.content, "REST history")
        XCTAssertEqual(
          try MessageCache(storage: storage).load(target).first?.content, "REST history")
        client.disconnect()
        server.stop()
      }
    }
    @MainActor func testAppliedRestMutationSucceedsAcrossAutomaticReconnect() async throws {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      server.opened = { server, index in
        server.send(established(), to: index)
      }
      server.http = { _ in
        .object(["id": .string(target), "type": .string("group"), "status": .string("active")])
      }
      server.httpDelay = { _ in 2 }
      let baseURL = try await server.start()
      let client = KithwireChatClient(baseURL: baseURL) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
      defer {
        client.disconnect()
        server.stop()
      }
      try await client.connect(userId: "fixture-user")
      let created = Task { try await client.createChannel(type: "group", participants: []) }
      try await waitUntil { !server.requestPaths.isEmpty }
      server.close(1, reason: "Connection reset")
      try await waitUntil { server.connectionCount == 2 && client.connectionState == .connected }
      let channel = try await created.value
      XCTAssertEqual(channel.id, target)
      XCTAssertEqual(server.requestPaths.count, 1)
    }
    @MainActor func testHealthySocketRetriesFailedUnseenLatestWithoutReplayingOldHistory()
      async throws
    {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      var attempts = 0
      server.opened = { server, index in
        server.send(established(), to: index)
      }
      server.received = { server, index, frame in
        if frame["type"].string == "sync.request"
          && frame["channels"].array.contains(where: { $0["channel_id"].string == target })
        {
          server.send(
            .object([
              "type": .string("sync.response"), "channel_id": .string(target),
              "messages": .array([]),
              "has_more": .bool(false),
            ]), to: index)
        }
      }
      server.http = { _ in
        .object([
          "messages": .array(
            (19901...20000).map { self.message(target, Int64($0), "latest-\($0)") }),
          "has_more": .bool(true),
        ])
      }
      server.httpStatus = { _ in
        attempts += 1
        return attempts == 1 ? 503 : 200
      }
      let baseURL = try await server.start()
      let client = KithwireChatClient(baseURL: baseURL) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
      client.recoveryRetryDelay = 0.02
      defer {
        client.disconnect()
        server.stop()
      }
      try await client.connect(userId: "fixture-user")
      server.close(1, reason: "sync:" + target)
      try await waitUntil { server.sync(2, channel: target) != nil }
      XCTAssertEqual(
        server.sync(2, channel: target)?["channels"].array.first?["last_msg_id"].int, 20000)
      XCTAssertEqual(server.requestPaths.count, 2)
      XCTAssertEqual(server.connectionCount, 2)
      XCTAssertEqual(client.messages(channelId: target).messages.count, 100)
      XCTAssertEqual(client.connectionState, .connected)
    }
    @MainActor
    func testJournalCoalescesDuplicateCardsAndInvalidatesOverflowInsteadOfLosingLiveDeltas() {
      let channel = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let collection = MessageCollection()
      collection.set([Message(wire: message(channel, 400, "live"))])
      var overflow = 0
      let snapshot = collection.beginLatestRefresh { overflow += 1 }
      let card: JSONValue = .object([
        "type": .string("card.actioned"), "message_id": .integer(400),
        "user_id": .string("agent"), "at": .string("same"), "action": .string("confirm"),
        "data": .object([:]),
      ])
      for _ in 0..<2000 { collection.apply(card) }
      XCTAssertFalse(snapshot.invalidated)
      XCTAssertEqual(snapshot.cards[400]?.count, 1)
      for id in 1000..<1256 {
        collection.apply(
          .object([
            "type": .string("message.updated"), "id": .integer(Int64(id)),
            "content": .string("live edit"), "metadata": .object([:]),
          ]))
      }
      XCTAssertTrue(snapshot.invalidated)
      XCTAssertEqual(overflow, 1)
      XCTAssertTrue(snapshot.updates.isEmpty && snapshot.cards.isEmpty)
      for _ in 0..<1000 { collection.apply(card) }
      XCTAssertEqual(overflow, 1)
      collection.reconcileLatest(
        [Message(wire: message(channel, 400, "stale"))], hasMore: false, snapshot: snapshot)
      XCTAssertEqual(collection.messages.first?.content, "live")
      collection.endLatestRefresh(snapshot)
      let fresh = collection.beginLatestRefresh()
      collection.reconcileLatest(
        [Message(wire: message(channel, 400, "fresh"))], hasMore: false, snapshot: fresh)
      collection.endLatestRefresh(fresh)
      XCTAssertEqual(collection.messages.first?.content, "fresh")
    }
    @MainActor func testChangingChannelReconnectsKeepOneNoncooperativeActualRecoveryRequest()
      async throws
    {
      let server = try LoopbackSocketServer()
      server.opened = { server, index in
        server.send(established(), to: index)
      }
      let baseURL = try await server.start()
      var calls = 0
      var release: CheckedContinuation<String, Never>?
      let client = KithwireChatClient(baseURL: baseURL) {
        calls += 1
        if calls == 3 { return await withCheckedContinuation { release = $0 } }
        return "NON_CREDENTIAL_LOOPBACK_MARKER"
      }
      client.recoveryRefreshTimeout = 0.02
      client.recoveryRetryDelay = 0.02
      // Un-jittered reconnect waits keep the reconnecting state observable.
      client.transport.newBackoff = { Backoff(base: 1, unit: { 1 }) }
      defer {
        client.disconnect()
        release?.resume(returning: "NON_CREDENTIAL_LOOPBACK_MARKER")
        server.stop()
      }
      try await client.connect(userId: "fixture-user")
      for index in 1...100 {
        let channel = String(format: "00000000-0000-4000-8000-%012d", index)
        server.close(index, reason: "sync:" + channel)
        try await waitUntil { client.connectionState == .reconnecting }
        client.transport.reconnect()
        try await waitUntil {
          server.connectionCount == index + 1 && client.connectionState == .connected
        }
        if index == 1 { try await waitUntil { release != nil } }
      }
      XCTAssertEqual(calls, 102)
      XCTAssertTrue(server.requestPaths.isEmpty)
      XCTAssertEqual(client.connectionState, .connected)
    }
    @MainActor func testFailedChannelDoesNotStarveNewChannelAndRecoversLaterOnHealthySocket()
      async throws
    {
      let a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
      let b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      server.opened = { server, index in
        server.send(established(), to: index)
      }
      server.received = { server, index, frame in
        for channel in frame["channels"].array {
          server.send(
            .object([
              "type": .string("sync.response"), "channel_id": channel["channel_id"],
              "messages": .array([]), "has_more": .bool(false),
            ]), to: index)
        }
      }
      server.http = { path in
        let channel = path.split(separator: "/")[1].description
        return .object([
          "messages": .array([self.message(channel, channel == a ? 777 : 888, "recovered")]),
          "has_more": .bool(false),
        ])
      }
      var aCanRecover = false
      server.httpStatus = { path in
        let channel = path.split(separator: "/")[1].description
        if channel == a && !aCanRecover { return 503 }
        if channel == b { aCanRecover = true }
        return 200
      }
      let baseURL = try await server.start()
      let client = KithwireChatClient(baseURL: baseURL) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
      client.recoveryRetryDelay = 0.02
      defer {
        client.disconnect()
        server.stop()
      }
      try await client.connect(userId: "fixture-user")
      server.close(1, reason: "sync:" + a)
      try await waitUntil { !server.requestPaths.isEmpty && client.connectionState == .connected }
      server.close(2, reason: "sync:" + b)
      try await waitUntil {
        server.sync(3, channel: b) != nil && client.messages(channelId: a).messages.first?.id == 777
      }
      let paths = server.requestPaths.map { $0.split(separator: "/")[1].description }
      let bIndex = try XCTUnwrap(paths.firstIndex(of: b))
      XCTAssertGreaterThan(bIndex, 0)
      XCTAssertTrue(paths.dropFirst(bIndex + 1).contains(a))
      XCTAssertEqual(client.messages(channelId: a).messages.first?.id, 777)
      XCTAssertEqual(client.messages(channelId: b).messages.first?.id, 888)
      XCTAssertEqual(server.connectionCount, 3)
    }
    @MainActor func testPermanentHttpDenialsRetireRecoveryAndLetNextHintProceed() async throws {
      for status in [403, 404] {
        let a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let server = try LoopbackSocketServer()
        server.opened = { server, index in
          server.send(established(), to: index)
        }
        server.received = { server, index, frame in
          for channel in frame["channels"].array {
            server.send(
              .object([
                "type": .string("sync.response"), "channel_id": channel["channel_id"],
                "messages": .array([]), "has_more": .bool(false),
              ]), to: index)
          }
        }
        server.httpStatus = { $0.contains(a) ? status : 200 }
        server.http = { _ in
          .object([
            "messages": .array([self.message(b, 888, "accessible")]), "has_more": .bool(false),
          ])
        }
        let baseURL = try await server.start()
        let client = KithwireChatClient(baseURL: baseURL) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
        client.recoveryRetryDelay = 0.02
        var events: [ChatEvent] = []
        let observer = client.onEvent { events.append($0) }
        defer {
          client.removeObserver(observer)
          client.disconnect()
          server.stop()
        }
        try await client.connect(userId: "fixture-user")
        server.close(1, reason: "sync:" + a)
        try await waitUntil { !server.requestPaths.isEmpty && client.connectionState == .connected }
        try await Task.sleep(nanoseconds: 180_000_000)
        XCTAssertEqual(
          server.requestPaths.filter { $0.contains(a) }.count, 1,
          "HTTP \(status) must retire inaccessible recovery")
        server.close(2, reason: "sync:" + b)
        try await waitUntil { server.sync(3, channel: b) != nil }
        client.transport.reconnect()
        try await waitUntil { server.connectionCount == 4 && client.connectionState == .connected }
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(server.requestPaths.filter { $0.contains(a) }.count, 1)
        XCTAssertEqual(client.messages(channelId: b).messages.first?.id, 888)
        XCTAssertFalse(
          events.contains {
            $0.type == "auth.error"
              || ($0.type == "error" && $0.payload["message"].string == "HTTP \(status)")
          })
      }
    }
    @MainActor func testExplicitDisconnectClearsFailedRecoveryBeforeSameUserConnect() async throws {
      let a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
      let b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      server.opened = { server, index in
        server.send(established(), to: index)
      }
      server.received = { server, index, frame in
        for channel in frame["channels"].array {
          server.send(
            .object([
              "type": .string("sync.response"), "channel_id": channel["channel_id"],
              "messages": .array([]), "has_more": .bool(false),
            ]), to: index)
        }
      }
      server.httpStatus = { $0.contains(a) ? 503 : 200 }
      server.http = { _ in
        .object([
          "messages": .array([self.message(b, 888, "accessible")]), "has_more": .bool(false),
        ])
      }
      let baseURL = try await server.start()
      let client = KithwireChatClient(baseURL: baseURL) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
      client.recoveryRetryDelay = 10
      defer {
        client.disconnect()
        server.stop()
      }
      try await client.connect(userId: "fixture-user")
      server.close(1, reason: "sync:" + a)
      try await waitUntil { !server.requestPaths.isEmpty && client.connectionState == .connected }
      client.disconnect()
      try await client.connect(userId: "fixture-user")
      try await Task.sleep(nanoseconds: 120_000_000)
      XCTAssertEqual(server.requestPaths.filter { $0.contains(a) }.count, 1)
      server.close(3, reason: "sync:" + b)
      try await waitUntil { server.sync(4, channel: b) != nil }
      XCTAssertEqual(server.requestPaths.filter { $0.contains(a) }.count, 1)
      XCTAssertEqual(server.requestPaths.filter { $0.contains(b) }.count, 1)
    }
    @MainActor func testProviderStatusLookalikesRemainTransientUntilActualHttpRecoverySucceeds()
      async throws
    {
      for code in [4003, 4004] {
        let channel = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let server = try LoopbackSocketServer()
        server.opened = { server, index in
          server.send(established(), to: index)
        }
        server.received = { server, index, frame in
          for cursor in frame["channels"].array {
            server.send(
              .object([
                "type": .string("sync.response"), "channel_id": cursor["channel_id"],
                "messages": .array([]), "has_more": .bool(false),
              ]), to: index)
          }
        }
        server.http = { _ in
          .object([
            "messages": .array([self.message(channel, 888, "recovered")]), "has_more": .bool(false),
          ])
        }
        let baseURL = try await server.start()
        var calls = 0
        let client = KithwireChatClient(baseURL: baseURL) {
          calls += 1
          if calls == 3 { throw KithwireError(code, "Provider status lookalike") }
          return "NON_CREDENTIAL_LOOPBACK_MARKER"
        }
        client.recoveryRetryDelay = 0.02
        defer {
          client.disconnect()
          server.stop()
        }
        try await client.connect(userId: "fixture-user")
        server.close(1, reason: "sync:" + channel)
        try await waitUntil { server.sync(2, channel: channel) != nil }
        XCTAssertEqual(calls, 4)
        XCTAssertEqual(client.messages(channelId: channel).messages.first?.id, 888)
        XCTAssertEqual(client.connectionState, .connected)
      }
    }
    @MainActor func testExplicitDisconnectWhileAlreadyDisconnectedMakesLateRestRejectionHarmless()
      async throws
    {
      let target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let server = try LoopbackSocketServer()
      server.httpStatus = { _ in 401 }
      server.httpDelay = { _ in 0.15 }
      let baseURL = try await server.start()
      let storage = RecoveryStorage()
      try MessageCache(storage: storage).save(
        target, messages: [Message(wire: message(target, 1, "saved"))])
      let client = KithwireChatClient(baseURL: baseURL, storage: storage) {
        "NON_CREDENTIAL_LOOPBACK_MARKER"
      }
      var events: [ChatEvent] = []
      let observing = Task { @MainActor in
        for await event in client.events() { events.append(event) }
      }
      defer {
        observing.cancel()
        client.disconnect()
        server.stop()
      }
      let old = Task { try await client.getMessages(target) }
      try await waitUntil { !server.requestPaths.isEmpty }
      client.disconnect()
      do {
        _ = try await old.value
        XCTFail("Expected old REST rejection")
      } catch {}
      XCTAssertEqual(server.requestPaths.count, 1)
      XCTAssertEqual(client.connectionState, .disconnected)
      XCTAssertEqual(try MessageCache(storage: storage).load(target).first?.content, "saved")
      XCTAssertFalse(events.contains { $0.type == "auth.error" })
    }
    @MainActor func testLatestSnapshotPreservesConcurrentLiveChangesAndPendingMessages() {
      let channel = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let collection = MessageCollection()
      let baseline = (400...402).map { Message(wire: message(channel, Int64($0), "old-\($0)")) }
      collection.set(baseline)
      let snapshot = collection.beginLatestRefresh()
      var live = baseline[0]
      live.content = "newer live edit"
      collection.upsert(live, reconcile: true)
      collection.upsert(Message(wire: message(channel, 404, "new live message")), reconcile: true)
      var pending = Message(channelId: channel, senderId: "fixture-user", content: "pending")
      pending.sendingStatus = .pending
      collection.upsert(pending)
      collection.reconcileLatest(
        [
          Message(wire: message(channel, 400, "stale HTTP edit")),
          Message(wire: message(channel, 402, "refreshed")),
        ], hasMore: false, snapshot: snapshot)
      collection.endLatestRefresh(snapshot)
      XCTAssertEqual(collection.messages.first { $0.id == 400 }?.content, "newer live edit")
      XCTAssertFalse(collection.messages.contains { $0.id == 401 })
      XCTAssertTrue(
        collection.messages.contains { $0.id == 404 && $0.content == "new live message" })
      XCTAssertTrue(
        collection.messages.contains {
          $0.clientMsgId == pending.clientMsgId && $0.sendingStatus == .pending
        })
    }
    @MainActor func testLatestBaseCombinesOnlyCurrentRequestMutationsAndNeverResurrectsDeletedRows()
    {
      let channel = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let collection = MessageCollection()
      collection.set([
        Message(wire: message(channel, 400, "revision1")),
        Message(wire: message(channel, 502, "deleted")),
      ])
      collection.apply(
        .object([
          "type": .string("message.updated"), "id": .integer(400),
          "content": .string("pre-request older edit"),
          "metadata": .object(["revision": .integer(1)]), "updated_at": .string("before"),
        ]))
      let snapshot = collection.beginLatestRefresh()
      func card(_ id: Int64, _ at: String) -> JSONValue {
        .object([
          "type": .string("card.actioned"), "message_id": .integer(id),
          "user_id": .string("live-user"), "at": .string(at), "action": .string("confirm"),
          "data": .object([:]),
        ])
      }
      collection.apply(card(400, "live"))
      collection.apply(
        .object([
          "type": .string("message.updated"), "id": .integer(500),
          "content": .string("live edit for uncached row"),
          "metadata": .object(["live": .bool(true)]), "updated_at": .string("during"),
        ]))
      collection.apply(card(501, "uncached-live"))
      collection.apply(.object(["type": .string("message.deleted"), "id": .integer(502)]))
      var offline = message(channel, 400, "revision2").object
      offline["metadata"] = .object([
        "revision": .integer(2),
        "_actions": .array([
          .object([
            "user_id": .string("offline-user"), "at": .string("earlier"),
            "action": .string("confirm"), "data": .object([:]),
          ])
        ]),
      ])
      collection.reconcileLatest(
        [
          Message(wire: .object(offline)), Message(wire: message(channel, 500, "stale fetched")),
          Message(wire: message(channel, 501, "uncached card")),
          Message(wire: message(channel, 502, "stale deleted")),
        ], hasMore: false, snapshot: snapshot)
      collection.endLatestRefresh(snapshot)
      let merged = collection.messages.first { $0.id == 400 }!
      XCTAssertEqual(merged.content, "revision2")
      XCTAssertEqual(merged.metadata["revision"]?.int, 2)
      XCTAssertEqual(
        merged.metadata["_actions"]?.array.map { $0["at"].string }, ["earlier", "live"])
      XCTAssertEqual(
        collection.messages.first { $0.id == 500 }?.content, "live edit for uncached row")
      XCTAssertEqual(
        collection.messages.first { $0.id == 501 }?.metadata["_actions"]?.array.first?["at"].string,
        "uncached-live")
      XCTAssertFalse(collection.messages.contains { $0.id == 502 })
    }
    @MainActor func testProviderLocalCancellationDuringManualReconnectRecoversActualSocket()
      async throws
    {
      for cancellation: Error in [CancellationError(), URLError(.cancelled)] {
        let server = try LoopbackSocketServer()
        server.opened = { server, index in
          server.send(established(), to: index)
        }
        let baseURL = try await server.start()
        var calls = 0
        let client = KithwireChatClient(baseURL: baseURL) {
          calls += 1
          if calls == 2 { throw cancellation }
          return "non-credential-loopback-fixture"
        }
        do {
          try await client.connect(userId: "fixture-user")
          client.transport.reconnect()
          try await waitUntil {
            server.connectionCount == 2 && client.connectionState == .connected
          }
          XCTAssertEqual(calls, 3)
        } catch {
          client.disconnect()
          server.stop()
          throw error
        }
        client.disconnect()
        server.stop()
      }
    }
    func testOnlyInternalErrorCloseAcceptsCanonicalRecoveryHint() {
      let reason = "sync:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      let data = Data(reason.utf8)
      XCTAssertEqual(recoveryCloseReason(1011, data), reason)
      XCTAssertNil(recoveryCloseReason(1005, data))
      XCTAssertNil(recoveryCloseReason(1001, data))
      XCTAssertNil(recoveryCloseReason(1012, data))
      XCTAssertNil(recoveryCloseReason(1011, Data("Connection setup failed".utf8)))
      XCTAssertNil(recoveryCloseReason(1011, Data("sync:../arbitrary".utf8)))
      XCTAssertNil(recoveryCloseReason(1011, nil))
    }
    func testOnlyCanonicalSyncReasonsAreAccepted() {
      let channel = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      XCTAssertEqual(recoveryChannel("sync:" + channel), channel)
      for reason in [
        "sync:" + channel.uppercased(), "sync:" + channel + "extra", "restart:" + channel,
        "sync:../arbitrary", "sync:{" + channel + "}",
      ] { XCTAssertNil(recoveryChannel(reason)) }
    }
  }
#endif
