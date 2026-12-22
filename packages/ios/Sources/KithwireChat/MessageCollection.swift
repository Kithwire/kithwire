import Foundation

@MainActor public protocol MessageCollectionDelegate: AnyObject {
  func messagesDidChange(_ messages: [Message])
}
@MainActor public final class MessageCollection {
  public private(set) var messages: [Message] = []
  public weak var delegate: MessageCollectionDelegate?
  private var observers: [UUID: AsyncStream<[Message]>.Continuation] = [:]
  private struct StreamTimer {
    let sender: String
    let generation: UUID
    let task: Task<Void, Never>
  }
  private var streamTimers: [String: StreamTimer] = [:]
  var streamIdleTimeout: TimeInterval = 60
  var clock = KithwireClock.system
  public init() {}
  deinit { for timer in streamTimers.values { timer.task.cancel() } }
  public func updates() -> AsyncStream<[Message]> {
    updates(bufferingPolicy: .unbounded)
  }
  /// A view can skip intermediate snapshots while a history page is committed.
  package func updates(
    bufferingPolicy: AsyncStream<[Message]>.Continuation.BufferingPolicy
  ) -> AsyncStream<[Message]> {
    let id = UUID()
    return AsyncStream(bufferingPolicy: bufferingPolicy) { continuation in
      observers[id] = continuation
      continuation.yield(messages)
      continuation.onTermination = { [weak self] _ in
        Task { @MainActor in self?.observers.removeValue(forKey: id) }
      }
    }
  }
  public func set(_ values: [Message]) {
    messages = values.filter { !$0.isDeleted }
    cancelFinishedStreamTimers()
    emit()
  }
  /// Adds or replaces `message` (core collection/message-reducer.ts). A server message replaces
  /// the entry with its id only when `reconcile`; otherwise it confirms the unconfirmed entry its
  /// own sender created under the same clientMsgId (an optimistic send or a Stream placeholder)
  /// and is dropped when that entry is already confirmed. An unconfirmed entry replaces the
  /// unconfirmed one with its clientMsgId. Tombstones are dropped.
  public func upsert(_ message: Message, reconcile: Bool = false) {
    if message.isDeleted { return }
    if message.id > 0 {
      for snapshot in latestSnapshots { snapshot.protect(message.id) }
    }
    let sameId = message.id > 0 ? messages.firstIndex { $0.id == message.id } : nil
    let index =
      sameId
      ?? (message.id > 0
        ? messages.firstIndex {
          Self.sendKey($0) != nil && Self.sendKey($0) == Self.sendKey(message)
        }
        : messages.firstIndex { $0.id == 0 && $0.clientMsgId == message.clientMsgId })
    if let i = index {
      guard messages[i].id == 0 || (reconcile && i == sameId) else { return }
      messages[i] = message
    } else {
      messages.append(message)
    }
    messages = Self.ordered(messages)
    cancelFinishedStreamTimers()
    emit()
  }
  private static func sendKey(_ message: Message) -> String? {
    message.clientMsgId.isEmpty ? nil : message.senderId + "\u{0}" + message.clientMsgId
  }
  /// Confirmed messages ascend by id; unconfirmed entries follow in arrival order.
  private static func ordered(_ messages: [Message]) -> [Message] {
    messages.enumerated().sorted {
      let (a, b) = (
        $0.element.id == 0 ? Int64.max : $0.element.id,
        $1.element.id == 0 ? Int64.max : $1.element.id
      )
      return a == b ? $0.offset < $1.offset : a < b
    }.map(\.element)
  }
  final class LatestSnapshot {
    let baseline: [Message]
    var protectedIds: Set<Int64> = []
    var deletedIds: Set<Int64> = []
    var updates: [Int64: JSONValue] = [:]
    var cards: [Int64: [JSONValue]] = [:]
    private var ids: Set<Int64> = []
    private var cardCount = 0
    private let onOverflow: (() -> Void)?
    private(set) var invalidated = false
    init(_ baseline: [Message], onOverflow: (() -> Void)?) {
      self.baseline = baseline
      self.onOverflow = onOverflow
    }
    private func track(_ id: Int64) -> Bool {
      if invalidated { return false }
      ids.insert(id)
      if ids.count + cardCount > 256 {
        invalidate()
        return false
      }
      return true
    }
    private func invalidate() {
      if invalidated { return }
      invalidated = true
      ids.removeAll()
      protectedIds.removeAll()
      deletedIds.removeAll()
      updates.removeAll()
      cards.removeAll()
      cardCount = 0
      onOverflow?()
    }
    func protect(_ id: Int64) { if track(id) { protectedIds.insert(id) } }
    func delete(_ id: Int64) { if track(id) { deletedIds.insert(id) } }
    func update(_ id: Int64, _ frame: JSONValue) {
      guard track(id) else { return }
      updates[id] = frame
      cardCount -= cards.removeValue(forKey: id)?.count ?? 0
    }
    func card(_ id: Int64, _ frame: JSONValue) {
      guard track(id) else { return }
      if (cards[id] ?? []).contains(where: {
        $0["user_id"] == frame["user_id"] && $0["at"] == frame["at"]
      }) {
        return
      }
      if ids.count + cardCount + 1 > 256 {
        invalidate()
        return
      }
      cards[id, default: []].append(frame)
      cardCount += 1
    }
  }
  private var latestSnapshots: [LatestSnapshot] = []
  func beginLatestRefresh(onOverflow: (() -> Void)? = nil) -> LatestSnapshot {
    let snapshot = LatestSnapshot(messages, onOverflow: onOverflow)
    latestSnapshots.append(snapshot)
    return snapshot
  }
  func endLatestRefresh(_ snapshot: LatestSnapshot) {
    latestSnapshots.removeAll { $0 === snapshot }
  }
  func reconcileLatest(_ page: [Message], hasMore: Bool, snapshot: LatestSnapshot) {
    if snapshot.invalidated { return }
    let prior = Dictionary(
      snapshot.baseline.filter { $0.id > 0 }.map { ($0.id, $0) },
      uniquingKeysWith: { _, latest in latest })
    let ids = Set(page.map(\.id))
    let floor = page.map(\.id).min() ?? Int64.max
    var values = messages.filter {
      !snapshot.deletedIds.contains($0.id)
        && ($0.id <= 0 || prior[$0.id] != $0 || ids.contains($0.id) || (hasMore && $0.id < floor))
    }
    for fetched in page {
      if fetched.isDeleted || snapshot.deletedIds.contains(fetched.id) { continue }
      let index = values.firstIndex {
        (fetched.id != 0 && $0.id == fetched.id)
          || ($0.id == 0 && Self.sendKey($0) != nil && Self.sendKey($0) == Self.sendKey(fetched))
      }
      if snapshot.protectedIds.contains(fetched.id), let i = index, values[i].id > 0 { continue }
      var message = fetched
      if let frame = snapshot.updates[fetched.id] {
        message.content = frame["content"].string
        message.metadata = frame["metadata"].object
        message.updatedAt = frame["updated_at"].string
      }
      for frame in snapshot.cards[fetched.id] ?? [] { message = applyCard(message, frame) }
      if let i = index { values[i] = message } else { values.append(message) }
    }
    let confirmed = Set(values.filter { $0.id > 0 }.compactMap(Self.sendKey))
    messages = Self.ordered(
      values.filter { $0.id > 0 || !confirmed.contains(Self.sendKey($0) ?? "") })
    cancelFinishedStreamTimers()
    emit()
  }
  private func applyCard(_ message: Message, _ frame: JSONValue) -> Message {
    var message = message
    var actions = message.metadata["_actions"]?.array ?? []
    if actions.contains(where: { $0["user_id"] == frame["user_id"] && $0["at"] == frame["at"] }) {
      return message
    }
    actions.append(
      .object([
        "user_id": frame["user_id"], "at": frame["at"], "action": frame["action"],
        "data": frame["data"],
      ]))
    message.metadata["_actions"] = .array(actions)
    return message
  }
  /// Confirms this client's own unconfirmed send: `updatedAt` takes the server's `createdAt` (the
  /// value the gateway stores for both, so the row never reads as edited) and the list re-sorts.
  public func ack(_ clientId: String, id: Int64, createdAt: String) {
    for snapshot in latestSnapshots { snapshot.protect(id) }
    guard let i = messages.firstIndex(where: { isOwnSend($0, clientId) && $0.id == 0 }) else {
      return
    }
    messages[i].id = id
    messages[i].createdAt = createdAt
    messages[i].updatedAt = createdAt
    messages[i].sendingStatus = .sent
    messages = Self.ordered(messages)
    cancelFinishedStreamTimers()
    emit()
  }
  private func isOwnSend(_ message: Message, _ clientId: String) -> Bool {
    message.clientMsgId == clientId && !message.isStream
  }
  /// Sends made before the first connect, with no sender yet, belong to `senderId`.
  func adoptUnsentSends(_ senderId: String) {
    mutate { if $0.id == 0 && $0.senderId.isEmpty && !$0.isStream { $0.senderId = senderId } }
  }
  public func status(_ clientId: String, _ status: SendingStatus) {
    mutate { if isOwnSend($0, clientId) { $0.sendingStatus = status } }
  }
  public func remove(_ id: Int64) {
    guard id > 0 else { return }
    for snapshot in latestSnapshots { snapshot.delete(id) }
    messages.removeAll { $0.id == id }
    cancelFinishedStreamTimers()
    emit()
  }
  public func clearStreams() {
    for timer in streamTimers.values { timer.task.cancel() }
    streamTimers.removeAll()
    messages.removeAll(where: { $0.isStream })
    emit()
  }
  /// Applies a server frame; a frame of another type or missing a field it needs is ignored.
  public func apply(_ frame: JSONValue) {
    guard case .frame(let decoded) = ServerFrameDecoder.decode(frame, channelScoped: false)
    else { return }
    switch decoded.type {
    case .messageNew: upsert(Message(wire: frame))
    case .messageUpdated:
      for snapshot in latestSnapshots {
        snapshot.update(frame["id"].int, frame)
      }
      mutate {
        if $0.id == frame["id"].int {
          $0.content = frame["content"].string
          $0.metadata = frame["metadata"].object
          $0.updatedAt = frame["updated_at"].string
        }
      }
    case .messageDeleted: remove(frame["id"].int)
    case .streamUpdated:
      let id = frame["stream_id"].string
      let sender = frame["sender_id"].string
      let kind = frame["kind"].string
      var value = JSONValue.string(frame["text"].string)
      if kind == StreamKind.activity.rawValue {
        guard let items = StreamActivity.parse(frame["text"].string) else { return }
        value = items
      }
      let i = messages.firstIndex { $0.clientMsgId == id }
      if let i, !messages[i].isStream || messages[i].senderId != sender { return }
      var message =
        i.map { messages[$0] }
        ?? Message(
          channelId: frame["channel_id"].string, senderId: sender, content: "", clientMsgId: id)
      var stream = message.metadata["stream"]?.object ?? [:]
      stream[kind] = value
      message.metadata = ["agent": .bool(true), "stream": .object(stream)]
      message.content = stream["text"]?.string ?? ""
      message.sendingStatus = .pending
      if let i { messages[i] = message } else { messages.append(message) }
      armStreamTimer(id, sender: sender)
      emit()
    case .streamEnded:
      let id = frame["stream_id"].string
      if streamTimers[id]?.sender == frame["sender_id"].string {
        streamTimers.removeValue(forKey: id)?.task.cancel()
      }
      messages.removeAll {
        $0.isStream && $0.clientMsgId == frame["stream_id"].string
          && $0.senderId == frame["sender_id"].string
      }
      emit()
    case .cardActioned:
      let id = frame["message_id"].int
      for snapshot in latestSnapshots { snapshot.card(id, frame) }
      mutate { if $0.id == id { $0 = applyCard($0, frame) } }
    default: break
    }
  }
  private func cancelFinishedStreamTimers() {
    for id in Array(streamTimers.keys) {
      if !messages.contains(where: {
        $0.isStream && $0.clientMsgId == id && $0.senderId == streamTimers[id]?.sender
      }) {
        streamTimers.removeValue(forKey: id)?.task.cancel()
      }
    }
  }
  private func armStreamTimer(_ id: String, sender: String) {
    streamTimers.removeValue(forKey: id)?.task.cancel()
    let generation = UUID()
    let clock = clock
    let deadline = clock.now() + streamIdleTimeout
    let task = Task { [weak self] in
      do { try await clock.sleep(deadline) } catch { return }
      guard let self, self.streamTimers[id]?.generation == generation else { return }
      self.streamTimers.removeValue(forKey: id)
      self.messages.removeAll { $0.isStream && $0.clientMsgId == id && $0.senderId == sender }
      self.emit()
    }
    streamTimers[id] = StreamTimer(sender: sender, generation: generation, task: task)
  }
  private func mutate(_ update: (inout Message) -> Void) {
    for i in messages.indices { update(&messages[i]) }
    emit()
  }
  private func emit() {
    delegate?.messagesDidChange(messages)
    for o in observers.values { o.yield(messages) }
  }
}
