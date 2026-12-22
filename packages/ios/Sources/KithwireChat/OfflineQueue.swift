import Foundation

/// The message sends the gateway has not answered yet, in the order they were made (the rules of
/// the TypeScript `OfflineQueue`). A send stays until it is settled, so one the process did not live
/// to see acknowledged is sent again by the next run (the gateway answers a repeated send with the
/// stored message).
///
/// Sends are held in memory until `open` names the identity they belong to; from then on each is
/// one storage entry under that identity's keys, and no other identity's entries are read, replaced
/// or removed before they expire. The storage may be shared with other clients of the same
/// identity: this queue also sends what they left unanswered, and gives up (`abandon`) only the
/// sends it made itself.
///
/// Storage is best effort. A storage call that throws is reported and the queue carries on from
/// memory, so the outcome of a send never depends on it.
@MainActor public final class OfflineQueue {
  public struct Queued: Equatable {
    public let frame: JSONValue
    public let addedAt: Int64
    /// From when (epoch ms) the send is dropped instead of sent.
    public let expiresAt: Int64
  }
  private struct Entry {
    let frame: JSONValue
    let addedAt: Int64
    let expiresAt: Int64
    var order: Int64
    let owner: String
    var key: String { KithwireKeys.sendKey(frame) }
    var json: JSONValue {
      .object([
        "frame": frame, "addedAt": .integer(addedAt), "expiresAt": .integer(expiresAt),
        "order": .integer(order), "owner": .string(owner),
      ])
    }
    init(frame: JSONValue, addedAt: Int64, expiresAt: Int64, order: Int64, owner: String) {
      self.frame = frame
      self.addedAt = addedAt
      self.expiresAt = expiresAt
      self.order = order
      self.owner = owner
    }
    /// A stored entry this queue would send: its numbers are ones a clock or counter of a Kithwire
    /// SDK writes, and its frame passes the validation a new send does (`MessageSendLimits`).
    init?(_ value: JSONValue) {
      guard case .integer(let addedAt) = value["addedAt"],
        case .integer(let expiresAt) = value["expiresAt"],
        case .integer(let order) = value["order"], case .string(let owner) = value["owner"],
        [addedAt, expiresAt, order].allSatisfy(isSafeInteger),
        OfflineQueue.isSend(value["frame"]),
        (try? MessageSendLimits.validate(frame: value["frame"])) != nil
      else { return nil }
      self.init(
        frame: value["frame"], addedAt: addedAt, expiresAt: expiresAt, order: order, owner: owner)
    }
  }

  private let storage: CacheStorage?
  private let now: () -> Int64
  private let lifetime: () -> Int64
  private let reportError: (Error) -> Void
  /// Names this queue among those sharing the storage: other clients, earlier runs.
  let owner: String
  private var entries: [Entry] = []
  private var prefix: String?
  private var nextOrder: Int64 = 0
  /// Storage keys (their bytes) of settled sends whose entry could not be removed yet.
  private var unremoved: Set<[UInt8]> = []

  /// `lifetime` is how long (ms) a send may wait for its acknowledgement before it is dropped.
  public init(
    storage: CacheStorage?, now: @escaping () -> Int64, lifetime: @escaping () -> Int64,
    owner: String = UUID().uuidString, reportError: @escaping (Error) -> Void
  ) {
    self.storage = storage
    self.now = now
    self.lifetime = lifetime
    self.owner = owner
    self.reportError = reportError
  }

  /// The frames queued, in order.
  public var frames: [JSONValue] { entries.map(\.frame) }
  public var size: Int { entries.count }
  public func peek() -> [Queued] {
    entries.map { Queued(frame: $0.frame, addedAt: $0.addedAt, expiresAt: $0.expiresAt) }
  }

  /// Binds the queue to `scope` and takes in the sends stored under it that it does not hold yet:
  /// they come first, then those made before the identity was known, which are stored now. Opening
  /// the scope it is bound to again takes in what other clients stored since. Entries any identity
  /// left to expire are removed.
  public func open(_ scope: String) {
    let prefix = KithwireKeys.queueKeyPrefix(scope)
    if let bound = self.prefix, !KithwireKeys.same(bound, prefix) { close() }
    let unsaved = self.prefix == nil
    let held = entries
    self.prefix = prefix
    let stored = restore(prefix)
    nextOrder = stored.reduce(nextOrder) { max($0, $1.order + 1) }
    if unsaved {
      let holds = Set(held.map { Array($0.key.utf8) })
      let restored = stored.filter { !holds.contains(Array($0.key.utf8)) }
      var saved: [Entry] = []
      for var entry in held {
        entry.order = nextOrder
        nextOrder += 1
        saved.append(entry)
      }
      entries = restored + saved
      // Numbered again first, a send is never stored with an unsafe order.
      if !renumberIfExhausted() {
        for entry in saved { write(entry) }
      }
    } else {
      // What storage holds now wins: another client may have queued one of these sends again
      // since, with its own entry.
      let inStorage = Set(stored.map { Array($0.key.utf8) })
      entries = (held.filter { !inStorage.contains(Array($0.key.utf8)) } + stored)
        .sorted(by: Self.inOrder)
    }
    renumberIfExhausted()
  }

  /// Numbers the held sends again from 0, in their order, once the next order would leave the
  /// safe-integer range: a restart discards an entry whose order is not a safe integer. Answers
  /// whether it did. Only the sends it made itself are stored again: another client's entry stays
  /// as that client wrote it.
  @discardableResult private func renumberIfExhausted() -> Bool {
    guard !isSafeInteger(nextOrder) else { return false }
    for index in entries.indices { entries[index].order = Int64(index) }
    nextOrder = Int64(entries.count)
    for entry in entries where entry.owner == owner { write(entry) }
    return true
  }

  /// Forgets the sends held in memory and the identity; storage keeps its entries.
  public func close() {
    entries = []
    prefix = nil
  }

  /// Adds a send, replacing one already queued for the same channel and `client_msg_id`. When it
  /// cannot be stored the failure is reported and the send stays queued in memory. A send no run
  /// could send (`MessageSendLimits`) is refused with 4000.
  public func enqueue(_ frame: JSONValue) throws {
    guard Self.isSend(frame) else { throw KithwireError(4000, "Only messages can be queued") }
    try MessageSendLimits.validate(frame: frame)
    renumberIfExhausted()
    let addedAt = now()
    let entry = Entry(
      frame: frame, addedAt: addedAt, expiresAt: addedAt + lifetime(), order: nextOrder,
      owner: owner)
    nextOrder += 1
    entries = entries.filter { !KithwireKeys.same($0.key, entry.key) } + [entry]
    write(entry)
  }

  /// The frames to send, in order; first retries removing the entries of settled sends. Sent
  /// frames stay queued until `remove` settles them.
  public func flush() -> [JSONValue] {
    for key in unremoved { erase(String(decoding: key, as: UTF8.self)) }
    return frames
  }

  /// Settles a send: it is no longer queued, whoever made it. When its stored entry cannot be
  /// removed the failure is reported once and the removal is tried again on every later `flush`.
  public func remove(channelId: String, clientMsgId: String) {
    let key = KithwireKeys.sendKey(channelId: channelId, clientMsgId: clientMsgId)
    let remaining = entries.filter { !KithwireKeys.same($0.key, key) }
    guard remaining.count != entries.count else { return }
    entries = remaining
    eraseEntry(key)
  }

  func remove(_ frame: JSONValue) {
    remove(channelId: frame["channel_id"].string, clientMsgId: frame["client_msg_id"].string)
  }

  /// The queued send carrying `ref`.
  public func sendOf(_ ref: String) -> JSONValue? {
    entries.first { $0.frame["ref"].string == ref }?.frame
  }

  /// Removes and returns the frames whose lifetime has passed.
  public func takeExpired() -> [JSONValue] {
    let time = now()
    let expired = entries.filter { $0.expiresAt <= time }
    for entry in expired { remove(entry.frame) }
    return expired.map(\.frame)
  }

  /// Gives up every send this queue holds. Those it made itself are removed from storage too;
  /// those another client stored stay there until the gateway answers them or they expire.
  public func abandon() {
    for entry in entries where entry.owner == owner && storesOwn(entry) { eraseEntry(entry.key) }
    entries = []
  }

  /// Whether the stored entry of a send this queue made is still its own: another client may have
  /// queued the same send since, and stored its own.
  private func storesOwn(_ entry: Entry) -> Bool {
    guard let prefix, let storage else { return false }
    guard let read = attempt({ try storage.getItem(prefix + entry.key) }) else { return false }
    // Whether a later run could send it does not decide whose it is.
    return read.flatMap { try? JSONValue.parse($0)["owner"] } == .string(owner)
  }

  /// Reads the identity's entries, oldest first, and tidies what it passes.
  private func restore(_ prefix: String) -> [Entry] {
    guard let storage else { return [] }
    var restored: [Entry] = []
    var unreadable = 0
    for key in attempt({ try storage.getAllKeys() }) ?? [] {
      // A settled send is not taken in again because its entry outlived it.
      guard KithwireKeys.isQueueEntryKey(key), !unremoved.contains(Array(key.utf8)) else {
        continue
      }
      guard let read = attempt({ try storage.getItem(key) }) else { continue }
      let entry = read.flatMap(Self.parse)
      if !KithwireKeys.starts(key, with: prefix) {
        // Its owner would drop it too; nothing else of another identity goes.
        if let entry, entry.expiresAt <= now() { erase(key) }
        continue
      }
      if let entry, KithwireKeys.same(key, prefix + entry.key) {
        restored.append(entry)
      } else {
        erase(key)
        unreadable += 1
      }
    }
    if unreadable > 0 {
      reportError(KithwireError(0, "Discarded \(unreadable) unreadable offline queue entries"))
    }
    return restored.sorted(by: Self.inOrder)
  }

  /// Runs one storage call; a failure is reported and answers nothing.
  private func attempt<T>(_ call: () throws -> T) -> T? {
    do { return try call() } catch {
      reportError(error)
      return nil
    }
  }

  private func write(_ entry: Entry) {
    guard let prefix, let storage else { return }
    let key = prefix + entry.key
    unremoved.remove(Array(key.utf8))
    _ = attempt { try storage.setItem(key, entry.json.data()) }
  }

  private func eraseEntry(_ key: String) {
    if let prefix { erase(prefix + key) }
  }

  /// Removes one stored entry; a failure is reported once and retried later.
  private func erase(_ key: String) {
    guard let storage else { return }
    do {
      try storage.removeItem(key)
      unremoved.remove(Array(key.utf8))
    } catch {
      if !unremoved.contains(Array(key.utf8)) { reportError(error) }
      unremoved.insert(Array(key.utf8))
    }
  }

  private static func inOrder(_ a: Entry, _ b: Entry) -> Bool {
    a.addedAt != b.addedAt ? a.addedAt < b.addedAt : a.order < b.order
  }

  private static func parse(_ data: Data) -> Entry? {
    (try? JSONValue.parse(data)).flatMap(Entry.init)
  }

  nonisolated static func isSend(_ frame: JSONValue) -> Bool {
    guard frame["type"].string == "message.send", case .string = frame["ref"],
      case .string = frame["channel_id"], case .string = frame["client_msg_id"]
    else { return false }
    return true
  }
}
