import Foundation

#if canImport(Combine)
  import Combine
  public typealias KithwireObservableObject = ObservableObject
#else
  public protocol KithwireObservableObject: AnyObject {}
#endif

private struct BoundedIdSet {
  static let defaultMaxTracked = 200
  static let inFlightMaxTracked = 5_000
  private var order: [Int64] = []
  private var members: Set<Int64> = []

  var allIds: [Int64] { order }

  func contains(_ id: Int64) -> Bool {
    members.contains(id)
  }

  @discardableResult
  mutating func insert(_ id: Int64, maxTracked: Int = defaultMaxTracked) -> Int64? {
    guard !members.contains(id) else { return nil }
    members.insert(id)
    order.append(id)
    return trim(to: maxTracked)
  }

  @discardableResult
  mutating func trim(to maxTracked: Int = defaultMaxTracked) -> Int64? {
    guard order.count > maxTracked else { return nil }
    let excess = order.count - maxTracked
    var maxEvicted: Int64?
    for id in order.prefix(excess) {
      members.remove(id)
      maxEvicted = maxEvicted.map { max($0, id) } ?? id
    }
    order.removeFirst(excess)
    return maxEvicted
  }
}

private func isUnreadEligible(
  _ message: Message, currentUserId: String, lastReadMsgId: Int64?
) -> Bool {
  !KithwireKeys.same(message.senderId, currentUserId)
    && message.type != "system"
    && (lastReadMsgId == nil || message.id > lastReadMsgId!)
}

private func isCancellation(_ error: Error) -> Bool {
  error is CancellationError || error is RequestSupersededError
}

private func isPermanentDiscoveryRefusal(_ error: Error) -> Bool {
  guard let kithwireError = error as? KithwireError else { return false }
  if kithwireError.code == 4001 || kithwireError.code == 4003 { return true }
  if let status = kithwireError.httpStatusCode, status == 401 || status == 403 { return true }
  return false
}

/// Preserves monotonic `lastReadMsgId` from existing rows when replacing with a server window.
private func preserveMonotonicReads(
  previous: [ChannelSummary], incoming: [ChannelSummary]
) -> [ChannelSummary] {
  var prevReadById: [String: Int64] = [:]
  for ch in previous {
    if let lastRead = ch.lastReadMsgId {
      prevReadById[ch.id] = lastRead
    }
  }
  guard !prevReadById.isEmpty else { return incoming }
  return incoming.map { ch in
    guard let prevRead = prevReadById[ch.id] else { return ch }
    if let incomingRead = ch.lastReadMsgId, incomingRead >= prevRead {
      return ch
    }
    let caughtUp = ch.lastMessage == nil || prevRead >= ch.lastMessage!.id
    var updated = ch
    updated.lastReadMsgId = prevRead
    if caughtUp {
      updated.unreadCount = 0
      updated.unreadCountCapped = false
    }
    return updated
  }
}

/// Live end-user channel list and unread summary store.
/// Serializes full-window refresh against pagination via request epochs, fences revocations and
/// deletion tombstones, replays non-overlapping live events, reconciles on connect/reconnect,
/// and invalidates all in-flight requests on permanent refusal or identity switch.
@MainActor public final class KithwireChannelListStore: KithwireObservableObject {
  private static let maxRefreshPages = 5

  private final class WeakStoreBox {
    weak var store: KithwireChannelListStore?
    init(_ store: KithwireChannelListStore) { self.store = store }
  }

  private static var storesByClient: [ObjectIdentifier: [WeakStoreBox]] = [:]

  public let client: KithwireChatClient
  public let status: String?
  public let type: String?
  public let limit: Int?
  private let refreshDebounce: TimeInterval

  #if canImport(Combine)
    @Published public private(set) var channels: [ChannelSummary] = []
    @Published public private(set) var isLoading = false
    @Published public private(set) var isLoadingMore = false
    @Published public private(set) var hasMore = false
    @Published public private(set) var error: Error?
    @Published public private(set) var unreadSummary: UnreadSummary = .zero
    @Published public private(set) var unreadError: Error?
  #else
    public private(set) var channels: [ChannelSummary] = []
    public private(set) var isLoading = false
    public private(set) var isLoadingMore = false
    public private(set) var hasMore = false
    public private(set) var error: Error?
    public private(set) var unreadSummary: UnreadSummary = .zero
    public private(set) var unreadError: Error?
  #endif

  private var nextCursor: String?
  private var pagesLoaded = 1
  private var identityVersion: UInt64 = 0
  private var paginationEpoch: Int = 0
  private var nextFlightToken: UInt64 = 0
  private var closed = false
  private var observerId: UUID?
  private var refreshTimerTask: Task<Void, Never>?
  private var unreadTimerTask: Task<Void, Never>?
  private var backgroundTasks: [UUID: Task<Void, Never>] = [:]
  private var changeObservers: [UUID: () -> Void] = [:]

  // Request-owned single-flight refresh state + trailing dirty flag (prevents starvation).
  private var activeRefreshToken: UInt64?
  private var refreshDirty = false
  private var refreshDirtyResetWindow = false
  private var refreshReplay: [ChannelListAction] = []

  // Request-owned single-flight unread summary state + trailing dirty flag.
  private var activeUnreadToken: UInt64?
  private var unreadDirty = false

  // Request-owned pagination flight (invalidated whenever refresh or refusal runs).
  private var activeLoadMoreToken: UInt64?

  // Revocation tombstones: channelId -> mutation sequence when revoked.
  // Any REST page started before that sequence cannot resurrect the channel.
  private var mutationSeq: UInt64 = 0
  private var revokedAt: [String: UInt64] = [:]
  private var deletedOverflowSeq: UInt64 = 0

  // Per-channel bounded message id dedup, deletion tombstones (applied to REST too),
  // monotonic known reads (applied even before a channel is loaded), server high-water
  // message IDs, evicted seen ID high-water, and one-shot reconciliation trackers.
  private var seenMsgIds: [String: BoundedIdSet] = [:]
  private var seenEvictedMaxId: [String: Int64] = [:]
  private var deletedMsgIds: [String: BoundedIdSet] = [:]
  private var reconciledDeletedMsgIds: [String: BoundedIdSet] = [:]
  private var knownReadByChannel: [String: Int64] = [:]
  private var reconciledReadIds: [String: BoundedIdSet] = [:]
  private var serverHighWaterMsgId: [String: Int64] = [:]
  private var reconciledOlderMsgIds: [String: BoundedIdSet] = [:]
  private var lastErrorFromLoadMore = false

  public init(
    client: KithwireChatClient,
    status: String? = nil,
    type: String? = nil,
    limit: Int? = nil,
    refreshDebounce: TimeInterval = 0.15,
    autoLoad: Bool = true
  ) {
    self.client = client
    self.status = status
    self.type = type
    self.limit = limit
    self.refreshDebounce = refreshDebounce
    registerStore()
    observerId = client.onEvent { [weak self] event in
      self?.handle(event)
    }
    if client.connectionState == .unauthorized {
      error = KithwireError.unauthorized
      unreadError = KithwireError.unauthorized
    } else if autoLoad {
      isLoading = true
      spawnBackgroundTask { [weak self] in
        await self?.refresh()
      }
    }
  }

  deinit {
    refreshTimerTask?.cancel()
    unreadTimerTask?.cancel()
    for task in backgroundTasks.values { task.cancel() }
    if let id = observerId {
      let client = self.client
      Task { @MainActor in client.removeObserver(id) }
    }
  }

  /// Registers a synchronous `@MainActor` observer notified after state mutations.
  @discardableResult
  public func onChange(_ handler: @escaping () -> Void) -> UUID {
    let id = UUID()
    changeObservers[id] = handler
    return id
  }

  /// Removes a previously registered change observer.
  public func removeChangeObserver(_ id: UUID) {
    changeObservers.removeValue(forKey: id)
  }

  /// Stops observing the client and cancels pending background refreshes.
  public func close() {
    guard !closed else { return }
    closed = true
    unregisterStore()
    cancelScheduledRefreshes()
    cancelBackgroundTasks()
    identityVersion &+= 1
    paginationEpoch &+= 1
    activeRefreshToken = nil
    activeLoadMoreToken = nil
    activeUnreadToken = nil
    refreshDirty = false
    refreshDirtyResetWindow = false
    refreshReplay = []
    unreadDirty = false
    deletedOverflowSeq = 0
    lastErrorFromLoadMore = false
    seenEvictedMaxId.removeAll()
    knownReadByChannel.removeAll()
    reconciledReadIds.removeAll()
    serverHighWaterMsgId.removeAll()
    reconciledOlderMsgIds.removeAll()
    if let id = observerId {
      client.removeObserver(id)
      observerId = nil
    }
    changeObservers.removeAll()
  }

  /// Reloads the first page of channels and refreshes the unread summary.
  public func refresh() async {
    guard !closed else { return }
    cancelScheduledRefreshes()
    async let channelsTask: Void = runRefresh(silent: false, resetWindow: true)
    async let unreadTask: Void = loadUnreadSummary(silent: false)
    _ = await (channelsTask, unreadTask)
  }

  /// Retries whichever list operation produced the current `error`.
  public func retry() async {
    guard !closed else { return }
    if lastErrorFromLoadMore && nextCursor != nil {
      await loadMore()
    } else {
      await refresh()
    }
  }

  /// Fetches the next page of channels when `hasMore` is true.
  public func loadMore() async {
    guard !closed, !isLoading, activeRefreshToken == nil, activeLoadMoreToken == nil,
      let cursor = nextCursor
    else { return }
    nextFlightToken &+= 1
    let myToken = nextFlightToken
    activeLoadMoreToken = myToken
    let ver = identityVersion
    let pagEpoch = paginationEpoch
    let epoch = client.identityEpoch
    let startedSeq = mutationSeq
    isLoadingMore = true
    lastErrorFromLoadMore = false
    error = nil
    notifyChange()

    func isStillCurrent() -> Bool {
      !closed
        && activeLoadMoreToken == myToken
        && ver == identityVersion
        && pagEpoch == paginationEpoch
        && epoch == client.identityEpoch
    }

    var settled = false
    defer {
      if activeLoadMoreToken == myToken {
        activeLoadMoreToken = nil
        trimDeletedTombstonesIfIdle()
        if !settled && !closed && ver == identityVersion && pagEpoch == paginationEpoch
          && epoch == client.identityEpoch && isLoadingMore
        {
          isLoadingMore = false
          notifyChange()
        }
      }
    }

    do {
      let page = try await client.listChannels(
        ListChannelsParams(cursor: cursor, limit: limit, status: status, type: type))
      guard isStillCurrent() else { return }
      if startedSeq < deletedOverflowSeq {
        isLoadingMore = false
        settled = true
        notifyChange()
        scheduleSilentRefresh(resetWindow: false)
        return
      }
      let unrevoked = filterUnrevoked(page.channels, startedSeq: startedSeq)
      let (withReads, readNeedsFollowUp) = applyKnownReads(unrevoked)
      let (scrubbed, deleteNeedsFollowUp) = applyDeletionTombstones(withReads)
      for ch in scrubbed {
        if let msgId = ch.lastMessage?.id {
          serverHighWaterMsgId[ch.id] = max(serverHighWaterMsgId[ch.id] ?? 0, msgId)
        } else if serverHighWaterMsgId[ch.id] == nil {
          serverHighWaterMsgId[ch.id] = 0
        }
      }
      nextCursor = page.nextCursor
      pagesLoaded += 1
      channels = channelListReducer(channels, .appendPage(scrubbed))
      isLoadingMore = false
      hasMore = nextCursor != nil
      error = nil
      lastErrorFromLoadMore = false
      settled = true
      notifyChange()
      if readNeedsFollowUp || deleteNeedsFollowUp {
        scheduleSilentRefresh(resetWindow: false)
      }
    } catch {
      guard !closed, ver == identityVersion, epoch == client.identityEpoch else { return }
      if isPermanentDiscoveryRefusal(error) {
        broadcastPermanentRefusal(error, epoch: epoch)
        settled = true
        return
      }
      guard isStillCurrent() else { return }
      if isCancellation(error) {
        isLoadingMore = false
        settled = true
        notifyChange()
        return
      }
      isLoadingMore = false
      lastErrorFromLoadMore = true
      self.error = error
      settled = true
      notifyChange()
    }
  }

  private func registerStore() {
    let key = ObjectIdentifier(client)
    var boxes = Self.storesByClient[key]?.filter { $0.store != nil } ?? []
    if !boxes.contains(where: { $0.store === self }) {
      boxes.append(WeakStoreBox(self))
    }
    Self.storesByClient[key] = boxes
  }

  private func unregisterStore() {
    let key = ObjectIdentifier(client)
    guard var boxes = Self.storesByClient[key] else { return }
    boxes.removeAll { $0.store == nil || $0.store === self }
    if boxes.isEmpty {
      Self.storesByClient.removeValue(forKey: key)
    } else {
      Self.storesByClient[key] = boxes
    }
  }

  private func broadcastPermanentRefusal(_ error: Error, epoch: UInt64) {
    let key = ObjectIdentifier(client)
    let boxes = Self.storesByClient[key]?.filter { $0.store != nil } ?? []
    if boxes.isEmpty {
      Self.storesByClient.removeValue(forKey: key)
    } else {
      Self.storesByClient[key] = boxes
    }
    var targets = boxes.compactMap(\.store).filter {
      !$0.closed && $0.client.identityEpoch == epoch
    }
    if !closed && client.identityEpoch == epoch && !targets.contains(where: { $0 === self }) {
      targets.append(self)
    }
    for store in targets {
      store.handlePermanentRefusal(error)
    }
  }

  private func handlePermanentRefusal(_ error: Error) {
    cancelScheduledRefreshes()
    cancelBackgroundTasks()
    identityVersion &+= 1
    paginationEpoch &+= 1
    activeRefreshToken = nil
    activeLoadMoreToken = nil
    activeUnreadToken = nil
    refreshDirty = false
    refreshDirtyResetWindow = false
    refreshReplay = []
    unreadDirty = false
    nextCursor = nil
    pagesLoaded = 1
    deletedOverflowSeq = 0
    lastErrorFromLoadMore = false
    seenEvictedMaxId.removeAll()
    knownReadByChannel.removeAll()
    reconciledReadIds.removeAll()
    serverHighWaterMsgId.removeAll()
    reconciledOlderMsgIds.removeAll()
    trimDeletedTombstonesIfIdle()
    channels = []
    unreadSummary = .zero
    unreadError = error
    isLoading = false
    isLoadingMore = false
    hasMore = false
    self.error = error
    notifyChange()
  }

  private func runRefresh(silent: Bool, resetWindow: Bool) async {
    guard !closed else { return }
    if activeRefreshToken != nil {
      refreshDirty = true
      if resetWindow { refreshDirtyResetWindow = true }
      return
    }

    // Starting a refresh invalidates any in-flight pagination request so old
    // pages can never race cursor ownership or bypass cleared tombstones.
    paginationEpoch &+= 1
    activeLoadMoreToken = nil

    nextFlightToken &+= 1
    let myToken = nextFlightToken
    activeRefreshToken = myToken
    refreshReplay = []
    let preRefreshById = Dictionary(uniqueKeysWithValues: channels.map { ($0.id, $0) })
    let ver = identityVersion
    let pagEpoch = paginationEpoch
    let epoch = client.identityEpoch
    let startedSeq = mutationSeq
    let targetPages = resetWindow ? 1 : max(1, min(pagesLoaded, Self.maxRefreshPages))

    if !silent {
      isLoading = true
      isLoadingMore = false
      lastErrorFromLoadMore = false
      error = nil
      notifyChange()
    } else if isLoadingMore {
      isLoadingMore = false
      notifyChange()
    }

    func isStillCurrent() -> Bool {
      !closed
        && activeRefreshToken == myToken
        && ver == identityVersion
        && pagEpoch == paginationEpoch
        && epoch == client.identityEpoch
    }

    var settled = false
    defer {
      if activeRefreshToken == myToken {
        activeRefreshToken = nil
        refreshReplay = []
        trimDeletedTombstonesIfIdle()
        if !settled && !closed && ver == identityVersion && pagEpoch == paginationEpoch
          && epoch == client.identityEpoch && isLoading
        {
          isLoading = false
          notifyChange()
        }
        if !closed && ver == identityVersion && epoch == client.identityEpoch && refreshDirty {
          let nextReset = refreshDirtyResetWindow
          refreshDirty = false
          refreshDirtyResetWindow = false
          spawnBackgroundTask { [weak self] in
            await self?.runRefresh(silent: true, resetWindow: nextReset)
          }
        }
      }
    }

    do {
      var collected: [ChannelSummary] = []
      var cursor: String? = nil
      var fetchedPages = 0

      for _ in 0..<targetPages {
        let page = try await client.listChannels(
          ListChannelsParams(cursor: cursor, limit: limit, status: status, type: type))
        guard isStillCurrent() else { return }
        collected.append(contentsOf: page.channels)
        cursor = page.nextCursor
        fetchedPages += 1
        if cursor == nil { break }
      }

      if startedSeq < deletedOverflowSeq {
        refreshDirty = true
        if resetWindow { refreshDirtyResetWindow = true }
        if isLoading {
          isLoading = false
          notifyChange()
        }
        settled = true
        return
      }

      // Safe to prune tombstones predating startedSeq: no older loadMore can commit.
      revokedAt = revokedAt.filter { $0.value > startedSeq }

      let restUnrevoked = filterUnrevoked(collected, startedSeq: startedSeq)
      var unrevoked = restUnrevoked
      var unrevokedIds = Set(unrevoked.map(\.id))
      var rescuedAny = false
      for action in refreshReplay {
        let targetId: String?
        switch action {
        case .messageNew(let message, _):
          targetId = message.channelId
        case .messageUpdated(let channelId, _, _, _, _):
          targetId = channelId
        case .participantJoined(let channelId, _):
          targetId = channelId
        case .participantUpdated(let channelId, _):
          targetId = channelId
        default:
          targetId = nil
        }
        guard let channelId = targetId,
          !unrevokedIds.contains(channelId),
          let prior = preRefreshById[channelId]
        else { continue }
        if let revokedSeq = revokedAt[channelId], revokedSeq > startedSeq {
          continue
        }
        unrevoked.append(prior)
        unrevokedIds.insert(channelId)
        rescuedAny = true
      }

      let (withReads, readNeedsFollowUp) = applyKnownReads(unrevoked)
      let (scrubbed, deleteNeedsFollowUp) = applyDeletionTombstones(withReads)
      let monotonic = preserveMonotonicReads(previous: channels, incoming: scrubbed)
      let replaced = channelListReducer([], .replace(monotonic))
      let (finalChannels, ambiguous) = applyReplayWithoutDoubleCount(
        base: replaced, actions: refreshReplay)

      for ch in restUnrevoked {
        serverHighWaterMsgId[ch.id] = ch.lastMessage?.id ?? 0
      }
      let liveIds = Set(finalChannels.map(\.id))
      serverHighWaterMsgId = serverHighWaterMsgId.filter { liveIds.contains($0.key) }

      nextCursor = cursor
      pagesLoaded = max(1, fetchedPages)
      if readNeedsFollowUp || deleteNeedsFollowUp || ambiguous || rescuedAny { refreshDirty = true }

      channels = finalChannels
      isLoading = false
      isLoadingMore = false
      hasMore = nextCursor != nil
      error = nil
      lastErrorFromLoadMore = false
      settled = true
      notifyChange()
    } catch {
      guard !closed, ver == identityVersion, epoch == client.identityEpoch else { return }
      if isPermanentDiscoveryRefusal(error) {
        broadcastPermanentRefusal(error, epoch: epoch)
        settled = true
        return
      }
      guard isStillCurrent() else { return }
      if isCancellation(error) {
        isLoading = false
        settled = true
        notifyChange()
        return
      }
      isLoading = false
      lastErrorFromLoadMore = false
      self.error = error
      settled = true
      notifyChange()
    }
  }

  private func loadUnreadSummary(silent: Bool) async {
    guard !closed else { return }
    if activeUnreadToken != nil {
      unreadDirty = true
      return
    }
    nextFlightToken &+= 1
    let myToken = nextFlightToken
    activeUnreadToken = myToken
    let ver = identityVersion
    let epoch = client.identityEpoch
    if !silent {
      unreadError = nil
    }

    func isStillCurrent() -> Bool {
      !closed
        && activeUnreadToken == myToken
        && ver == identityVersion
        && epoch == client.identityEpoch
    }

    defer {
      if activeUnreadToken == myToken {
        activeUnreadToken = nil
        if !closed && ver == identityVersion && epoch == client.identityEpoch && unreadDirty {
          unreadDirty = false
          spawnBackgroundTask { [weak self] in await self?.loadUnreadSummary(silent: true) }
        }
      }
    }

    do {
      let summary = try await client.getUnreadSummary(
        UnreadSummaryParams(status: status, type: type))
      guard isStillCurrent() else { return }
      unreadSummary = summary
      unreadError = nil
      notifyChange()
    } catch {
      guard !closed, ver == identityVersion, epoch == client.identityEpoch else { return }
      if isPermanentDiscoveryRefusal(error) {
        broadcastPermanentRefusal(error, epoch: epoch)
        return
      }
      guard isStillCurrent() else { return }
      if isCancellation(error) { return }
      unreadError = error
      notifyChange()
    }
  }

  private func scheduleSilentRefresh(resetWindow: Bool = false) {
    guard !closed else { return }
    if refreshDebounce <= 0 {
      spawnBackgroundTask { [weak self] in
        await self?.runRefresh(silent: true, resetWindow: resetWindow)
      }
      return
    }
    if resetWindow { refreshDirtyResetWindow = true }
    guard refreshTimerTask == nil else { return }
    let delay = refreshDebounce
    refreshTimerTask = Task { [weak self] in
      do {
        try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
      } catch { return }
      guard let self, !self.closed else { return }
      self.refreshTimerTask = nil
      let reset = self.refreshDirtyResetWindow
      self.refreshDirtyResetWindow = false
      await self.runRefresh(silent: true, resetWindow: reset)
    }
  }

  private func scheduleUnreadRefresh() {
    guard !closed else { return }
    if refreshDebounce <= 0 {
      spawnBackgroundTask { [weak self] in await self?.loadUnreadSummary(silent: true) }
      return
    }
    guard unreadTimerTask == nil else { return }
    let delay = refreshDebounce
    unreadTimerTask = Task { [weak self] in
      do {
        try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
      } catch { return }
      guard let self, !self.closed else { return }
      self.unreadTimerTask = nil
      await self.loadUnreadSummary(silent: true)
    }
  }

  private func spawnBackgroundTask(_ operation: @escaping @MainActor () async -> Void) {
    let id = UUID()
    backgroundTasks[id] = Task { [weak self] in
      await operation()
      self?.backgroundTasks.removeValue(forKey: id)
    }
  }

  private func cancelBackgroundTasks() {
    for task in backgroundTasks.values { task.cancel() }
    backgroundTasks.removeAll()
  }

  private func cancelScheduledRefreshes() {
    refreshTimerTask?.cancel()
    refreshTimerTask = nil
    unreadTimerTask?.cancel()
    unreadTimerTask = nil
  }

  private func dispatch(_ action: ChannelListAction) {
    if activeRefreshToken != nil { refreshReplay.append(action) }
    let next = channelListReducer(channels, action)
    if next != channels {
      channels = next
      notifyChange()
    }
  }

  private func markRevoked(_ channelId: String) {
    mutationSeq &+= 1
    revokedAt[channelId] = mutationSeq
    dispatch(.remove(channelId: channelId))
  }

  private func filterUnrevoked(
    _ items: [ChannelSummary], startedSeq: UInt64
  ) -> [ChannelSummary] {
    items.filter { ch in
      guard let revokedSeq = revokedAt[ch.id] else { return true }
      return revokedSeq <= startedSeq
    }
  }

  /// Applies monotonic locally-known reads (including reads received before a channel was loaded)
  /// to incoming REST rows, flagging partial reads for one-shot follow-up reconciliation.
  private func applyKnownReads(
    _ items: [ChannelSummary]
  ) -> (channels: [ChannelSummary], needsFollowUp: Bool) {
    var needsFollowUp = false
    let updated = items.map { ch -> ChannelSummary in
      let serverRead = ch.lastReadMsgId
      if let serverRead {
        let prev = knownReadByChannel[ch.id] ?? 0
        if serverRead > prev {
          knownReadByChannel[ch.id] = serverRead
        }
      }
      guard let prevKnown = knownReadByChannel[ch.id],
        serverRead == nil || prevKnown > serverRead!
      else {
        return ch
      }
      let caughtUp = ch.lastMessage == nil || prevKnown >= ch.lastMessage!.id
      if !caughtUp && ch.unreadCount > 0
        && reconciledReadIds[ch.id]?.contains(prevKnown) != true
      {
        var reconciled = reconciledReadIds[ch.id] ?? BoundedIdSet()
        reconciled.insert(prevKnown)
        reconciledReadIds[ch.id] = reconciled
        needsFollowUp = true
      }
      var result = ch
      result.lastReadMsgId = prevKnown
      if caughtUp {
        result.unreadCount = 0
        result.unreadCountCapped = false
      }
      return result
    }
    return (updated, needsFollowUp)
  }

  /// Scrubs any REST preview whose message ID already has a local deletion tombstone, and flags
  /// non-last unread deletions for one-shot follow-up reconciliation.
  private func applyDeletionTombstones(
    _ items: [ChannelSummary]
  ) -> (channels: [ChannelSummary], needsFollowUp: Bool) {
    var needsFollowUp = false
    let scrubbed = items.map { ch -> ChannelSummary in
      guard let deleted = deletedMsgIds[ch.id] else { return ch }
      var result = ch
      if var msg = result.lastMessage, !msg.isDeleted, deleted.contains(msg.id) {
        if reconciledDeletedMsgIds[ch.id]?.contains(msg.id) != true {
          var reconciled = reconciledDeletedMsgIds[ch.id] ?? BoundedIdSet()
          reconciled.insert(msg.id)
          reconciledDeletedMsgIds[ch.id] = reconciled
          needsFollowUp = true
        }
        msg.isDeleted = true
        msg.content = ""
        result.lastMessage = msg
      }
      if result.unreadCount > 0 {
        let lastRead = result.lastReadMsgId ?? 0
        let lastMsgId = result.lastMessage?.id
        for delId in deleted.allIds
        where delId > lastRead && (lastMsgId == nil || delId <= lastMsgId!) {
          if reconciledDeletedMsgIds[ch.id]?.contains(delId) != true {
            var reconciled = reconciledDeletedMsgIds[ch.id] ?? BoundedIdSet()
            reconciled.insert(delId)
            reconciledDeletedMsgIds[ch.id] = reconciled
            needsFollowUp = true
          }
        }
      }
      return result
    }
    return (scrubbed, needsFollowUp)
  }

  private var hasInFlightChannelRest: Bool {
    activeRefreshToken != nil || activeLoadMoreToken != nil
  }

  private func trimDeletedTombstonesIfIdle() {
    guard !hasInFlightChannelRest else { return }
    for key in Array(deletedMsgIds.keys) {
      deletedMsgIds[key]?.trim(to: BoundedIdSet.defaultMaxTracked)
    }
  }

  private func applyReplayWithoutDoubleCount(
    base: [ChannelSummary], actions: [ChannelListAction]
  ) -> (channels: [ChannelSummary], ambiguous: Bool) {
    let baseById = Dictionary(uniqueKeysWithValues: base.map { ($0.id, $0) })
    var current = base
    var ambiguous = false
    for action in actions {
      if case .messageNew(let message, let currentUserId) = action {
        if let baseCh = baseById[message.channelId],
          let baseLast = baseCh.lastMessage,
          baseLast.id >= message.id
        {
          // Server snapshot already covers this message id (or a newer one);
          // skip incrementing unread to avoid double-counting. If an older
          // unread-eligible message arrived out of order, reconcile once.
          if message.id < baseLast.id
            && isUnreadEligible(
              message, currentUserId: currentUserId, lastReadMsgId: baseCh.lastReadMsgId)
            && reconciledOlderMsgIds[message.channelId]?.contains(message.id) != true
          {
            var reconciled = reconciledOlderMsgIds[message.channelId] ?? BoundedIdSet()
            reconciled.insert(message.id)
            reconciledOlderMsgIds[message.channelId] = reconciled
            ambiguous = true
          }
          continue
        }
      }
      current = channelListReducer(current, action)
    }
    return (current, ambiguous)
  }

  private func notifyChange() {
    for observer in Array(changeObservers.values) { observer() }
  }

  private func handle(_ event: ChatEvent) {
    guard !closed else { return }
    switch event.type {
    case "message.new":
      let message = Message(wire: event.payload)
      guard message.id > 0, !message.isDeleted else { return }
      let currentUserId = client.currentUserId
      guard message.isVisible(to: currentUserId) else { return }
      if deletedMsgIds[message.channelId]?.contains(message.id) == true { return }
      if seenMsgIds[message.channelId]?.contains(message.id) == true { return }
      var seen = seenMsgIds[message.channelId] ?? BoundedIdSet()
      if let evictedId = seen.insert(message.id) {
        seenEvictedMaxId[message.channelId] = max(
          seenEvictedMaxId[message.channelId] ?? 0, evictedId)
      }
      seenMsgIds[message.channelId] = seen

      if let target = channels.first(where: { $0.id == message.channelId }) {
        let highWater = serverHighWaterMsgId[message.channelId] ?? 0
        let evictedMax = seenEvictedMaxId[message.channelId] ?? 0
        if (highWater > 0 && message.id <= highWater)
          || (evictedMax > 0 && message.id <= evictedMax)
        {
          if message.id != highWater
            && isUnreadEligible(
              message, currentUserId: currentUserId, lastReadMsgId: target.lastReadMsgId)
            && reconciledOlderMsgIds[message.channelId]?.contains(message.id) != true
          {
            var reconciled = reconciledOlderMsgIds[message.channelId] ?? BoundedIdSet()
            reconciled.insert(message.id)
            reconciledOlderMsgIds[message.channelId] = reconciled
            scheduleSilentRefresh(resetWindow: false)
          }
        } else {
          dispatch(.messageNew(message: message, currentUserId: currentUserId))
        }
      } else {
        scheduleSilentRefresh(resetWindow: false)
      }
      if unreadSummary.capped || activeUnreadToken != nil
        || (message.type != "system" && !KithwireKeys.same(message.senderId, currentUserId))
      {
        scheduleUnreadRefresh()
      }

    case "message.updated":
      let channelId = event.payload["channel_id"].string
      guard let messageId = event.payload["id"].wireId else { return }
      dispatch(
        .messageUpdated(
          channelId: channelId,
          messageId: messageId,
          content: event.payload["content"].string,
          metadata: event.payload["metadata"].object,
          updatedAt: event.payload["updated_at"].string))
      scheduleSilentRefresh(resetWindow: false)
      scheduleUnreadRefresh()

    case "message.deleted":
      let channelId = event.payload["channel_id"].string
      guard let messageId = event.payload["id"].wireId else { return }
      var deleted = deletedMsgIds[channelId] ?? BoundedIdSet()
      let cap =
        hasInFlightChannelRest ? BoundedIdSet.inFlightMaxTracked : BoundedIdSet.defaultMaxTracked
      let evicted = deleted.insert(messageId, maxTracked: cap)
      deletedMsgIds[channelId] = deleted
      if evicted != nil && hasInFlightChannelRest {
        mutationSeq &+= 1
        deletedOverflowSeq = mutationSeq
      }
      if let target = channels.first(where: { $0.id == channelId }) {
        let hitLast = target.lastMessage?.id == messageId
        if hitLast {
          dispatch(.messageDeleted(channelId: channelId, messageId: messageId))
        }
        if hitLast || target.unreadCount > 0 {
          scheduleSilentRefresh(resetWindow: false)
        }
      }
      scheduleUnreadRefresh()

    case "read.updated":
      let channelId = event.payload["channel_id"].string
      let userId = event.payload["user_id"].string
      guard let lastReadMsgId = event.payload["last_read_msg_id"].wireId else { return }
      let currentUserId = client.currentUserId
      let target = channels.first(where: { $0.id == channelId })
      dispatch(
        .readUpdated(
          channelId: channelId,
          userId: userId,
          lastReadMsgId: lastReadMsgId,
          currentUserId: currentUserId))
      if KithwireKeys.same(userId, currentUserId) {
        knownReadByChannel[channelId] = max(knownReadByChannel[channelId] ?? 0, lastReadMsgId)
        if let lastMsg = target?.lastMessage, lastReadMsgId < lastMsg.id,
          (target?.unreadCount ?? 0) > 0
        {
          scheduleSilentRefresh(resetWindow: false)
        }
        scheduleUnreadRefresh()
      }

    case "channel.capabilities":
      let channelId = event.payload["channel_id"].string
      let capabilities = event.payload["capabilities"].array.compactMap {
        if case .string(let action) = $0 { action } else { nil }
      }
      if !capabilities.contains("channel.read") {
        markRevoked(channelId)
        scheduleUnreadRefresh()
        return
      }
      // Capability changes can reflect channel status transitions (e.g. ended/archived)
      // or restored read access; reconcile the loaded window authoritatively.
      revokedAt.removeValue(forKey: channelId)
      let known = channels.contains(where: { $0.id == channelId })
      if known {
        dispatch(.capabilities(channelId: channelId, capabilities: capabilities))
      }
      scheduleSilentRefresh(resetWindow: false)
      scheduleUnreadRefresh()

    case "participant.joined":
      let channelId = event.payload["channel_id"].string
      let participant = Participant(wire: event.payload)
      if let target = channels.first(where: { $0.id == channelId }) {
        dispatch(.participantJoined(channelId: channelId, participant: participant))
        if target.participants.count < target.participantCount {
          scheduleSilentRefresh(resetWindow: false)
        }
      } else if KithwireKeys.same(participant.userId, client.currentUserId) {
        revokedAt.removeValue(forKey: channelId)
        scheduleSilentRefresh(resetWindow: false)
      }
      if KithwireKeys.same(participant.userId, client.currentUserId) {
        scheduleUnreadRefresh()
      }

    case "participant.updated":
      let channelId = event.payload["channel_id"].string
      let participant = Participant(wire: event.payload)
      dispatch(.participantUpdated(channelId: channelId, participant: participant))

    case "participant.left":
      let channelId = event.payload["channel_id"].string
      let userId = event.payload["user_id"].string
      let currentUserId = client.currentUserId
      if KithwireKeys.same(userId, currentUserId) {
        markRevoked(channelId)
        scheduleUnreadRefresh()
        return
      }
      let target = channels.first(where: { $0.id == channelId })
      dispatch(
        .participantLeft(channelId: channelId, userId: userId, currentUserId: currentUserId))
      if let target, target.participants.count < target.participantCount {
        scheduleSilentRefresh(resetWindow: false)
      }

    case "connection.state":
      guard let state = ConnectionState(rawValue: event.payload.string) else { return }
      if state == .connected {
        // Reconcile the full loaded window on connect/reconnect.
        scheduleSilentRefresh(resetWindow: false)
        scheduleUnreadRefresh()
      }

    case "identity.reset":
      cancelScheduledRefreshes()
      cancelBackgroundTasks()
      identityVersion &+= 1
      paginationEpoch &+= 1
      activeRefreshToken = nil
      activeLoadMoreToken = nil
      activeUnreadToken = nil
      refreshDirty = false
      refreshDirtyResetWindow = false
      refreshReplay = []
      unreadDirty = false
      nextCursor = nil
      pagesLoaded = 1
      revokedAt.removeAll()
      seenMsgIds.removeAll()
      seenEvictedMaxId.removeAll()
      deletedMsgIds.removeAll()
      reconciledDeletedMsgIds.removeAll()
      knownReadByChannel.removeAll()
      reconciledReadIds.removeAll()
      serverHighWaterMsgId.removeAll()
      reconciledOlderMsgIds.removeAll()
      deletedOverflowSeq = 0
      lastErrorFromLoadMore = false
      let reason = IdentityReset(rawValue: event.payload.string)
      if reason == .unauthorized {
        channels = []
        unreadSummary = .zero
        unreadError = KithwireError.unauthorized
        isLoading = false
        isLoadingMore = false
        hasMore = false
        error = KithwireError.unauthorized
        notifyChange()
        return
      }
      channels = []
      unreadSummary = .zero
      unreadError = nil
      isLoading = true
      isLoadingMore = false
      hasMore = false
      error = nil
      notifyChange()
      spawnBackgroundTask { [weak self] in await self?.refresh() }

    default:
      break
    }
  }
}
