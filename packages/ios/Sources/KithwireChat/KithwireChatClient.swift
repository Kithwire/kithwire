import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

@MainActor public final class KithwireChatClient {
  public let http: HttpClient
  public let transport: WebSocketTransport
  public let options: ChatClientOptions
  /// The user `connect` last named; empty before the first `connect` and while the session is
  /// refused for good.
  public private(set) var currentUserId = ""
  /// The Application of the next `connect`'s identity (initially `options.applicationId`); the
  /// identity connected keeps the Application it signed in to.
  public var applicationId: String?
  /// The number of identities ended: it changes together with each `identity.reset` event, once
  /// the client already is the identity that follows.
  public private(set) var identityEpoch: UInt64 = 0
  private struct Identity {
    let userId: String
    /// The identity's `KithwireKeys.storageScope`.
    let scope: String
  }
  /// Set by `connect`, and kept until another identity connects or the session is refused.
  private var identity: Identity?
  /// The session was refused for good; only `connect` leaves this state.
  private var refused = false
  /// Changes with every `connect`, `disconnect` and ended session: a `connect` of an older one
  /// has been overtaken.
  private var connectionGeneration: UInt64 = 0
  /// The transport's state, except that a refused session is unauthorized even when the transport
  /// was not connected (REST refused it): the table keeps a disconnected transport disconnected.
  public private(set) var connectionState: ConnectionState = .disconnected
  private lazy var queue = OfflineQueue(
    storage: storage, now: { [unowned self] in now() },
    lifetime: { [unowned self] in Int64(options.staleThreshold * 1000) },
    reportError: { [unowned self] in report($0) })
  private let storage: CacheStorage?
  private let cache: MessageCache?
  /// Whether the storage's session record names the current identity: until it does (before the
  /// first sign-in, or while a connect has not yet recorded its identity) no row is cached, so
  /// every cached row is the identity's that the record names.
  private var recorded = false
  /// The cache to write: none while `recorded` is false.
  private var ownedCache: MessageCache? { recorded ? cache : nil }
  private var collections: [String: MessageCollection] = [:]
  private var lastSeen: [String: Int64] = [:]
  private var recoveryChannels: [String] = []
  private var recoveryLatestAccepted: Set<String> = []
  private var recoverySyncAccepted: Set<String> = []
  private var recoverySyncCursors: [String: Int64] = [:]
  private var recoveryTasks: [String: Task<Void, Never>] = [:]
  private var syncTasks: [UUID: Task<Void, Never>] = [:]
  /// The sync.response catch-up loops running; tests await them.
  var syncWork: [Task<Void, Never>] { Array(syncTasks.values) }
  /// The cursor each channel's latest sync.request asked from, on this connection.
  private var requestedCursors: [String: Int64] = [:]
  private var recoveryEpoch: UInt64 = 0
  private var historyEpoch: UInt64 = 0
  private var authenticationEpoch: UInt64 { recoveryEpoch &+ historyEpoch }
  /// Whether this identity has been connected: from then on every `connect` and every lost
  /// connection supersedes the history pages in flight. Initial history, loaded before the first
  /// connection, is independent of it.
  private var hasConnectedOnce = false
  private final class LatestRequest {
    var task: Task<Void, Never>?
    var settled = false
  }
  private var pendingLatestRequests: [String: LatestRequest] = [:]
  private var latestOwner: UUID?
  var recoveryRefreshTimeout: TimeInterval = 10
  var recoveryRetryDelay: TimeInterval = 1
  var clock = KithwireClock.system
  /// The sends queued until the gateway answers them, in order.
  var queuedFrames: [JSONValue] { queue.frames }
  /// The sync request and queued-send replay of the latest connection, once sent.
  private(set) var replayTask: Task<Void, Never>?
  /// The last frame written, or being written: every frame waits for the one before, so frames
  /// leave in the order they were handed over (a replay before a send made after it).
  private var sendChain: Task<Void, Never>?
  private var observers: [UUID: (ChatEvent) -> Void] = [:]
  private lazy var pending = PendingAcks(
    timeout: { [unowned self] in options.sendTimeout }, clock: { [unowned self] in clock },
    settled: { [unowned self] frame in
      if frame["type"].string == "message.send" { queue.remove(frame) }
    })
  private let policy = NativePolicy.current
  private let messageRate = SlidingWindow(), streamRate = SlidingWindow()
  private var connectError: Error?
  private var connectionWaiters: [UUID: CheckedContinuation<Void, Error>] = [:]
  private var closed = false
  /// Sends awaiting their outcome, by channel and clientMsgId (the gateway's deduplication key):
  /// a second send to the channel with the id joins the first.
  private var inFlight: [String: PendingMessage] = [:]
  private lazy var cacheWriter = CacheWriter(
    clock: { [unowned self] in clock }, write: { [unowned self] in writeLiveCache($0) })
  public init(
    baseURL: URL, options: ChatClientOptions = .init(), storage: CacheStorage? = nil,
    session: URLSession = .shared, tokenProvider: @escaping () async throws -> String
  ) {
    precondition(
      options.connectTimeout > 0 && options.sendTimeout > 0 && options.maxChannels > 0
        && options.maxMessagesPerChannel > 0)
    self.storage = storage
    self.options = options
    http = HttpClient(baseURL: baseURL, session: session, tokenProvider: tokenProvider)
    transport = WebSocketTransport(http: http)
    applicationId = options.applicationId
    cache = storage.map { MessageCache(storage: $0, options: options) }
    http.authenticationEpoch = { [weak self] in
      await MainActor.run { self?.authenticationEpoch ?? 0 }
    }
    http.onUnauthorizedForEpoch = { [weak self] epoch in
      await MainActor.run {
        guard let self, !Task.isCancelled, self.authenticationEpoch == epoch else { return false }
        self.transport.unauthorized()
        self.terminalAuthFailure()
        return true
      }
    }
    http.identityEpoch = { [weak self] in await MainActor.run { self?.identityEpoch ?? 0 } }
    http.refused = { [weak self] in await MainActor.run { self?.refused ?? false } }
    transport.onServerFrame = { [weak self] in self?.receive($0) }
    transport.onRecoveryHint = { [weak self] channel in
      guard let self else { return }
      if !self.recoveryChannels.contains(channel) { self.recoveryChannels.append(channel) }
      self.recoveryLatestAccepted.remove(channel)
      self.recoverySyncAccepted.remove(channel)
      self.recoveryTasks.removeValue(forKey: channel)?.cancel()
    }
    transport.onFrameError = { [weak self] error in
      self?.emit("error", .object(["message": .string(error.localizedDescription)]))
    }
    transport.onState = { [weak self] in self?.stateChanged($0) }
    transport.onError = { [weak self] error in
      if let e = error as? KithwireError, e.code == 4001 { self?.terminalAuthFailure() }
      self?.connectError = error
      self?.emit("error", .object(["message": .string(error.localizedDescription)]))
    }
  }
  public func connect(userId: String) async throws {
    if closed { throw KithwireError(0, "Client is closed") }
    let next = Identity(
      userId: userId,
      scope: KithwireKeys.storageScope(
        gatewayURL: http.baseURL.absoluteString, applicationId: applicationId, userId: userId))
    let reset = resetBy(next)
    // Until the next identity is the current one, a send (from a listener of what ending this one
    // publishes) belongs to neither: it is refused.
    switching = reset != nil
    if reset == .switched {
      endSession(.identity, KithwireError(0, "Disconnected"))
      // The previous identity's socket must not carry anything sent meanwhile.
      transport.disconnect()
    }
    if currentUserId.isEmpty {
      for collection in collections.values { collection.adoptUnsentSends(userId) }
    }
    // Initial REST history is independent of the first socket connection (as in TS).
    if hasConnectedOnce || reset != nil { historyEpoch &+= 1 }
    let generation = supersedeConnection(RequestSupersededError())
    identity = next
    currentUserId = userId
    // Before the token: a send made while it is on its way is stored at once.
    openPersistence(next.scope)
    if let reset { beginIdentity(reset) }
    connectError = nil
    if connectionState == .connected { return }
    let id = UUID()
    let timeout = Task { [weak self] in
      do {
        try await Task.sleep(
          nanoseconds: UInt64((self?.options.connectTimeout ?? 10) * 1_000_000_000))
      } catch { return }
      guard let self, let waiter = self.connectionWaiters.removeValue(forKey: id) else { return }
      waiter.resume(throwing: self.connectError ?? KithwireError(0, "Connection timed out"))
      if self.connectionWaiters.isEmpty { self.transport.disconnect() }
    }
    defer { timeout.cancel() }
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation {
        (continuation: CheckedContinuation<Void, Error>) in
        if Task.isCancelled {
          continuation.resume(throwing: CancellationError())
          return
        }
        connectionWaiters[id] = continuation
        transport.connect()
      }
    } onCancel: {
      Task { @MainActor [weak self] in
        guard let self else { return }
        self.connectionWaiters.removeValue(forKey: id)?.resume(throwing: CancellationError())
        if self.connectionWaiters.isEmpty { self.transport.disconnect() }
      }
    }
    // connection.established names no attempt: only the current one owns it.
    guard generation == connectionGeneration else { throw RequestSupersededError() }
    recordSession(next.scope)
  }
  private func recordSession(_ scope: String) {
    guard let storage else { return }
    reportFailure {
      try SessionRecord.write(storage, scope: scope, now: now())
      recorded = true
    }
  }
  /// Why connecting as `next` ends what was loaded so far, if it does.
  private func resetBy(_ next: Identity) -> IdentityReset? {
    if refused { return .signedIn }
    if let identity, !KithwireKeys.same(identity.scope, next.scope) { return .switched }
    return nil
  }
  /// Tells subscribers that what they loaded belongs to an identity that ended. Nothing else is
  /// published between the epoch's change and its report, and the client already is the identity
  /// that follows.
  private func beginIdentity(_ reset: IdentityReset) {
    if reset == .signedIn {
      refused = false
      connectionState = .disconnected
      emit("connection.state", .string(ConnectionState.disconnected.rawValue))
    }
    // From here a send is the next identity's.
    switching = false
    identityEpoch &+= 1
    emit("identity.reset", .string(reset.rawValue))
  }
  /// Makes every `connect` still waiting an obsolete one: it fails with `error` and writes nothing.
  /// Returns the new generation.
  private func supersedeConnection(_ error: Error) -> UInt64 {
    let waiters = connectionWaiters.values
    connectionWaiters.removeAll()
    for waiter in waiters { waiter.resume(throwing: error) }
    connectionGeneration &+= 1
    return connectionGeneration
  }
  /// The clock session records are stamped with, in milliseconds.
  var now: () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
  /// Takes over what the identity left in storage: its unanswered sends join the queue, and a
  /// cache another identity or an old session wrote is dropped.
  private func openPersistence(_ scope: String) {
    reportFailure {
      guard let storage else { return }
      let stored = try SessionRecord.classify(
        storage, scope: scope, now: now(), staleAfter: options.staleThreshold)
      // Rows no session record names (an earlier run cached them before any sign-in) are nobody's.
      if try stored == .discard || (stored == .absent && holdsCachedRows(storage)) {
        clearKithwireStorage()
        // A collection loaded before this connect read that cache: only its unsent sends,
        // which were made for this identity, stay.
        cacheWriter.discard()
        lastSeen.removeAll()
        for collection in collections.values {
          collection.set(
            collection.messages.filter { message in
              message.id == 0 && !message.isStream
                && madeHere.contains(
                  Array(
                    KithwireKeys.sendKey(
                      channelId: message.channelId, clientMsgId: message.clientMsgId
                    )
                    .utf8))
            })
        }
      }
      if stored == .reusable { recorded = true }
    }
    queue.open(scope)
  }
  /// Whether `storage` holds anything Kithwire cached besides queued sends.
  private func holdsCachedRows(_ storage: CacheStorage) throws -> Bool {
    try storage.getAllKeys().contains {
      KithwireKeys.starts($0, with: KithwireKeys.prefix) && !KithwireKeys.isQueueEntryKey($0)
    }
  }
  private enum SessionEnd { case disconnect, identity, unauthorized }
  /// Advances whenever a session ends, so a send made before cannot join the next one.
  private var sessionEpoch: UInt64 = 0
  /// True while `connect` ends one identity and has not yet published the next.
  private var switching = false
  /// The send keys (their bytes) of the optimistic messages this client made for the current
  /// identity, or before it was known: of the unsent messages a collection holds, the only ones
  /// that are not another identity's cache.
  private var madeHere: Set<[UInt8]> = []
  /// Fails every unacknowledged send with `error` and gives up the ones this client made; sends
  /// another client of the identity stored stay stored. A disconnect keeps the user's cursors and
  /// cache for their next connection; another identity or a refused session also loses those.
  private func endSession(_ end: SessionEnd, _ error: KithwireError) {
    sessionEpoch &+= 1
    historyEpoch &+= 1
    _ = supersedeConnection(end == .unauthorized ? error : RequestSupersededError())
    cancelRecoveryWork()
    recoveryChannels.removeAll()
    pending.rejectAll(error)
    queue.abandon()
    for collection in collections.values { collection.clearStreams() }
    // A send of the session that ended settles on its own; the next session's send with the same
    // key starts anew instead of joining it.
    inFlight.removeAll()
    if end == .disconnect { return }
    hasConnectedOnce = false
    recorded = false
    cacheWriter.discard()
    lastSeen.removeAll()
    collections.removeAll()
    madeHere.removeAll()
    queue.close()
    clearKithwireStorage()
  }
  /// Removes what Kithwire stored that belongs to no identity (the session record and cached
  /// messages); queued sends stay, each is its sender's. One failing key is reported and the rest
  /// still go.
  private func clearKithwireStorage() {
    reportFailure {
      for key in try storage?.getAllKeys() ?? []
      where KithwireKeys.starts(key, with: KithwireKeys.prefix)
        && !KithwireKeys.isQueueEntryKey(key)
      {
        reportFailure { try storage?.removeItem(key) }
      }
    }
  }
  /// A client discarded while connected stops reconnecting and closes its socket.
  deinit { transport.stopper.stop() }
  /// Disconnects for good: later connects fail. Use a new client to connect again.
  public func close() {
    closed = true
    disconnect()
    for collection in collections.values { collection.clearStreams() }
    observers.removeAll()
  }
  public func disconnect() {
    endSession(.disconnect, KithwireError(0, "Disconnected"))
    transport.disconnect()
  }
  /// The session is refused for good. Once: until someone signs in again, whatever else is
  /// refused (another request, the socket) ends nothing more, and no request reaches the gateway.
  private func terminalAuthFailure() {
    if refused { return }
    endSession(.unauthorized, KithwireError.unauthorized)
    let stateChanged = connectionState != .unauthorized
    refused = true
    identity = nil
    currentUserId = ""
    connectionState = .unauthorized
    identityEpoch &+= 1
    emit("identity.reset", .string(IdentityReset.unauthorized.rawValue))
    if stateChanged {
      emit("connection.state", .string(ConnectionState.unauthorized.rawValue))
    }
    emit(
      "auth.error", .object(["code": .integer(4001), "message": .string("Authentication failed")]))
  }
  public func onEvent(_ handler: @escaping (ChatEvent) -> Void) -> UUID {
    let id = UUID()
    observers[id] = handler
    return id
  }
  public func removeObserver(_ id: UUID) { observers.removeValue(forKey: id) }
  public func events() -> AsyncStream<ChatEvent> {
    AsyncStream { continuation in
      let id = onEvent { continuation.yield($0) }
      continuation.onTermination = { [weak self] _ in
        Task { @MainActor in self?.removeObserver(id) }
      }
    }
  }
  public func messages(channelId: String) -> MessageCollection {
    if let c = collections[channelId] { return c }
    let c = MessageCollection()
    c.set(connectionState == .unauthorized ? [] : (try? cache?.load(channelId)) ?? [])
    collections[channelId] = c
    return c
  }
  public func sendMessage(
    channelId: String, content: String, type: String = "text", metadata: JSONObject = [:],
    customType: String? = nil, clientMsgId: String = UUID().uuidString.lowercased(),
    parentId: Int64? = nil
  ) -> PendingMessage {
    let key = KithwireKeys.sendKey(channelId: channelId, clientMsgId: clientMsgId)
    if let inFlight = inFlight[key] { return inFlight }
    var local = Message(
      channelId: channelId, senderId: currentUserId, content: content, clientMsgId: clientMsgId)
    local.type = type
    local.metadata = metadata
    local.customType = customType
    local.parentId = parentId
    if refused || switching {
      local.sendingStatus = .failed
      let refusal: Error = refused ? KithwireError.unauthorized : RequestSupersededError()
      return PendingMessage(localMessage: local, task: Task { throw refusal })
    }
    local.sendingStatus = .pending
    // The send belongs to the session and identity it is made in: its optimistic message, its
    // durable copy and its failure all stay theirs.
    let collection = messages(channelId: channelId)
    collection.upsert(local, reconcile: true)
    madeHere.insert(Array(key.utf8))
    let message = local
    let session = sessionEpoch
    let identityAtSend = identityEpoch
    let task = Task<Message, Error> {
      do {
        // The send runs later. Another identity overtook it, or a disconnect of its own session
        // already rejected it.
        guard identityAtSend == identityEpoch else { throw RequestSupersededError() }
        guard session == sessionEpoch else { throw KithwireError(0, "Disconnected") }
        var frame: JSONObject = [
          "type": .string("message.send"), "ref": .string(UUID().uuidString),
          "channel_id": .string(channelId), "client_msg_id": .string(clientMsgId),
          "msg_type": .string(type), "content": .string(content), "metadata": .object(metadata),
        ]
        if let customType { frame["custom_type"] = .string(customType) }
        if let parentId { frame["parent_id"] = .integer(parentId) }
        // The rule every restored send is held to: nothing is stored that no run could send.
        try MessageSendLimits.validate(frame: .object(frame))
        try messageRate.take(
          limit: policy.number(.messageRateLimit),
          seconds: Double(policy.number(.messageRateWindowMs)) / 1000)
        let ack = try await request(.object(frame), queueable: true)
        var confirmed = message
        confirmed.id = ack["id"].int
        confirmed.createdAt = ack["created_at"].string
        confirmed.sendingStatus = .sent
        return confirmed
      } catch {
        collection.status(clientMsgId, .failed)
        throw error
      }
    }
    let send = PendingMessage(localMessage: local, task: task)
    inFlight[key] = send
    Task { [weak self] in
      _ = await task.result
      if self?.inFlight[key]?.task == task {
        self?.inFlight.removeValue(forKey: key)
      }
    }
    return send
  }
  public func retry(_ message: Message) -> PendingMessage {
    sendMessage(
      channelId: message.channelId, content: message.content, type: message.type,
      metadata: message.metadata, customType: message.customType, clientMsgId: message.clientMsgId,
      parentId: message.parentId)
  }
  public func listChannels(_ params: ListChannelsParams = .init()) async throws -> ChannelListPage {
    try await http.listChannels(params)
  }
  public func getUnreadSummary(_ params: UnreadSummaryParams = .init()) async throws
    -> UnreadSummary
  {
    try await http.getUnreadSummary(params)
  }
  /// Has new Messages pushed to this device while the User has no open connection
  /// (docs/push-notifications.md). `token` is the app's Firebase registration token
  /// (`Messaging.messaging().token`), not its APNs token. Call it after every sign-in and whenever
  /// Firebase replaces the token: the device then belongs to the signed-in User alone.
  public func registerPushDevice(token: String) async throws {
    _ = try await http.request(
      "POST", "push/devices",
      body: .object(["token": .string(token), "platform": .string("ios")]))
  }
  /// Call it before the User is signed out, while the session still works.
  public func unregisterPushDevice(token: String) async throws {
    _ = try await http.request(
      "POST", "push/devices/unregister", body: .object(["token": .string(token)]))
  }
  public func getChannel(_ id: String) async throws -> Channel {
    try Channel.decode(try await http.request("GET", "channels/\(id)"))
  }
  public func createChannel(type: String, participants: [JSONObject], metadata: JSONObject = [:])
    async throws -> Channel
  {
    try Channel.decode(
      try await http.request(
        "POST", "channels",
        body: .object([
          "type": .string(type), "participants": .array(participants.map(JSONValue.object)),
          "metadata": .object(metadata),
        ])))
  }
  public func updateChannel(_ id: String, values: JSONObject) async throws -> Channel {
    try Channel.decode(try await http.request("PATCH", "channels/\(id)", body: .object(values)))
  }
  public func addParticipant(
    _ channelId: String, userId: String, role: String, metadata: JSONObject = [:]
  ) async throws {
    _ = try await http.request(
      "POST", "channels/\(channelId)/participants",
      body: .object([
        "user_id": .string(userId), "role": .string(role), "metadata": .object(metadata),
      ]))
  }
  public func removeParticipant(_ channelId: String, userId: String) async throws {
    let epoch = identityEpoch
    _ = try await http.request(
      "DELETE", segments: ["channels", channelId, "participants", userId])
    if epoch == identityEpoch && KithwireKeys.same(userId, currentUserId) {
      emit(
        "participant.left",
        .object([
          "type": .string("participant.left"),
          "channel_id": .string(channelId),
          "user_id": .string(userId),
        ]))
    }
  }
  public func getMessages(
    _ channelId: String, before: Int64? = nil, after: Int64? = nil, limit: Int = 50
  ) async throws -> MessagePage {
    let epoch = historyEpoch
    let page = try await fetchMessages(channelId, before: before, after: after, limit: limit)
    try Task.checkCancellation()
    guard epoch == historyEpoch else { throw RequestSupersededError() }
    try commitMessagePage(channelId, page)
    return page
  }
  private func fetchMessages(
    _ channelId: String, before: Int64? = nil, after: Int64? = nil, limit: Int = 50
  ) async throws -> MessagePage {
    var query = [URLQueryItem(name: "limit", value: String(min(100, max(1, limit))))]
    if let before { query.append(.init(name: "before", value: String(before))) }
    if let after { query.append(.init(name: "after", value: String(after))) }
    return try MessagePage(
      wire: try await http.request("GET", "channels/\(channelId)/messages", query: query))
  }
  private func commitMessagePage(_ channelId: String, _ page: MessagePage) throws {
    for m in page.messages {
      messages(channelId: channelId).upsert(m, reconcile: true)
      lastSeen[channelId] = max(lastSeen[channelId] ?? 0, m.id)
    }
    // REST can succeed while the first socket handshake is still blocked. Record the
    // owner before saving the page. Without a user named by connect, keep it in memory.
    if !recorded, let identity { recordSession(identity.scope) }
    try ownedCache?.save(channelId, messages: messages(channelId: channelId).messages)
  }
  public func updateMessage(
    _ channelId: String, id: Int64, content: String, metadata: JSONObject? = nil
  ) async throws -> Message {
    try validate(content: content, metadata: metadata ?? [:])
    var body: JSONObject = ["content": .string(content)]
    if let metadata { body["metadata"] = .object(metadata) }
    let m = Message(
      wire: try await http.request(
        "PATCH", "channels/\(channelId)/messages/\(id)", body: .object(body)))
    messages(channelId: channelId).upsert(m, reconcile: true)
    return m
  }
  public func deleteMessage(_ channelId: String, id: Int64) async throws {
    _ = try await request(
      .object([
        "type": .string("message.delete"), "ref": .string(UUID().uuidString),
        "channel_id": .string(channelId), "message_id": .integer(id),
      ]), queueable: false)
    messages(channelId: channelId).remove(id)
  }
  public func searchMessages(_ channelId: String, query: String) async throws -> [Message] {
    let r = try await http.request(
      "GET", "channels/\(channelId)/messages/search", query: [.init(name: "q", value: query)])
    return try MessagePage(wire: r).messages
  }
  public func getReadReceipts(_ channelId: String) async throws -> JSONValue {
    try await http.request("GET", "channels/\(channelId)/read")
  }
  public func markAsRead(_ channelId: String, id: Int64) {
    fire([
      "type": .string("read.update"), "channel_id": .string(channelId),
      "last_read_msg_id": .integer(id),
    ])
  }
  public func startTyping(_ channelId: String) {
    fire(["type": .string("typing.start"), "channel_id": .string(channelId)])
  }
  public func stopTyping(_ channelId: String) {
    fire(["type": .string("typing.stop"), "channel_id": .string(channelId)])
  }
  public func streamMessage(_ channelId: String, streamId: String, kind: StreamKind, text: String)
    throws
  {
    guard UUID(uuidString: streamId) != nil,
      text.unicodeScalars.count
        <= policy.number(kind == .text ? .streamTextMax : .streamReasoningMax)
    else { throw KithwireError(4000, "Invalid Stream") }
    if kind == .activity && StreamActivity.parse(text) == nil {
      throw KithwireError(4000, "Invalid activity")
    }
    try streamRate.take(
      limit: policy.number(.streamRateLimit),
      seconds: Double(policy.number(.streamRateWindowMs)) / 1000)
    fire([
      "type": .string("stream.update"), "channel_id": .string(channelId),
      "stream_id": .string(streamId), "kind": .string(kind.rawValue), "text": .string(text),
    ])
  }
  public func endStream(_ channelId: String, streamId: String, status: StreamEndStatus) {
    fire([
      "type": .string("stream.end"), "channel_id": .string(channelId),
      "stream_id": .string(streamId), "status": .string(status.rawValue),
    ])
  }
  public func sendCardAction(
    _ channelId: String, messageId: Int64, action: String, data: JSONObject = [:]
  ) async throws {
    // data is measured as the gateway's JSON.stringify writes it.
    guard !action.isEmpty, action.count <= ProtocolLimits.nameMaxLength,
      !MessageSendLimits.holdsNonFiniteNumber(.object(data)),
      JavaScriptJSON.byteCount(.object(data)) <= ProtocolLimits.jsonMaxBytes
    else { throw KithwireError(4000, "Invalid Card Action") }
    _ = try await request(
      .object([
        "type": .string("card.action"), "ref": .string(UUID().uuidString),
        "channel_id": .string(channelId), "message_id": .integer(messageId),
        "action": .string(action), "data": .object(data),
      ]), queueable: false)
  }
  public func upload(_ channelId: String, fileName: String, mimeType: String, bytes: Data)
    async throws -> Message
  {
    try await upload(channelId, fileName: fileName, mimeType: mimeType, size: bytes.count) {
      request in
      try await self.http.session.upload(for: request, from: bytes).1
    }
  }
  /// Streams the file through the configured URLSession without retaining its bytes in memory.
  public func upload(_ channelId: String, fileName: String, mimeType: String, fromFile file: URL)
    async throws -> Message
  {
    let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    return try await upload(channelId, fileName: fileName, mimeType: mimeType, size: size) {
      request in
      try await self.http.session.upload(for: request, fromFile: file).1
    }
  }
  func upload(
    _ channelId: String, fileName: String, mimeType: String, size: Int,
    transfer: (URLRequest) async throws -> URLResponse
  ) async throws -> Message {
    guard policy.uploadExtensions.contains((fileName as NSString).pathExtension.lowercased()),
      fileName.count <= ProtocolLimits.fileNameMaxLength, size > 0,
      size <= policy.number(mimeType.hasPrefix("video/") ? .videoBytes : .fileBytes)
    else { throw KithwireError(4000, "Unsupported file or size") }
    let values: JSONObject = [
      "file_name": .string(fileName), "mime_type": .string(mimeType),
      "file_size": .integer(Int64(size)),
    ]
    // The upload is the identity's that started it: every step is made for it, and none
    // after it ended (whatever the transfer's outcome, the caller hears it was superseded).
    let identity = identityEpoch
    let collection = messages(channelId: channelId)
    let presign = try await http.request(
      "POST", "channels/\(channelId)/uploads", body: .object(values), identity: identity)
    guard let url = URL(string: presign["upload_url"].string) else {
      throw KithwireError(5000, "Invalid upload URL")
    }
    var put = URLRequest(url: url)
    put.httpMethod = "PUT"
    put.setValue(mimeType, forHTTPHeaderField: "Content-Type")
    let response: URLResponse
    do { response = try await transfer(put) } catch {
      guard identity == identityEpoch else { throw RequestSupersededError() }
      throw error
    }
    guard identity == identityEpoch else { throw RequestSupersededError() }
    guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status)
    else { throw KithwireError(5000, "Upload failed") }
    var attachment = values
    attachment["storage_key"] = presign["storage_key"]
    let result = try await http.request(
      "POST", "channels/\(channelId)/messages",
      body: .object([
        "type": .string("file"), "content": .string(fileName),
        "client_msg_id": .string(UUID().uuidString), "attachments": .array([.object(attachment)]),
      ]), identity: identity)
    guard identity == identityEpoch else { throw RequestSupersededError() }
    let message = Message(wire: result)
    collection.upsert(message, reconcile: true)
    return message
  }
  private func validate(content: String, metadata: JSONObject) throws {
    try MessageSendLimits.validate(content: content, metadata: metadata)
  }
  private func fire(_ frame: JSONObject) {
    guard connectionState == .connected else { return }
    write(.object(frame)) { [weak self] in self?.report($0) }
  }
  /// Writes `frame` after every frame handed over before it. Nothing is written once the
  /// connection it was handed to has ended: the next connection replays what must go again.
  private func write(_ frame: JSONValue, failed: @escaping (Error) -> Void) {
    let previous = sendChain
    let epoch = recoveryEpoch
    sendChain = Task { [weak self] in
      await previous?.value
      guard let self, self.recoveryEpoch == epoch else { return }
      do { try await self.transport.send(frame) } catch { failed(error) }
    }
  }
  private func request(_ frame: JSONValue, queueable: Bool) async throws -> JSONValue {
    if refused { throw KithwireError.unauthorized }
    try ProtocolValidation.validate(frame)
    if !queueable && connectionState != .connected { throw KithwireError(0, "Not connected") }
    // Queued until it is answered, so neither a dropped socket nor a restart loses it. A storage
    // that fails is reported and never fails the send.
    if queueable { try queue.enqueue(frame) }
    return try await withCheckedThrowingContinuation { continuation in
      let ref = frame["ref"].string
      pending.add(frame, continuation)
      if connectionState == .connected {
        pending.arm(ref)
        write(frame) { [weak self] error in
          // A queued send that fails here is replayed on the next connection.
          if queueable { self?.report(error) } else { self?.pending.finish(ref, .failure(error)) }
        }
      }
    }
  }
  private func stateChanged(_ state: ConnectionState) {
    // Whatever the socket of a refused session still reports changes nothing.
    if refused { return }
    if state == .unauthorized {
      terminalAuthFailure()
      return
    }
    connectionState = state
    // A page asked for on a connection that has since dropped is not committed (as in TS).
    if hasConnectedOnce && state != .connected { historyEpoch &+= 1 }
    if state == .connected {
      // Unanswered sends go out again before anyone hears of the connection, so a send made from
      // a listener follows them and none is written to one connection twice.
      replay()
      hasConnectedOnce = true
    }
    if state == .connected || state == .disconnected {
      let waiters = connectionWaiters.values
      connectionWaiters.removeAll()
      for waiter in waiters {
        if state == .connected {
          waiter.resume()
        } else {
          waiter.resume(throwing: connectError ?? KithwireError(0, "Disconnected"))
        }
      }
    }
    emit("connection.state", .string(state.rawValue))
    if state != .connected {
      cacheWriter.flush()
      cancelRecoveryWork()
      for c in collections.values { c.clearStreams() }
      pending.connectionLost()
    }
  }
  /// Fails the sends whose lifetime passed, then hands the sync request and every unanswered send
  /// (those made offline, those a dropped socket took, those an earlier run left) to the socket,
  /// in the order they were made.
  private func replay() {
    for frame in queue.takeExpired() {
      pending.finish(frame["ref"].string, .failure(SendExpiredError()))
    }
    let hints = recoveryChannels
    let unseen = Set(hints.filter { (lastSeen[$0] ?? 0) == 0 })
    var channels = lastSeen
    for f in queue.frames {
      channels[f["channel_id"].string] = channels[f["channel_id"].string] ?? 0
    }
    let ordered =
      (hints.filter { !unseen.contains($0) } + channels.keys.filter { !hints.contains($0) })
      .filter { !unseen.contains($0) }.prefix(100)
    for id in ordered where recoveryChannels.contains(id) {
      recoverySyncCursors[id] = channels[id] ?? 0
    }
    for id in hints {
      startRecoveryRefresh(id, knownCursor: unseen.contains(id) ? nil : lastSeen[id])
    }
    let report: (Error) -> Void = { [weak self] in self?.report($0) }
    write(syncRequest(ordered.map { ($0, channels[$0] ?? 0) }), failed: report)
    pending.armAll()
    for frame in queue.flush() { write(frame, failed: report) }
    replayTask = sendChain
  }
  /// Asks for messages after each channel's cursor.
  /// Builds a sync.request and notes the cursor it asks each channel from.
  private func syncRequest(_ cursors: [(channel: String, lastId: Int64)]) -> JSONValue {
    for cursor in cursors { requestedCursors[cursor.channel] = cursor.lastId }
    return .object([
      "type": .string("sync.request"),
      "channels": .array(
        cursors.map {
          .object(["channel_id": .string($0.channel), "last_msg_id": .integer($0.lastId)])
        }),
    ])
  }
  /// Whether work started for the connection at `epoch` may still act.
  private func isLive(_ epoch: UInt64) -> Bool {
    epoch == recoveryEpoch && connectionState == .connected
  }
  private func cancelRecoveryWork() {
    recoveryEpoch &+= 1
    for task in recoveryTasks.values { task.cancel() }
    recoveryTasks.removeAll()
    for task in syncTasks.values { task.cancel() }
    syncTasks.removeAll()
    recoveryLatestAccepted.removeAll()
    recoverySyncAccepted.removeAll()
    recoverySyncCursors.removeAll()
    requestedCursors.removeAll()
  }
  private func finishRecovery(_ channel: String) {
    if recoveryLatestAccepted.contains(channel) && recoverySyncAccepted.contains(channel) {
      retireRecovery(channel)
    }
  }
  private func retireRecovery(_ channel: String) {
    recoveryChannels.removeAll { $0 == channel }
    recoveryLatestAccepted.remove(channel)
    recoverySyncAccepted.remove(channel)
    recoverySyncCursors.removeValue(forKey: channel)
  }
  private func startRecoveryRefresh(_ channel: String, knownCursor: Int64?) {
    let epoch = recoveryEpoch
    recoveryTasks[channel] = Task {
      let owner = UUID()
      var backoff = Backoff(base: recoveryRetryDelay)
      defer {
        if latestOwner == owner { latestOwner = nil }
        if epoch == recoveryEpoch { recoveryTasks.removeValue(forKey: channel) }
      }
      while !Task.isCancelled && epoch == recoveryEpoch && connectionState == .connected {
        // Cancellation is not settlement when a provider ignores it. Keep one actual
        // pending request per client across reconnects, without accumulating waiters.
        while pendingLatestRequests.values.contains(where: { !$0.settled })
          || (latestOwner != nil && latestOwner != owner)
        {
          do { try await Task.sleep(nanoseconds: 100_000_000) } catch { return }
          guard epoch == recoveryEpoch && connectionState == .connected else { return }
        }
        latestOwner = owner
        pendingLatestRequests = pendingLatestRequests.filter { !$0.value.settled }
        let collection = messages(channelId: channel)
        let snapshot = collection.beginLatestRefresh {
          self.pendingLatestRequests[channel]?.task?.cancel()
        }
        do {
          let response = try await recoveryLatestRequest(channel)
          guard !Task.isCancelled && epoch == recoveryEpoch && connectionState == .connected else {
            collection.endLatestRefresh(snapshot)
            return
          }
          guard !snapshot.invalidated else { throw CancellationError() }
          let latest = try MessagePage(wire: response)
          let page = Array(latest.messages.suffix(100))
          collection.reconcileLatest(page, hasMore: latest.hasMore, snapshot: snapshot)
          collection.endLatestRefresh(snapshot)
          try ownedCache?.save(channel, messages: collection.messages)
          recoveryLatestAccepted.insert(channel)
          if knownCursor == nil {
            let cursor = page.map(\.id).max() ?? 0
            lastSeen[channel] = max(lastSeen[channel] ?? 0, cursor)
            recoverySyncCursors[channel] = cursor
            try await transport.send(syncRequest([(channel, cursor)]))
          }
          finishRecovery(channel)
          return
        } catch {
          if !Task.isCancelled && epoch == recoveryEpoch && !snapshot.invalidated {
            if let failure = error as? KithwireError,
              let status = failure.httpStatusCode, [403, 404].contains(status)
            {
              retireRecovery(channel)
              collection.endLatestRefresh(snapshot)
              return
            }
            emit("error", .object(["message": .string(error.localizedDescription)]))
          }
        }
        collection.endLatestRefresh(snapshot)
        if latestOwner == owner { latestOwner = nil }
        do { try await Task.sleep(nanoseconds: UInt64(backoff.next() * 1_000_000_000)) } catch {
          return
        }
      }
    }
  }
  private func recoveryLatestRequest(_ channel: String) async throws -> JSONValue {
    var waiting: CheckedContinuation<JSONValue, Error>?
    var requestTask: Task<Void, Never>?
    var deadlineTask: Task<Void, Never>?
    func settle(_ result: Result<JSONValue, Error>) {
      guard let continuation = waiting else { return }
      waiting = nil
      deadlineTask?.cancel()
      continuation.resume(with: result)
    }
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        guard !Task.isCancelled else {
          continuation.resume(throwing: CancellationError())
          return
        }
        waiting = continuation
        let pendingRequest = LatestRequest()
        pendingLatestRequests[channel] = pendingRequest
        requestTask = Task { [http] in
          defer {
            pendingRequest.settled = true
            if pendingLatestRequests[channel] === pendingRequest {
              pendingLatestRequests.removeValue(forKey: channel)
            }
          }
          do {
            let response = try await http.request(
              "GET", "channels/\(channel)/messages", query: [.init(name: "limit", value: "100")])
            settle(.success(response))
          } catch { settle(.failure(error)) }
        }
        pendingRequest.task = requestTask
        deadlineTask = Task {
          do {
            try await Task.sleep(nanoseconds: UInt64(recoveryRefreshTimeout * 1_000_000_000))
          } catch { return }
          requestTask?.cancel()
          settle(.failure(URLError(.timedOut)))
        }
      }
    } onCancel: {
      Task { @MainActor in
        requestTask?.cancel()
        settle(.failure(CancellationError()))
      }
    }
  }
  private func receive(_ frame: ServerFrame) {
    let payload = frame.payload
    let channel = payload["channel_id"].string
    let ref = payload["ref"].string
    switch frame.type {
    case .messageAck: acknowledge(payload, id: payload["id"].wireId ?? 0)
    case .cardAck: pending.finish(ref, .success(payload))
    case .error:
      if payload["code"].int == 4090, let id = payload["id"].wireId,
        !payload["created_at"].string.isEmpty
      {
        acknowledge(payload, id: id)
      } else if pending.frame(ref) != nil {
        pending.finish(
          ref, .failure(KithwireError(Int(payload["code"].int), payload["message"].string)))
      } else {
        settleRestoredSend(ref, code: Int(payload["code"].int))
      }
    case .syncResponse: syncResponse(channel, payload)
    case .messageNew, .messageUpdated, .messageDeleted, .cardActioned:
      messages(channelId: channel).apply(payload)
      if frame.type == .messageNew {
        lastSeen[channel] = max(lastSeen[channel] ?? 0, payload["id"].int)
      }
      cacheWriter.schedule(channel)
    case .streamUpdated, .streamEnded: messages(channelId: channel).apply(payload)
    case .channelCapabilities, .connectionEstablished, .connectionClosing, .typingUpdate,
      .presenceUpdate, .readUpdated, .participantJoined, .participantLeft, .participantUpdated:
      break
    }
    if frame.type == .messageDeleted {
      pending.finishWhere(.success(payload)) {
        $0["type"].string == "message.delete" && $0["channel_id"].string == channel
          && $0["message_id"].int == payload["id"].int
      }
    }
    emit(frame.type.rawValue, payload)
  }
  /// Answers after which the same send may still succeed on a later connection.
  static let retryableSendErrors = [4029, 5000]
  /// An error answering a send an earlier run (or another client of the identity) left queued,
  /// which has no caller: a refusal for good drops it; the error event reports it either way.
  private func settleRestoredSend(_ ref: String, code: Int) {
    guard let send = queue.sendOf(ref), !Self.retryableSendErrors.contains(code) else { return }
    queue.remove(send)
  }
  /// A message.ack (its id checked by the decoder), or a 4090 duplicate carrying the stored
  /// message, of a send this client is waiting for or one it restored from storage; any other 4090
  /// fails the send with its code.
  private func acknowledge(_ payload: JSONValue, id: Int64) {
    let ref = payload["ref"].string
    if let sent = pending.frame(ref) ?? queue.sendOf(ref) {
      messages(channelId: sent["channel_id"].string).ack(
        sent["client_msg_id"].string, id: id, createdAt: payload["created_at"].string)
      queue.remove(sent)
    }
    pending.finish(ref, .success(payload))
  }
  private func syncResponse(_ channel: String, _ frame: JSONValue) {
    let page = frame["messages"].array.map { Message(wire: $0) }
    for message in page {
      messages(channelId: channel).upsert(message, reconcile: true)
      lastSeen[channel] = max(lastSeen[channel] ?? 0, message.id)
    }
    reportFailure { try ownedCache?.save(channel, messages: messages(channelId: channel).messages) }
    // A page that does not move past the cursor asked for would be asked for again.
    let newest = page.map(\.id).max()
    if frame["has_more"].bool, let newest, newest > requestedCursors[channel] ?? 0 {
      let epoch = recoveryEpoch
      var cursor = newest
      let taskId = UUID()
      syncTasks[taskId] = Task {
        defer { syncTasks.removeValue(forKey: taskId) }
        do {
          var more = true
          while more {
            guard epoch == recoveryEpoch && connectionState == .connected else { return }
            let next = try await fetchMessages(channel, after: cursor, limit: 100)
            guard !Task.isCancelled && epoch == recoveryEpoch && connectionState == .connected
            else { return }
            try commitMessagePage(channel, next)
            let advanced = next.messages.map(\.id).max().map { $0 > cursor } ?? false
            more = next.hasMore && advanced
            if advanced { cursor = next.messages.map(\.id).max() ?? cursor }
          }
          if epoch == recoveryEpoch && recoverySyncCursors[channel] != nil {
            recoverySyncAccepted.insert(channel)
            finishRecovery(channel)
          }
        } catch {
          if !Task.isCancelled && epoch == recoveryEpoch {
            emit("error", .object(["message": .string(error.localizedDescription)]))
          }
        }
      }
    } else if recoverySyncCursors[channel] != nil {
      recoverySyncAccepted.insert(channel)
      finishRecovery(channel)
    }
  }
  /// Live frames only change collections that exist, and never create one to cache.
  private func writeLiveCache(_ channel: String) {
    guard let collection = collections[channel] else { return }
    reportFailure { try ownedCache?.save(channel, messages: collection.messages) }
  }
  private func report(_ error: Error) {
    emit("error", .object(["message": .string(error.localizedDescription)]))
  }
  /// Runs `work`, reporting a failure as an error event instead of dropping it.
  private func reportFailure(_ work: () throws -> Void) {
    do { try work() } catch { report(error) }
  }
  private func sendOrReport(_ frame: JSONValue) async {
    do { try await transport.send(frame) } catch { report(error) }
  }
  private func emit(_ type: String, _ payload: JSONValue) {
    let event = ChatEvent(type: type, payload: payload)
    for handler in Array(observers.values) { handler(event) }
  }
}
