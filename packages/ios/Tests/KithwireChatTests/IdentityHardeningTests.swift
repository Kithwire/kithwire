import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// Review findings on #100: what one identity stored, loaded or started must never be kept,
/// attributed or delivered as another's, and storage the SDK reads back must not trap it.
final class IdentityHardeningTests: XCTestCase {
  private let channel = "aaaaaaaa-0000-4000-8000-000000000001"
  private let now: Int64 = 1_791_158_400_000

  @MainActor private func client(
    _ storage: CacheStorage = MemoryStorage(), session: URLSession = .shared
  ) -> KithwireChatClient {
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage, session: session
    ) { "token" }
    client.now = { [now] in now }
    client.transport.newBackoff = { Backoff(base: 60, unit: { 1 }) }
    return client
  }

  private func temporaryDirectory() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  }

  // MARK: 1. Bounded file names

  @MainActor func testASendStoredUnderTheLongestIdentitySurvivesARestartOfTheFileStorage()
    async throws
  {
    let dir = temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let scope = KithwireKeys.storageScope(
      gatewayURL: "https://chat.example.com/chat/v1", applicationId: "a\"b",
      userId: String(repeating: "u", count: 240))
    let frame = sendFrame("survives", channel: channel)
    let first = OfflineQueue(
      storage: try FileCacheStorage(directory: dir), now: { self.now }, lifetime: { 86_400_000 },
      reportError: { XCTFail("\($0)") })
    first.open(scope)
    try first.enqueue(frame)
    let storage = try FileCacheStorage(directory: dir)
    let key = KithwireKeys.queueKeyPrefix(scope) + KithwireKeys.sendKey(frame)
    XCTAssertGreaterThan(key.utf8.count, 255)
    XCTAssertEqual(try storage.getAllKeys(), [key])
    let next = OfflineQueue(
      storage: storage, now: { self.now }, lifetime: { 86_400_000 },
      reportError: { XCTFail("\($0)") })
    next.open(scope)
    XCTAssertEqual(next.frames, [frame])
  }

  func testTheFileStorageKeepsKeysApartByTheirBytes() throws {
    let dir = temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let storage = try FileCacheStorage(directory: dir)
    let composed = "kithwire_x_\u{E9}"
    let decomposed = "kithwire_x_e\u{301}"
    try storage.setItem(composed, Data("one".utf8))
    try storage.setItem(decomposed, Data("two".utf8))
    XCTAssertEqual(try storage.getItem(composed), Data("one".utf8))
    XCTAssertEqual(try storage.getItem(decomposed), Data("two".utf8))
    XCTAssertEqual(Set(try storage.getAllKeys().map { Array($0.utf8) }).count, 2)
    try storage.removeItem(composed)
    XCTAssertNil(try storage.getItem(composed))
    XCTAssertEqual(try storage.getAllKeys().map { Array($0.utf8) }, [Array(decomposed.utf8)])
  }

  // MARK: 2. Byte-exact identities

  @MainActor func testAUserIdThatDiffersOnlyInNormalizationIsAnotherIdentity() async throws {
    let dir = temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let storage = try FileCacheStorage(directory: dir)
    let composed = "jos\u{E9}"
    let decomposed = "jose\u{301}"
    let scope = { (user: String) in
      KithwireKeys.storageScope(
        gatewayURL: "https://example.invalid", applicationId: nil, userId: user)
    }
    // An earlier run of the composed spelling left a send unanswered.
    try storeSends(
      storage, scope: scope(composed), at: now, [sendFrame("composed's", channel: channel)])
    let client = client(storage)
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    var resets: [String] = []
    _ = client.onEvent { if $0.type == "identity.reset" { resets.append($0.payload.string) } }
    try await client.connect(userId: composed)
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["composed's"])
    let first = log.last
    try await client.connect(userId: decomposed)
    XCTAssertEqual(resets, ["switched"])
    XCTAssertTrue(first.closed)
    XCTAssertTrue(client.queuedFrames.isEmpty)
    XCTAssertEqual(storedContents(storage), ["composed's"])
    let meta = try JSONValue.parse(try XCTUnwrap(storage.getItem("kithwire_meta")))
    XCTAssertEqual(
      Array(meta["scope"].string.utf8),
      Array(scope(decomposed).utf8))
    try clearStoredSends(
      storage, gatewayURL: URL(string: "https://example.invalid")!, applicationId: nil,
      userId: decomposed)
    XCTAssertEqual(storedContents(storage), ["composed's"])
  }

  func testASessionRecordOfAnIdentityThatDiffersOnlyInNormalizationIsDiscarded() throws {
    let storage = MemoryStorage()
    let scope = { (user: String) in
      KithwireKeys.storageScope(gatewayURL: "https://g", applicationId: nil, userId: user)
    }
    try SessionRecord.write(storage, scope: scope("jos\u{E9}"), now: now)
    XCTAssertEqual(
      try SessionRecord.classify(storage, scope: scope("jose\u{301}"), now: now, staleAfter: 60),
      .discard)
    XCTAssertEqual(
      try SessionRecord.classify(storage, scope: scope("jos\u{E9}"), now: now, staleAfter: 60),
      .reusable)
  }

  // MARK: 3. Uploads belong to the identity that started them

  @MainActor private func uploadAcrossASwitch(transferFails: Bool) async throws {
    let session = StubHTTP.session { request in
      request.url!.path.hasSuffix("/uploads")
        ? (200, "{\"upload_url\":\"https://upload.invalid/k\",\"storage_key\":\"k\"}")
        : (201, "{\"id\":\"9\",\"channel_id\":\"\(self.channel)\",\"sender_id\":\"bob\"}")
    }
    defer { session.invalidateAndCancel() }
    let client = client(session: session)
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    var resume: CheckedContinuation<Void, Never>?
    let upload = Task {
      try await client.upload(channel, fileName: "a.png", mimeType: "image/png", size: 3) {
        request in
        await withCheckedContinuation { resume = $0 }
        if transferFails { throw URLError(.networkConnectionLost) }
        return HTTPURLResponse(
          url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
      }
    }
    try await awaitCondition("uploading") { resume != nil }
    try await client.connect(userId: "bob")
    resume?.resume()
    do {
      _ = try await upload.value
      XCTFail("Expected the upload to be superseded")
    } catch { XCTAssertTrue(error is RequestSupersededError, "\(error)") }
    XCTAssertEqual(StubHTTP.requests.map { $0.url!.path }, ["/channels/\(channel)/uploads"])
    XCTAssertTrue(client.messages(channelId: channel).messages.isEmpty)
  }

  @MainActor func testAnUploadWhoseTransferEndsAfterASwitchPostsNothing() async throws {
    try await uploadAcrossASwitch(transferFails: false)
  }

  @MainActor func testAnUploadWhoseTransferFailsAfterASwitchIsSuperseded() async throws {
    try await uploadAcrossASwitch(transferFails: true)
  }

  // MARK: 5. A cache loaded before the first connect

  @MainActor func testACacheLoadedBeforeConnectingAsAnotherUserIsDropped() async throws {
    let storage = MemoryStorage()
    let alice = KithwireKeys.storageScope(
      gatewayURL: "https://example.invalid", applicationId: nil, userId: "alice")
    try SessionRecord.write(storage, scope: alice, now: now)
    var cached = Message(channelId: channel, senderId: "alice", content: "alice's history")
    cached.id = 4
    try MessageCache(storage: storage).save(channel, messages: [cached])
    let client = client(storage)
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    let collection = client.messages(channelId: channel)
    XCTAssertEqual(collection.messages.map(\.content), ["alice's history"])
    _ = client.sendMessage(channelId: channel, content: "bob's draft")
    try await client.connect(userId: "bob")
    XCTAssertEqual(collection.messages.map(\.content), ["bob's draft"])
    XCTAssertEqual(client.messages(channelId: channel).messages.map(\.content), ["bob's draft"])
  }

  // MARK: 6. A send belongs to the session it was made in

  @MainActor func testASendMadeWhileTheNextIdentitySignsInIsNeverQueuedForIt() async throws {
    let storage = MemoryStorage()
    let client = client(storage)
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    var late: PendingMessage?
    _ = client.onEvent { event in
      if event.type == "connection.state", event.payload.string == "disconnected", late == nil {
        late = client.sendMessage(channelId: self.channel, content: "during the switch")
      }
    }
    try await client.connect(userId: "bob")
    let pending = try XCTUnwrap(late)
    do {
      _ = try await pending.task.value
      XCTFail("Expected the send to be refused")
    } catch { XCTAssertTrue(error is RequestSupersededError, "\(error)") }
    await client.replayTask?.value
    XCTAssertFalse(
      log.sockets.flatMap(\.sent).contains { $0["content"].string == "during the switch" })
    XCTAssertEqual(storedSendContents(storage), [])
    XCTAssertFalse(
      client.messages(channelId: channel).messages.contains { $0.content == "during the switch" })
  }

  @MainActor func testAFailedSendOfTheEndedIdentityTouchesNothingOfTheNext() async throws {
    let client = client()
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let id = "44444444-4444-4444-8444-444444444444"
    let alices = client.sendMessage(channelId: channel, content: "alice's", clientMsgId: id)
    try await awaitCondition("alice's send is pending") { client.queuedFrames.count == 1 }
    // Bob's send is made as soon as he is the identity, before Alice's has heard it ended.
    var bobs: PendingMessage?
    _ = client.onEvent { event in
      if event.type == "identity.reset" {
        bobs = client.sendMessage(channelId: self.channel, content: "bob's", clientMsgId: id)
      }
    }
    try await client.connect(userId: "bob")
    let bob = try XCTUnwrap(bobs)
    XCTAssertNotEqual(alices.task, bob.task)
    _ = await alices.task.result
    XCTAssertEqual(
      client.messages(channelId: channel).messages.map(\.sendingStatus), [.pending])
    bob.task.cancel()
  }

  // MARK: 10. Stored numbers at the limits of Int64

  @MainActor func testStoredNumbersNoClockReachesAreUnreadableNotATrap() async throws {
    let storage = MemoryStorage()
    let scope = testScope("alice")
    let frame = sendFrame("at the limit", channel: channel)
    storage.values[KithwireKeys.queueKeyPrefix(scope) + KithwireKeys.sendKey(frame)] =
      try JSONValue
      .object([
        "frame": frame, "addedAt": .integer(1), "expiresAt": .integer(Int64.max),
        "order": .integer(Int64.max), "owner": .string("earlier"),
      ]).data()
    var reported: [String] = []
    let queue = OfflineQueue(
      storage: storage, now: { self.now }, lifetime: { 1_000 },
      reportError: { reported.append(($0 as? KithwireError)?.message ?? "\($0)") })
    queue.open(scope)
    XCTAssertTrue(queue.frames.isEmpty)
    XCTAssertEqual(reported, ["Discarded 1 unreadable offline queue entries"])
    try storage.setItem(
      "kithwire_meta",
      JSONValue.object(["lastSyncTimestamp": .integer(Int64.min), "scope": .string(scope)]).data())
    XCTAssertEqual(
      try SessionRecord.classify(storage, scope: scope, now: Int64.max, staleAfter: 60), .discard)
  }

  // MARK: 11. History of an older generation

  @MainActor func testAPageRequestedBeforeAReconnectOfTheSameUserIsSuperseded() async throws {
    let gate = DispatchSemaphore(value: 0)
    let session = StubHTTP.session { _ in
      gate.wait()
      return (200, "{\"messages\":[],\"has_more\":false}")
    }
    defer { session.invalidateAndCancel() }
    let client = client(session: session)
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let page = Task { try await client.getMessages(self.channel) }
    try await awaitCondition("requested") { !StubHTTP.requests.isEmpty }
    try await client.connect(userId: "alice")
    gate.signal()
    do {
      _ = try await page.value
      XCTFail("Expected the page to be superseded")
    } catch { XCTAssertTrue(error is RequestSupersededError, "\(error)") }
  }

  // MARK: 13. Invalid stored sends

  @MainActor func testInvalidStoredSendsAreDiscardedAndTheValidOnesReplayedAsTheFixtureSays()
    async throws
  {
    let fixtures = try JSONValue.parse(
      Data(contentsOf: Bundle.module.url(forResource: "fixtures", withExtension: "json")!))
    let vector = fixtures["identityStorage"]["invalidThenValidRestore"]
    // The fixture's clock, and the lifetime its stored sends were written with.
    let lifetime = fixtures["identityStorage"]["storedSend"]["lifetimeMs"].int
    let storage = MemoryStorage()
    for entry in vector["entries"].array {
      storage.values[entry["key"].string] = Data(entry["raw"].string.utf8)
    }
    var reported: [String] = []
    let queue = OfflineQueue(
      storage: storage, now: { vector["now"].int }, lifetime: { lifetime }, owner: "next",
      reportError: { reported.append(($0 as? KithwireError)?.message ?? "\($0)") })
    queue.open(vector["scope"].string)
    XCTAssertEqual(queue.frames, vector["frames"].array)
    XCTAssertEqual(reported, vector["reported"].array.map(\.string))
    XCTAssertEqual(
      storage.values.keys.sorted(), vector["remainingKeys"].array.map(\.string).sorted())
    // A send made after the restore is stored with an order a later restart still reads.
    try queue.enqueue(vector["sentAfter"])
    let orders = try storage.values.map { key, raw in
      (key: key, order: try JSONValue.parse(raw)["order"].int)
    }.sorted { $0.order < $1.order }
    XCTAssertEqual(orders.map(\.key), vector["storedOrders"].array.map { $0["key"].string })
    XCTAssertEqual(orders.map(\.order), vector["storedOrders"].array.map { $0["order"].int })
  }

  @MainActor func testNoOrderOutsideTheSafeIntegerRangeIsEverStoredWhileOpening() async throws {
    let storage = OrderRecordingStorage()
    let scope = testScope("alice")
    let stored = sendFrame("stored", channel: channel)
    storage.values[KithwireKeys.queueKeyPrefix(scope) + KithwireKeys.sendKey(stored)] =
      try JSONValue
      .object([
        "frame": stored, "addedAt": .integer(now - 1), "expiresAt": .integer(now + 60_000),
        "order": .integer(9_007_199_254_740_991), "owner": .string("earlier-run"),
      ]).data()
    let queue = OfflineQueue(
      storage: storage, now: { [now] in now }, lifetime: { 60_000 }, reportError: { _ in })
    try queue.enqueue(sendFrame("before the identity", channel: channel))
    queue.open(scope)
    XCTAssertEqual(queue.frames.map { $0["content"].string }, ["stored", "before the identity"])
    XCTAssertFalse(storage.orders.isEmpty)
    XCTAssertEqual(storage.orders.filter { $0 > 9_007_199_254_740_991 || $0 < 0 }, [])
  }

  @MainActor func testASendBeyondTheMetadataNestingLimitIsRefused() async throws {
    let client = client()
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    var nested: JSONObject = [:]
    for _ in 0..<32 { nested = ["next": .object(nested)] }
    let pending = client.sendMessage(channelId: channel, content: "deep", metadata: nested)
    do {
      _ = try await pending.task.value
      XCTFail("Expected the send to be refused")
    } catch { XCTAssertEqual((error as? KithwireError)?.code, 4000, "\(error)") }
    XCTAssertTrue(client.queuedFrames.isEmpty)
  }

  @MainActor func testANewSendTheGatewayWouldRefuseFailsWithoutBeingQueued() async throws {
    let client = client()
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let refused = [
      client.sendMessage(channelId: channel, content: ""),
      client.sendMessage(channelId: channel, content: "photo", type: "file"),
      client.sendMessage(
        channelId: channel, content: "hi", type: "custom",
        customType: String(repeating: "\u{1F600}", count: 65)),
      client.sendMessage(channelId: channel, content: "a\u{0}b"),
      client.sendMessage(channelId: "channel-1", content: "hi"),
    ]
    for pending in refused {
      do {
        _ = try await pending.task.value
        XCTFail("Expected \(pending.localMessage.content) to be refused")
      } catch { XCTAssertEqual((error as? KithwireError)?.code, 4000, "\(error)") }
    }
    XCTAssertTrue(client.queuedFrames.isEmpty)
  }

  // MARK: Re-review 1. Pending sends another identity cached

  @MainActor func testAPendingSendAnotherIdentityCachedIsDroppedWhenTheNextSignsIn() async throws {
    let storage = MemoryStorage()
    try SessionRecord.write(storage, scope: testScope("alice"), now: now)
    var cached = Message(channelId: channel, senderId: "alice", content: "alice's pending")
    cached.sendingStatus = .pending
    try MessageCache(storage: storage).save(channel, messages: [cached])
    let client = client(storage)
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    let collection = client.messages(channelId: channel)
    XCTAssertEqual(collection.messages.map(\.content), ["alice's pending"])
    _ = client.sendMessage(channelId: channel, content: "bob's draft")
    try await client.connect(userId: "bob")
    XCTAssertEqual(collection.messages.map(\.content), ["bob's draft"])
    XCTAssertEqual(collection.messages.map(\.senderId), ["bob"])
  }

  // MARK: Re-review 8. A send overtaken by another identity

  @MainActor func testASendOvertakenByAnotherIdentityIsSupersededNotDisconnected() async throws {
    let client = client()
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let pending = client.sendMessage(channelId: channel, content: "alice's")
    try await client.connect(userId: "bob")
    do {
      _ = try await pending.task.value
      XCTFail("Expected the send to be superseded")
    } catch { XCTAssertTrue(error is RequestSupersededError, "\(error)") }
  }

  @MainActor func testASendEndedByADisconnectOfTheSameIdentityFailsAsDisconnected() async throws {
    let client = client()
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let pending = client.sendMessage(channelId: channel, content: "alice's")
    client.disconnect()
    do {
      _ = try await pending.task.value
      XCTFail("Expected the send to fail")
    } catch { XCTAssertEqual((error as? KithwireError)?.message, "Disconnected", "\(error)") }
  }
}

/// The contents of the sends stored in `storage`, of any identity.
private func storedContents(_ storage: CacheStorage) -> [String] {
  ((try? storage.getAllKeys()) ?? []).filter(KithwireKeys.isQueueEntryKey).compactMap {
    (try? storage.getItem($0)).flatMap { $0 }.flatMap { try? JSONValue.parse($0) }?["frame"][
      "content"
    ].string
  }.sorted()
}

/// A storage that records the order of every queue entry written.
private final class OrderRecordingStorage: CacheStorage {
  var values: [String: Data] = [:]
  var orders: [Int64] = []
  func getItem(_ key: String) throws -> Data? { values[key] }
  func setItem(_ key: String, _ value: Data) throws {
    if KithwireKeys.isQueueEntryKey(key) { orders.append(try JSONValue.parse(value)["order"].int) }
    values[key] = value
  }
  func removeItem(_ key: String) throws { values.removeValue(forKey: key) }
  func getAllKeys() throws -> [String] { Array(values.keys) }
}
