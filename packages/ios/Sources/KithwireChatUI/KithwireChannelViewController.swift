#if canImport(UIKit)
  import UIKit
  import SwiftUI
  import PhotosUI
  import UniformTypeIdentifiers
  import SafariServices
  import AVKit
  import QuickLook
  import KithwireChat

  @MainActor
  open class KithwireChannelViewController: UIViewController, UITableViewDataSource,
    UITableViewDelegate, KithwireChannelListDelegate, KithwireChannelListDataSource,
    UIDocumentPickerDelegate, PHPickerViewControllerDelegate, QLPreviewControllerDataSource
  {
    public let client: KithwireChatClient
    public let channelId: String
    public var theme: KithwireTheme = .standard() { didSet { if isViewLoaded { applyTheme() } } }
    public var strings = KithwireStringSet()
    public var icons = KithwireIconSet()
    public var cards: CardRegistry
    /// While true the composer keeps its draft but sends nothing, for a product whose Agent answers
    /// one Message at a time.
    public var sendsHeld = false { didSet { if isViewLoaded { updateSendState() } } }
    /// Whether a long press on a Message offers Reply, Edit and Delete.
    public var messageMenuEnabled = true
    public let header = KithwireModuleSet.header.init(), list = KithwireModuleSet.list.init(),
      input = KithwireModuleSet.input.init()
    public let empty = KithwireModuleSet.statusEmpty.init(),
      loading = KithwireModuleSet.statusLoading.init()
    private var parentById: [Int64: Message] = [:]
    public var channelMessages: [Message] = [] {
      didSet {
        parentById = Self.indexParents(channelMessages)
        var names: [UserKey: String] = [:]
        for message in channelMessages {
          if let name = message.senderDisplayName { names[UserKey(message.senderId)] = name }
        }
        senderNames = names
      }
    }
    private let newMessages = UIButton(type: .system)
    private let rootStack = UIStackView()
    private let headerDivider = UIView()
    let inputDivider = UIView(), inputBackdrop = UIView()
    private var expandedReasoning: Set<String> = [], expandedActivity: Set<String> = []
    private var rowHeights: [String: CGFloat] = [:]
    private var lastTableWidth: CGFloat = 0
    private var observer: UUID?, updates: Task<Void, Never>?, typingTask: Task<Void, Never>?
    /// The channel's Agent participants: the only senders presented as Agents.
    public internal(set) var agentIds: AgentSet = []
    /// Where `agentIds` come from: the channel snapshot and the participant events since.
    private lazy var agents = ChannelAgents(channelId: channelId)
    /// The identity whose channel the screen shows, and the one a file selection was started for.
    private var shownEpoch: UInt64?, pickingEpoch: UInt64?
    private var hasMore = true, fetching = false
    private enum HistoryState { case loading, loaded, unavailable }
    private var historyState: HistoryState = .loading
    /// Whether the list rests on its newest message as messages arrive and its height changes.
    /// It does until the reader scrolls away from the end; a send, New messages or scrolling back
    /// restores it. Layout moves the offset too, so the offset alone cannot tell.
    private var followsNewest = true
    /// The top of a surviving message relative to the viewport while reading older history.
    private var readingAnchor: (path: IndexPath, top: CGFloat)?
    private var isUpdatingRows = false
    private var scrollingToTop = false
    private let notice = UIStackView(), noticeLabel = UILabel(), noticeButtons = UIStackView()
    private var failedSendID: String?
    private enum Read { case channel, earlier }
    private var interruptedRead: Read?
    private var connections = 0, latestLoad = 0
    private var previewFile: URL?
    private var pendingActions: Set<Int64> = []
    private var actionErrors: [Int64: String] = [:]
    private var reply: Message?, editingMessage: Message?
    /// Each reader's last read message, keyed by the bytes of the user id (`UserKey`).
    private var readers: [UserKey: Int64] = [:], typing: Set<String> = []
    private var participantNames: [UserKey: String] = [:]
    private var senderNames: [UserKey: String] = [:]
    private var reconnecting = false
    public init(client: KithwireChatClient, channelId: String, cards: CardRegistry? = nil) {
      self.client = client
      self.channelId = channelId
      self.cards = cards ?? CardRegistry()
      super.init(nibName: nil, bundle: nil)
    }
    public required init?(coder: NSCoder) { fatalError("Use init(client:channelId:)") }
    open override var preferredStatusBarStyle: UIStatusBarStyle {
      let style =
        overrideUserInterfaceStyle == .unspecified
        ? traitCollection.userInterfaceStyle : overrideUserInterfaceStyle
      return style == .dark ? .lightContent : .darkContent
    }
    open override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
      super.traitCollectionDidChange(previousTraitCollection)
      let sizeChanged =
        previousTraitCollection?.preferredContentSizeCategory
        != traitCollection.preferredContentSizeCategory
      if sizeChanged {
        rowHeights = [:]
        if isViewLoaded {
          list.table.reloadData()
        }
      }
      if previousTraitCollection?.hasDifferentColorAppearance(comparedTo: traitCollection) == true {
        input.textField.layer.borderColor =
          theme.palette.controlBorder.resolvedColor(with: traitCollection).cgColor
        updateSendState()
        setNeedsStatusBarAppearanceUpdate()
        navigationController?.setNeedsStatusBarAppearanceUpdate()
        list.table.reloadData()
      }
    }
    open override func viewDidLoad() {
      super.viewDidLoad()
      header.titleLabel.text = strings.channel
      header.avatarLabel.text = kithwireInitials(strings.channel)
      header.statusLabel.text = strings.conversation
      list.table.register(KithwireTextMessageCell.self, forCellReuseIdentifier: "kithwire.text")
      list.table.register(
        KithwireImageMessageCell.self, forCellReuseIdentifier: "kithwire.file.image")
      list.table.register(
        KithwireVideoMessageCell.self, forCellReuseIdentifier: "kithwire.file.video")
      list.table.register(KithwireFileMessageCell.self, forCellReuseIdentifier: "kithwire.file")
      list.table.register(KithwireSystemMessageCell.self, forCellReuseIdentifier: "kithwire.system")
      list.table.register(KithwireCustomCardCell.self, forCellReuseIdentifier: "kithwire.custom")
      list.table.dataSource = self
      list.table.delegate = self
      list.messageDelegate = self
      list.messageDataSource = self
      let hairline = 1.0 / max(UIScreen.main.scale, 1.0)
      headerDivider.heightAnchor.constraint(equalToConstant: hairline).isActive = true
      inputDivider.heightAnchor.constraint(equalToConstant: hairline).isActive = true
      [notice, list, inputDivider, input].forEach(rootStack.addArrangedSubview)
      rootStack.axis = .vertical
      rootStack.translatesAutoresizingMaskIntoConstraints = false
      inputBackdrop.translatesAutoresizingMaskIntoConstraints = false
      inputBackdrop.isUserInteractionEnabled = false
      view.addSubview(inputBackdrop)
      view.addSubview(rootStack)
      attachHeader()
      newMessages.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(newMessages)
      let backdropTop = inputBackdrop.topAnchor.constraint(equalTo: input.topAnchor)
      backdropTop.priority = UILayoutPriority(999)
      NSLayoutConstraint.activate([
        inputBackdrop.leadingAnchor.constraint(equalTo: view.leadingAnchor),
        inputBackdrop.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        backdropTop,
        inputBackdrop.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        rootStack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
        rootStack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
        rootStack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
        rootStack.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        newMessages.centerXAnchor.constraint(equalTo: list.centerXAnchor),
        newMessages.bottomAnchor.constraint(equalTo: list.bottomAnchor, constant: -12),
        newMessages.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      ])
      notice.axis = .vertical
      notice.spacing = 8
      notice.isLayoutMarginsRelativeArrangement = true
      notice.layoutMargins = UIEdgeInsets(top: 12, left: 20, bottom: 12, right: 20)
      noticeLabel.numberOfLines = 0
      noticeLabel.font = theme.captionReaderFont
      noticeLabel.adjustsFontForContentSizeCategory = true
      notice.addArrangedSubview(noticeLabel)
      noticeButtons.spacing = 8
      noticeButtons.distribution = .fillEqually
      notice.addArrangedSubview(noticeButtons)
      notice.isHidden = true
      applyStringsAndIcons()
      input.sendButton.addAction(
        UIAction { [weak self] _ in self?.send() }, for: .touchUpInside)
      input.attachButton.addTarget(self, action: #selector(attach), for: .touchUpInside)
      input.textField.onTextChange = { [weak self] in self?.textChanged() }
      input.cancelButton.addTarget(self, action: #selector(cancelMode), for: .touchUpInside)
      newMessages.setTitle(strings.newMessages, for: .normal)
      newMessages.isHidden = true
      newMessages.addAction(
        UIAction { [weak self] _ in self?.scrollToBottom() }, for: .touchUpInside)
      list.onTableLayout { [weak self] resized, offsetOnly in
        guard let self else { return }
        if offsetOnly && (!self.followsNewest || UIAccessibility.isVoiceOverRunning) { return }
        self.listDidLayout(resized: resized)
      }
      // Keep the status outside the table so it remains readable when we hide the entire
      // history, including cached cells and their accessibility actions.
      empty.isHidden = true
      empty.translatesAutoresizingMaskIntoConstraints = false
      list.addSubview(empty)
      NSLayoutConstraint.activate([
        empty.topAnchor.constraint(equalTo: list.topAnchor),
        empty.bottomAnchor.constraint(equalTo: list.bottomAnchor),
        empty.leadingAnchor.constraint(equalTo: list.leadingAnchor),
        empty.trailingAnchor.constraint(equalTo: list.trailingAnchor),
      ])
      list.table.backgroundView = loading
      applyTheme()
    }
    /// The view controller directly managed by the enclosing `UINavigationController`
    /// (either `self` when pushed in UIKit or the `UIHostingController` when wrapped in SwiftUI).
    private var navigationHost: UIViewController? {
      var current: UIViewController = self
      while let parent = current.parent {
        if parent is UINavigationController { return current }
        current = parent
      }
      return nil
    }
    private var headerInNavigationBar: Bool {
      navigationHost?.navigationItem.titleView === header
    }
    private func attachHeader() {
      if let host = navigationHost {
        // Pushed (directly or via SwiftUI UIHostingController): the header becomes the
        // navigation bar's self-sizing title view so there is never a second header below it.
        if rootStack.arrangedSubviews.contains(header) || header.superview === rootStack {
          rootStack.removeArrangedSubview(header)
          header.removeFromSuperview()
        }
        if rootStack.arrangedSubviews.contains(headerDivider)
          || headerDivider.superview === rootStack
        {
          rootStack.removeArrangedSubview(headerDivider)
          headerDivider.removeFromSuperview()
        }
        header.translatesAutoresizingMaskIntoConstraints = false
        header.directionalLayoutMargins = .zero
        header.maximumContentSizeCategory = .extraLarge
        header.backgroundColor = .clear
        if host.navigationItem.titleView !== header {
          host.navigationItem.titleView = header
        }
      } else {
        header.directionalLayoutMargins = NSDirectionalEdgeInsets(
          top: 4, leading: 20, bottom: 4, trailing: 20)
        header.maximumContentSizeCategory = .unspecified
        header.backgroundColor = theme.palette.surface
        if !rootStack.arrangedSubviews.contains(header) {
          rootStack.insertArrangedSubview(header, at: 0)
        }
        if !rootStack.arrangedSubviews.contains(headerDivider) {
          rootStack.insertArrangedSubview(headerDivider, at: 1)
        }
      }
    }
    open override func didMove(toParent parent: UIViewController?) {
      super.didMove(toParent: parent)
      if parent != nil, isViewLoaded {
        attachHeader()
      }
    }
    private func updateInputBottomPadding() {
      // Keep 8 pt below the composer, counting the safe area towards it while no keyboard is up.
      // The guide can trail a changed safe area by a few points, which is not a keyboard.
      let padding: CGFloat = 8
      let guideHeight = view.keyboardLayoutGuide.layoutFrame.height
      let keyboardOpen = guideHeight > view.safeAreaInsets.bottom + padding
      let targetBottom = keyboardOpen ? -padding : -max(0, padding - guideHeight)
      if let constraint = input.bottomPaddingConstraint, constraint.constant != targetBottom {
        constraint.constant = targetBottom
      }
    }
    open override func viewSafeAreaInsetsDidChange() {
      super.viewSafeAreaInsetsDidChange()
      updateInputBottomPadding()
    }
    open override func viewDidLayoutSubviews() {
      super.viewDidLayoutSubviews()
      updateInputBottomPadding()
    }
    private var readerIsScrolling: Bool {
      let table = list.table
      return scrollingToTop || table.isTracking || table.isDragging || table.isDecelerating
    }
    private var bottomOffset: CGFloat {
      let table = list.table
      return max(
        -table.adjustedContentInset.top,
        table.contentSize.height - table.bounds.height + table.adjustedContentInset.bottom)
    }
    private func listDidLayout(resized: Bool) {
      let table = list.table
      if table.bounds.width > 0, abs(table.bounds.width - lastTableWidth) > 0.5 {
        lastTableWidth = table.bounds.width
        rowHeights.removeAll()
      }
      guard !isUpdatingRows, !readerIsScrolling else { return }
      // Dismissing the keyboard can expose the end of the conversation again.
      if resized && bottomOffset <= table.contentOffset.y + 0.5 { followNewest() }
      restorePosition()
    }
    private func followNewest() {
      readingAnchor = nil
      followsNewest = true
      newMessages.isHidden = true
    }
    /// Use actual geometry on each layout pass. Do not start another layout from this callback.
    private func restorePosition() {
      let table = list.table
      guard !readerIsScrolling, table.bounds.height > 0, !channelMessages.isEmpty else { return }
      let start = -table.adjustedContentInset.top
      let end = bottomOffset
      if end <= start { followNewest() }
      let target: CGFloat
      if followsNewest {
        // A tall last row may fit only without the decorative gap below it.
        let last = IndexPath(row: channelMessages.count - 1, section: 0)
        let row = table.rectForRow(at: last)
        let padding = min(16, max(0, table.contentInset.bottom))
        target = row.height <= table.bounds.height ? max(end - padding, min(end, row.minY)) : end
      } else if let anchor = readingAnchor, anchor.path.row < table.numberOfRows(inSection: 0) {
        target = min(end, max(start, table.rectForRow(at: anchor.path).minY - anchor.top))
      } else {
        return
      }
      if abs(table.contentOffset.y - target) > 0.5 {
        table.setContentOffset(CGPoint(x: table.contentOffset.x, y: target), animated: false)
      }
    }
    open override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      attachHeader()
      if followsNewest { restorePosition() }
    }
    open override func viewWillAppear(_ animated: Bool) {
      super.viewWillAppear(animated)
      attachHeader()
      observer = client.onEvent { [weak self] in self?.event($0) }
      // While hidden the screen heard no identity.reset: another identity may have signed in.
      if let shownEpoch, shownEpoch != client.identityEpoch { return identityReset() }
      shownEpoch = client.identityEpoch
      followMessages()
      loadInitial()
    }
    /// Follows the current identity's collection of the channel.
    private func followMessages() {
      updates?.cancel()
      updates = Task { [weak self] in
        guard let self else { return }
        let collection = client.messages(channelId: channelId)
        for await messages in collection.updates(bufferingPolicy: .bufferingNewest(1)) {
          if Task.isCancelled { break }
          messagesChanged(messages)
        }
      }
    }
    /// Another identity signed in: nothing of the previous one stays on screen.
    private func identityReset() {
      typingTask?.cancel()
      typingTask = nil
      followNewest()
      channelMessages = []
      readers = [:]
      typing = []
      participantNames = [:]
      // The channel's title was read as the previous identity; the next read may fail.
      header.titleLabel.text = strings.channel
      header.avatarLabel.text = kithwireInitials(strings.channel)
      agentIds = []
      agents = ChannelAgents(channelId: channelId)
      pendingActions = []
      actionErrors = [:]
      expandedReasoning = []
      expandedActivity = []
      rowHeights = [:]
      cancelMode()
      // The draft, a file being chosen and a notice (with its retry) were the previous identity's.
      shownEpoch = client.identityEpoch
      pickingEpoch = nil
      input.textField.text = ""
      updateSendState()
      clearNotice()
      hasMore = true
      historyState = .loading
      list.table.reloadData()
      refreshHeaderStatus()
      followMessages()
      loadInitial()
    }
    private func publishParticipants() {
      var names: [UserKey: String] = [:]
      for member in agents.participants {
        names[UserKey(member.userId)] = profileName(member.nickname, for: member.userId)
      }
      let namesChanged = names != participantNames
      let previous = agentIds
      participantNames = names
      agentIds = agents.ids
      refreshHeaderStatus()
      guard namesChanged || previous != agentIds else { return }
      // Quotes and card answers can reference someone other than the row's sender.
      if namesChanged { rowHeights.removeAll() }
      let rows = (list.table.indexPathsForVisibleRows ?? []).filter {
        guard $0.row < channelMessages.count else { return false }
        let sender = channelMessages[$0.row].senderId
        return namesChanged || previous.contains(sender) != agentIds.contains(sender)
      }
      if !rows.isEmpty { list.table.reloadRows(at: rows, with: .none) }
    }
    private func messagesChanged(_ messages: [Message]) {
      let previous = channelMessages
      let previousNames = senderNames
      // The table still lists `previous`: these are the messages the reader has on screen.
      let visibleRows = (list.table.indexPathsForVisibleRows ?? []).map(\.row).sorted()
      let onScreen = visibleRows.filter { previous.indices.contains($0) }.map { previous[$0] }
      let next = messages.filter { $0.isVisible(to: client.currentUserId) }
      // Resolve the position when the rows actually change. The reader may have moved since
      // an earlier page was requested. Numeric offsets also include unrelated arrivals below.
      if !followsNewest {
        // A new predecessor can remove the first cell's date or sender label.
        // Keep the next visible cell fixed so the text stays under the reader's eye.
        if visibleRows.starts(with: [0, 1]), previous.count > 1,
          let first = next.firstIndex(where: { isSameMessage(previous[0], $0) }),
          first > 0, next.indices.contains(first + 1), isSameMessage(previous[1], next[first + 1])
        {
          let path = IndexPath(row: 1, section: 0)
          readingAnchor = (path, list.table.rectForRow(at: path).minY - list.table.bounds.minY)
        }
        // Keep the same message through a multi-part prepend. For an arrival below
        // the viewport, use the position that actually settled after the last drag.
        if let anchor = readingAnchor, previous.indices.contains(anchor.path.row),
          let row = next.firstIndex(where: { isSameMessage(previous[anchor.path.row], $0) }),
          row != anchor.path.row || visibleRows.contains(row)
        {
          let top =
            row == anchor.path.row
            ? list.table.rectForRow(at: anchor.path).minY - list.table.bounds.minY
            : anchor.top
          readingAnchor = (IndexPath(row: row, section: 0), top)
        } else {
          readingAnchor = nil
          for row in visibleRows where previous.indices.contains(row) {
            if let newRow = next.firstIndex(where: { isSameMessage(previous[row], $0) }) {
              let oldPath = IndexPath(row: row, section: 0)
              let top = list.table.rectForRow(at: oldPath).minY - list.table.bounds.minY
              readingAnchor = (IndexPath(row: newRow, section: 0), top)
              break
            }
          }
        }
      }
      channelMessages = next
      updateRows(from: previous, previousNames: previousNames)
      refreshHeaderStatus()
      refreshHistoryBackground()
      list.table.layoutIfNeeded()
      restorePosition()
      if followsNewest {
        if let last = messages.last(where: { $0.id > 0 }), view.window != nil {
          client.markAsRead(channelId, id: last.id)
        }
      } else if listsNews(since: previous, below: onScreen) {
        newMessages.isHidden = false
      }
    }
    /// Whether two entries are the same message: by its id once the gateway gave it one, else as
    /// the send of its sender it still is. A `clientMsgId` alone is not enough: it is unique per
    /// sender only.
    private func isSameMessage(_ a: Message, _ b: Message) -> Bool {
      if a.id > 0 && a.id == b.id { return true }
      return !a.clientMsgId.isEmpty && a.isSent(by: b.senderId)
        && KithwireKeys.same(a.clientMsgId, b.clientMsgId)
    }
    /// Whether the list now holds a message that `previous` did not, below the rows the reader had
    /// `onScreen`. News need not be the last row (unsent messages and Streams stay below confirmed
    /// messages); edits and earlier pages are not news.
    private func listsNews(since previous: [Message], below onScreen: [Message]) -> Bool {
      var lowest = -1
      for row in onScreen.reversed() {
        if let index = channelMessages.lastIndex(where: { isSameMessage($0, row) }) {
          lowest = index
          break
        }
      }
      let ids = Set(previous.filter { $0.id > 0 }.map(\.id))
      let maxPreviousId = previous.lazy.filter { $0.id > 0 }.map(\.id).max() ?? 0
      let sends = Set(
        previous.filter { !$0.clientMsgId.isEmpty }.map { $0.senderId + "\u{0}" + $0.clientMsgId })
      return channelMessages[(lowest + 1)...].contains { message in
        if message.id > 0 {
          return message.id > maxPreviousId && !ids.contains(message.id)
        }
        return message.clientMsgId.isEmpty
          || !sends.contains(message.senderId + "\u{0}" + message.clientMsgId)
      }
    }
    private func refreshVisibleDetails() {
      for index in list.table.indexPathsForVisibleRows ?? []
      where index.row < channelMessages.count {
        if let cell = list.table.cellForRow(at: index) as? KithwireTextMessageCell {
          updateDetail(cell, row: index.row)
        }
      }
    }
    /// Detail text shared by row rendering and `read.updated`: a row grouped with the next
    /// message shows only "Edited" (or nothing); other rows show time, edit and read state.
    private func updateDetail(_ cell: KithwireTextMessageCell, row: Int) {
      let m = channelMessages[row]
      let next = row + 1 < channelMessages.count ? channelMessages[row + 1] : nil
      let groupedNext = shouldGroup(m, next)
      let edited = m.type == "text" && !m.updatedAt.isEmpty && m.updatedAt != m.createdAt
      cell.detailLabel.isHidden = groupedNext && !edited
      if groupedNext && edited {
        cell.detailLabel.text = strings.edited
      } else if m.isSent(by: client.currentUserId) && m.id > 0
        && readers.contains(where: {
          $0.key != UserKey(client.currentUserId) && $0.value >= m.id
        })
      {
        cell.detailLabel.text = [
          KithwireTextMessageCell.messageTime(m.createdAt), edited ? strings.edited : "",
          strings.read,
        ].filter { !$0.isEmpty }.joined(separator: " · ")
      }
    }
    /// Live messages can include a profile. REST history relies on the channel directory.
    private func displayName(for userId: String) -> String? {
      let key = UserKey(userId)
      return senderNames[key] ?? participantNames[key]
    }
    private func withDisplayName(_ message: Message) -> Message {
      guard let name = displayName(for: message.senderId) else { return message }
      var row = message
      row.sender["nickname"] = .string(name)
      return row
    }
    private func refreshHeaderStatus() {
      header.statusLabel.textColor = theme.palette.textMuted
      if client.connectionState == .unauthorized {
        header.statusLabel.text = strings.conversation
      } else if reconnecting {
        header.statusLabel.text = strings.reconnecting
        header.statusLabel.textColor = theme.palette.warning
      } else if !typing.isEmpty {
        header.statusLabel.text = typing.sorted().map {
          (displayName(for: $0) ?? $0) + " " + strings.typing
        }.joined(separator: ", ")
      } else {
        let names = agents.participants.compactMap { member -> String? in
          guard !KithwireKeys.same(member.userId, client.currentUserId) else { return nil }
          return displayName(for: member.userId)
        }
        header.statusLabel.text =
          names.isEmpty ? strings.conversation : names.joined(separator: ", ")
      }
    }
    private func reloadMessage(_ id: Int64) {
      guard let row = channelMessages.firstIndex(where: { $0.id == id }) else { return }
      list.table.reloadRows(at: [IndexPath(row: row, section: 0)], with: .none)
    }
    /// What makes a row the same row across updates: a pending message keeps its `clientMsgId`
    /// when it is confirmed. Keys can repeat (a `clientMsgId` is unique per sender, not per
    /// channel), so nothing may look a row up by its key alone.
    private func rowKey(_ message: Message) -> String {
      message.clientMsgId.isEmpty ? "id:\(message.id)" : "client:\(message.clientMsgId)"
    }
    private struct ParentQuoteSummary: Equatable {
      let sender: String
      let content: String
      let isDeleted: Bool
      init(_ message: Message) {
        self.sender = message.senderDisplayName ?? message.senderId
        self.content = message.content
        self.isDeleted = message.isDeleted
      }
    }
    private static func indexParents(_ messages: [Message]) -> [Int64: Message] {
      var map: [Int64: Message] = [:]
      map.reserveCapacity(messages.count)
      for message in messages where message.id > 0 {
        map[message.id] = message
      }
      return map
    }
    private func heightCacheKey(_ message: Message) -> String {
      message.id > 0
        ? "id:\(message.id)" : "pending:\(message.senderId)\u{0}\(message.clientMsgId)"
    }
    func updateRows(from previous: [Message], previousNames: [UserKey: String]? = nil) {
      // Load the first page without a batch animation based on estimated heights.
      if previous.isEmpty {
        list.table.reloadData()
        return
      }
      let changes = channelMessages.map(rowKey).difference(from: previous.map(rowKey))
      var removed = Set<Int>()
      var inserted = Set<Int>()
      for change in changes {
        switch change {
        case .remove(let offset, _, _): removed.insert(offset)
        case .insert(let offset, _, _): inserted.insert(offset)
        }
      }
      let oldReplies = SuggestedReplies.of(previous, agentIds: agentIds)
      let newReplies = SuggestedReplies.of(channelMessages, agentIds: agentIds)
      let oldParents = Self.indexParents(previous)
      let newParents = parentById
      // The rows the difference keeps are in the same order in both lists, so the nth kept row
      // before is the nth kept row after, whatever their keys.
      let kept = zip(
        previous.indices.filter { !removed.contains($0) },
        channelMessages.indices.filter { !inserted.contains($0) })
      // A new sender profile also updates existing rows, quotes and card answers.
      func nameChanged(_ message: Message) -> Bool {
        guard let previousNames else { return false }
        func changed(_ id: String) -> Bool {
          let key = UserKey(id)
          return previousNames[key] != senderNames[key]
        }
        if changed(message.senderId) { return true }
        if let parent = message.parentId.flatMap({ newParents[$0] }), changed(parent.senderId) {
          return true
        }
        if let last = message.metadata["_actions"]?.array.last {
          return changed(last["user_id"].string)
        }
        return false
      }
      let changed = kept.filter { old, new in
        let oldPrevious = old > 0 ? previous[old - 1] : nil
        let newPrevious = new > 0 ? channelMessages[new - 1] : nil
        let oldNext = old + 1 < previous.count ? previous[old + 1] : nil
        let newNext = new + 1 < channelMessages.count ? channelMessages[new + 1] : nil
        let oldParent = previous[old].parentId.flatMap { oldParents[$0] }.map(
          ParentQuoteSummary.init)
        let newParent = channelMessages[new].parentId.flatMap { newParents[$0] }.map(
          ParentQuoteSummary.init)
        return previous[old] != channelMessages[new] || oldPrevious != newPrevious
          || nameChanged(channelMessages[new])
          || shouldGroup(previous[old], oldNext) != shouldGroup(channelMessages[new], newNext)
          || oldParent != newParent
          || (oldNext == nil ? oldReplies : []) != (newNext == nil ? newReplies : [])
      }
      for old in removed where previous.indices.contains(old) {
        rowHeights.removeValue(forKey: heightCacheKey(previous[old]))
      }
      for (old, new) in changed {
        if previous.indices.contains(old) {
          rowHeights.removeValue(forKey: heightCacheKey(previous[old]))
        }
        if channelMessages.indices.contains(new) {
          rowHeights.removeValue(forKey: heightCacheKey(channelMessages[new]))
        }
      }
      func rows<Indices: Sequence>(_ indices: Indices) -> [IndexPath] where Indices.Element == Int {
        indices.map { IndexPath(row: $0, section: 0) }
      }
      guard !removed.isEmpty || !inserted.isEmpty || !changed.isEmpty else { return }
      isUpdatingRows = true
      defer { isUpdatingRows = false }
      UIView.performWithoutAnimation {
        if !removed.isEmpty || !inserted.isEmpty {
          list.table.performBatchUpdates {
            list.table.deleteRows(at: rows(removed), with: .none)
            list.table.insertRows(at: rows(inserted), with: .none)
          }
        }
        if !changed.isEmpty {
          list.table.reloadRows(at: rows(changed.map { $0.1 }), with: .none)
        }
      }
    }
    private func retryRead(_ read: Read) {
      switch read {
      case .channel: loadInitial()
      case .earlier: loadEarlierMessages()
      }
    }
    /// Only a transport failure during a channel read can be retried on reconnect.
    private func readFailed(_ error: Error, read: Read, started: Int) {
      guard !(error is RequestSupersededError) else { return }
      if read == .earlier && interruptedRead == .channel { return }
      let transient: Bool
      switch (error as? URLError)?.code {
      case .networkConnectionLost, .notConnectedToInternet, .timedOut, .cannotConnectToHost,
        .cannotFindHost, .dnsLookupFailed:
        transient = true
      default: transient = false
      }
      // The socket may have recovered before this request reported the interruption.
      if transient && started != connections && client.connectionState == .connected {
        retryRead(read)
        return
      }
      show(error, retry: { [weak self] in self?.retryRead(read) })
      if transient { interruptedRead = read }
    }
    // An empty collection can arrive before the request finishes or after a refusal.
    // Only a successful read establishes that the conversation is empty.
    private func refreshHistoryBackground() {
      let expired = client.connectionState == .unauthorized
      let waiting = !expired && channelMessages.isEmpty && historyState == .loading
      let hideHistory = expired || (channelMessages.isEmpty && !waiting)
      list.table.backgroundView = waiting ? loading : nil
      list.table.isHidden = hideHistory
      list.table.accessibilityElementsHidden = hideHistory
      empty.isHidden = !(expired || (channelMessages.isEmpty && historyState == .loaded))
    }
    private func loadInitial() {
      // A terminal refusal cannot recover by retrying a history request.
      let expired = client.connectionState == .unauthorized
      input.isHidden = expired
      inputDivider.isHidden = expired
      inputBackdrop.isHidden = expired
      empty.label.text = expired ? strings.sessionEnded : strings.empty
      if expired {
        view.endEditing(true)
        latestLoad = -1
        historyState = .unavailable
        clearNotice()
        refreshHistoryBackground()
        return
      }
      if interruptedRead == .channel { clearNotice() }
      let started = connections
      historyState = .loading
      refreshHistoryBackground()
      // Participant events that arrive while the GET is on its way apply on top of its answer.
      let load = agents.beginLoad()
      latestLoad = load
      Task {
        do {
          let channel = try await client.getChannel(channelId)
          // An answer older than one already applied leaves the newer one's members and title.
          if agents.finishLoad(load, participants: channel.participants) {
            publishParticipants()
            header.titleLabel.text = channel.metadata["name"]?.string ?? strings.channel
            header.avatarLabel.text = String((header.titleLabel.text ?? strings.channel).prefix(1))
              .uppercased()
          }
          let receipts = try await client.getReadReceipts(channelId)
          for r in receipts["receipts"].array {
            readers[UserKey(r["user_id"].string)] = r["last_read_msg_id"].int
          }
          // Cached messages may already be visible and unchanged by the history response.
          refreshVisibleDetails()
          let page = try await client.getMessages(channelId)
          guard latestLoad == load else { return }
          hasMore = page.hasMore
          historyState = .loaded
          refreshHistoryBackground()
        } catch {
          agents.finishLoad(load, participants: nil)
          guard latestLoad == load else { return }
          historyState = .unavailable
          refreshHistoryBackground()
          readFailed(error, read: .channel, started: started)
        }
      }
    }
    open override func viewDidDisappear(_ animated: Bool) {
      super.viewDidDisappear(animated)
      updates?.cancel()
      updates = nil
      typingTask?.cancel()
      client.stopTyping(channelId)
      if let observer { client.removeObserver(observer) }
      observer = nil
    }
    public func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
      channelMessages.count
    }
    public func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath)
      -> UITableViewCell
    {
      let m = withDisplayName(channelMessages[indexPath.row])
      let senderIsAgent = agentIds.contains(m.senderId)
      let reuseId: String
      let cellType: KithwireTextMessageCell.Type
      switch m.resolvedType {
      case "file.image":
        reuseId = "kithwire.file.image"
        cellType = KithwireImageMessageCell.self
      case "file.video":
        reuseId = "kithwire.file.video"
        cellType = KithwireVideoMessageCell.self
      case "file":
        reuseId = "kithwire.file"
        cellType = KithwireFileMessageCell.self
      case "system":
        reuseId = "kithwire.system"
        cellType = KithwireSystemMessageCell.self
      case "custom":
        reuseId = "kithwire.custom"
        cellType = KithwireCustomCardCell.self
      default:
        reuseId = "kithwire.text"
        cellType = KithwireTextMessageCell.self
      }
      let cell: KithwireTextMessageCell
      if indexPath.row < tableView.numberOfRows(inSection: indexPath.section),
        let dequeued = tableView.dequeueReusableCell(withIdentifier: reuseId, for: indexPath)
          as? KithwireTextMessageCell
      {
        cell = dequeued
      } else if let reused = tableView.dequeueReusableCell(withIdentifier: reuseId)
        as? KithwireTextMessageCell
      {
        cell = reused
      } else {
        cell = cellType.init(style: .default, reuseIdentifier: reuseId)
      }
      let previous = indexPath.row > 0 ? channelMessages[indexPath.row - 1] : nil
      let parent = m.parentId.flatMap { parentById[$0] }.map(withDisplayName)
      let own = m.isSent(by: client.currentUserId)
      cell.onOpenLink = { [weak self] in self?.openLink($0) }
      cell.configure(
        m, own: own, grouped: shouldGroup(previous, m), theme: theme, strings: strings,
        senderIsAgent: senderIsAgent, parentMessage: parent)
      // Separators use the local calendar day, the same rule `shouldGroup` applies.
      let day = KithwireMessageTime.date(m.createdAt)
      let previousDay = previous.flatMap { KithwireMessageTime.date($0.createdAt) }
      if let day, previousDay.map({ !Calendar.current.isDate($0, inSameDayAs: day) }) ?? true {
        cell.dateLabel.text = DateFormatter.localizedString(
          from: day, dateStyle: .medium, timeStyle: .none)
        cell.dateLabel.isHidden = false
      }
      updateDetail(cell, row: indexPath.row)
      let next =
        indexPath.row + 1 < channelMessages.count ? channelMessages[indexPath.row + 1] : nil
      cell.avatarLabel.isHidden =
        shouldGroup(m, next) || own || m.type == "system" || m.isDeleted
      if !m.attachments.isEmpty && !m.isDeleted {
        let hideCaption =
          m.content.isEmpty || m.attachments.contains { $0.fileName == m.content }
        cell.bodyLabel.isHidden = hideCaption
        if hideCaption {
          cell.bubble.backgroundColor = .clear
          cell.bubble.layoutMargins = .zero
        } else {
          cell.bubble.backgroundColor =
            own ? theme.palette.bubbleOutgoing : theme.palette.bubbleIncoming
          cell.bodyLabel.textColor =
            own ? theme.palette.bubbleOutgoingText : theme.palette.text
        }
        for attachment in m.attachments {
          var firstPreview = true
          let tile = KithwireAttachmentView(
            attachment: attachment, theme: theme, strings: strings, session: client.http.session,
            source: { [weak self] in
              guard let self else { throw CancellationError() }
              let initial = firstPreview
              firstPreview = false
              if initial, let url = attachment.url.flatMap(URL.init(string:)) { return url }
              return try await self.attachmentURL(m, attachment: attachment)
            }, onOpen: { [weak self] in self?.openAttachment(m, attachment: attachment) })
          tile.onLayoutChange = { [weak self] in self?.resizeContent() }
          let width = tile.widthAnchor.constraint(greaterThanOrEqualToConstant: 260)
          width.priority = .defaultHigh
          width.isActive = true
          cell.stack.addArrangedSubview(tile)
        }
      }
      let action: (String, JSONObject) -> Void = { [weak self] name, data in
        guard let self else { return }
        guard !self.pendingActions.contains(m.id) else { return }
        self.pendingActions.insert(m.id)
        self.actionErrors[m.id] = nil
        self.reloadMessage(m.id)
        Task {
          defer {
            self.pendingActions.remove(m.id)
            self.reloadMessage(m.id)
          }
          do {
            try await self.client.sendCardAction(
              self.channelId, messageId: m.id, action: name, data: data)
          } catch { self.actionErrors[m.id] = error.localizedDescription }
        }
      }
      if m.type == "custom" && !m.isDeleted {
        cell.bodyLabel.isHidden = true
        cell.bubble.backgroundColor = .clear
        cell.bubble.layoutMargins = .zero
        let card: UIView
        if let type = AgentExtras.cardType(of: m.customType), let renderer = cards[type] {
          card = renderer.render(message: m, onAction: action)
        } else {
          let builtIn = KithwireCardView(
            message: m, theme: theme, strings: strings, session: client.http.session,
            pending: pendingActions.contains(m.id),
            error: actionErrors[m.id],
            // Prefer a profile name; a user whose profile was never seen can only be shown by ID.
            resolveUser: { [weak self] id in self?.displayName(for: id) ?? id }, onAction: action,
            onOpenURL: { [weak self] in self?.openLink($0) })
          builtIn.onLayoutChange = { [weak self] in self?.resizeContent() }
          card = builtIn
        }
        let width = card.widthAnchor.constraint(greaterThanOrEqualToConstant: 260)
        width.priority = .defaultHigh
        width.isActive = true
        cell.stack.insertArrangedSubview(card, at: 0)
      }
      let extras = AgentExtras.of(m, senderIsAgent: senderIsAgent)
      let key = rowKey(m)
      if extras?.reasoning != nil || extras?.activity != nil {
        cell.bubble.backgroundColor = theme.palette.bubbleIncoming
        cell.bodyLabel.textColor = theme.palette.text
      }
      if let reasoning = extras?.reasoning {
        cell.stack.addArrangedSubview(
          cards["agent.reasoning"]?.render(message: m, onAction: action)
            ?? ReasoningPanel(
              text: reasoning, title: strings.reasoning, theme: theme, strings: strings,
              expanded: expandedReasoning.contains(key),
              onToggle: { [weak self] open in
                if open {
                  self?.expandedReasoning.insert(key)
                } else {
                  self?.expandedReasoning.remove(key)
                }
              }
            ) { [weak self] in self?.resizeContent(byReader: true) })
      }
      if let activity = extras?.activity {
        cell.stack.addArrangedSubview(
          cards["agent.activity"]?.render(message: m, onAction: action)
            ?? ActivityList(
              items: activity, theme: theme, strings: strings,
              summary: strings.activityComplete(activity.count),
              expanded: expandedActivity.contains(key),
              onToggle: { [weak self] open in
                if open {
                  self?.expandedActivity.insert(key)
                } else {
                  self?.expandedActivity.remove(key)
                }
              }
            ) { [weak self] in self?.resizeContent(byReader: true) })
      }
      if next == nil {
        cell.showSuggestedReplies(
          SuggestedReplies.of(channelMessages, agentIds: agentIds), theme: theme
        ) { [weak self] in self?.sendSuggestedReply($0) }
      }
      return cell
    }
    private func openLink(_ url: URL) {
      present(SFSafariViewController(url: url), animated: !UIAccessibility.isReduceMotionEnabled)
    }
    /// A suggested reply is a Message of its own: the draft, reply or edit under way stays.
    func sendSuggestedReply(_ reply: String) {
      guard !sendsHeld else { return }
      scrollToBottom()
      observeSend(client.sendMessage(channelId: channelId, content: reply))
    }
    public func tableView(_ tableView: UITableView, estimatedHeightForRowAt indexPath: IndexPath)
      -> CGFloat
    {
      guard channelMessages.indices.contains(indexPath.row) else {
        return tableView.estimatedRowHeight
      }
      return rowHeights[heightCacheKey(channelMessages[indexPath.row])]
        ?? tableView.estimatedRowHeight
    }
    public func tableView(
      _ tableView: UITableView, willDisplay cell: UITableViewCell, forRowAt indexPath: IndexPath
    ) {
      guard channelMessages.indices.contains(indexPath.row), cell.frame.height > 0 else { return }
      rowHeights[heightCacheKey(channelMessages[indexPath.row])] = cell.frame.height
    }
    public func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
      didSelectMessage(channelMessages[indexPath.row])
    }
    public func tableView(
      _ tableView: UITableView, contextMenuConfigurationForRowAt indexPath: IndexPath,
      point: CGPoint
    ) -> UIContextMenuConfiguration? {
      let m = channelMessages[indexPath.row]
      guard messageMenuEnabled, m.id > 0 else { return nil }
      return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
        guard let self else { return UIMenu() }
        var actions = [
          UIAction(
            title: strings.reply, image: UIImage(systemName: "arrowshape.turn.up.left")
          ) { _ in
            self.reply = m
            self.editingMessage = nil
            self.input.modeLabel.text = "\(self.strings.reply): \(m.content)"
            self.input.cancelButton.isHidden = false
            self.input.modeRow.isHidden = false
            self.input.textField.becomeFirstResponder()
          }
        ]
        if m.isSent(by: client.currentUserId) {
          actions.append(
            UIAction(title: strings.edit, image: UIImage(systemName: "pencil")) { _ in
              self.editingMessage = m
              self.reply = nil
              self.input.textField.text = m.content
              self.updateSendState()
              self.input.modeLabel.text = self.strings.edit
              self.input.cancelButton.isHidden = false
              self.input.modeRow.isHidden = false
              self.input.textField.becomeFirstResponder()
            })
          actions.append(
            UIAction(
              title: strings.delete, image: UIImage(systemName: "trash"),
              attributes: .destructive
            ) { _ in
              Task {
                do { try await self.client.deleteMessage(self.channelId, id: m.id) } catch {
                  self.show(error)
                }
              }
            })
        }
        return UIMenu(children: actions)
      }
    }
    public func scrollViewDidScroll(_ scrollView: UIScrollView) {
      guard !isUpdatingRows, scrollView.isDragging || scrollView.isDecelerating else { return }
      readerScrolled()
      if scrollView.contentOffset.y < 40 && historyState == .loaded { loadEarlierMessages() }
    }
    public func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
      scrollingToTop = false
    }
    public func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate: Bool) {
      readerScrolled()
    }
    public func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { readerScrolled() }
    public func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
      scrollingToTop = true
      return true
    }
    public func scrollViewDidScrollToTop(_ scrollView: UIScrollView) {
      scrollingToTop = false
      readerScrolled()
      if historyState == .loaded { loadEarlierMessages() }
    }
    public func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
      // Presentation and self-sizing can end an animation without a reader gesture.
      if UIAccessibility.isVoiceOverRunning {
        readerScrolled()
      } else if followsNewest && !isUpdatingRows {
        restorePosition()
      }
    }
    /// A drag, deceleration, status bar tap or VoiceOver moved the list.
    private func readerScrolled() {
      let table = list.table
      if bottomOffset - table.contentOffset.y <= 100 { return followNewest() }
      followsNewest = false
      readingAnchor = table.indexPathsForVisibleRows?.first.map { path in
        (path, table.rectForRow(at: path).minY - table.bounds.minY)
      }
    }
    public func loadEarlierMessages() {
      if interruptedRead == .earlier { clearNotice() }
      let started = connections
      guard !fetching, hasMore, let first = channelMessages.first(where: { $0.id > 0 }) else {
        return
      }
      fetching = true
      Task {
        do {
          let page = try await client.getMessages(channelId, before: first.id)
          fetching = false
          hasMore = page.hasMore
        } catch {
          fetching = false
          readFailed(error, read: .earlier, started: started)
        }
      }
    }
    public func didSelectMessage(_ message: Message) {
      if message.sendingStatus == .failed {
        observeSend(client.retry(message))
        return
      }
    }
    private func observeSend(_ pending: PendingMessage) {
      let id = pending.localMessage.clientMsgId
      // Only this message's retry supersedes its failure. Keep unrelated notices intact.
      if failedSendID == id { clearNotice() }
      let epoch = client.identityEpoch
      Task {
        do { _ = try await pending.task.value } catch {
          guard client.identityEpoch == epoch else { return }
          show(error, sendID: id)
        }
      }
    }
    /// Re-measures rows whose content changed height. Content that grew by itself (a preview that
    /// finished loading) keeps someone at the newest message there; a panel the reader opened or
    /// closed leaves the list where it is, and its new position decides what the reader follows.
    private func resizeContent(byReader: Bool = false) {
      guard view.window != nil else { return }
      isUpdatingRows = true
      UIView.performWithoutAnimation {
        list.table.beginUpdates()
        list.table.endUpdates()
        list.table.layoutIfNeeded()
      }
      isUpdatingRows = false
      for indexPath in list.table.indexPathsForVisibleRows ?? []
      where channelMessages.indices.contains(indexPath.row) {
        if let cell = list.table.cellForRow(at: indexPath), cell.frame.height > 0 {
          rowHeights[heightCacheKey(channelMessages[indexPath.row])] = cell.frame.height
        }
      }
      if byReader { readerScrolled() } else { restorePosition() }
    }
    private func attachmentURL(_ message: Message, attachment: Attachment) async throws -> URL {
      let page = try await client.getMessages(channelId, before: message.id + 1, limit: 1)
      guard
        let fresh = page.messages.first(where: { $0.id == message.id })?.attachments.first(where: {
          $0.storageKey == attachment.storageKey
        }),
        let url = fresh.url.flatMap(URL.init(string:)), ["http", "https"].contains(url.scheme)
      else { throw KithwireError(4004, strings.previewUnavailable) }
      return url
    }
    private func openAttachment(_ message: Message, attachment: Attachment) {
      Task {
        do {
          let url = try await attachmentURL(message, attachment: attachment)
          showNotice(strings.loading)
          let (download, response) = try await client.http.session.download(from: url)
          guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode)
          else { throw KithwireError(4000, strings.previewUnavailable) }
          let directory = FileManager.default.temporaryDirectory.appendingPathComponent(
            "kithwire-previews", isDirectory: true)
          try FileManager.default.createDirectory(
            at: directory, withIntermediateDirectories: true)
          for old
            in (try? FileManager.default.contentsOfDirectory(
              at: directory, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
          {
            if let date = try? old.resourceValues(forKeys: [.contentModificationDateKey])
              .contentModificationDate, date < Date().addingTimeInterval(-86400)
            {
              try? FileManager.default.removeItem(at: old)
            }
          }
          let uniqueDirectory = directory.appendingPathComponent(
            UUID().uuidString, isDirectory: true)
          try FileManager.default.createDirectory(
            at: uniqueDirectory, withIntermediateDirectories: true)
          let name = (attachment.fileName as NSString).lastPathComponent
          let destination = uniqueDirectory.appendingPathComponent(
            name.isEmpty ? strings.attachment : name)
          try FileManager.default.moveItem(at: download, to: destination)
          previewFile = destination
          notice.isHidden = true
          if attachment.mimeType.hasPrefix("video/") {
            let player = AVPlayerViewController()
            player.player = AVPlayer(url: destination)
            present(player, animated: !UIAccessibility.isReduceMotionEnabled) {
              player.player?.play()
            }
          } else {
            let preview = QLPreviewController()
            preview.dataSource = self
            if view.window != nil {
              present(preview, animated: !UIAccessibility.isReduceMotionEnabled)
            }
          }
        } catch {
          show(
            error, retry: { [weak self] in self?.openAttachment(message, attachment: attachment) })
        }
      }
    }
    public func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
      previewFile == nil ? 0 : 1
    }
    public func previewController(_ controller: QLPreviewController, previewItemAt index: Int)
      -> QLPreviewItem
    { previewFile! as NSURL }
    private func send() {
      guard !sendsHeld, let text = input.textField.text,
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else { return }
      let edit = editingMessage
      let parent = reply?.id
      input.textField.text = ""
      updateSendState()
      cancelMode()
      client.stopTyping(channelId)
      if let edit {
        // An edit changes a row in place; the reader stays where they are.
        Task {
          do { _ = try await client.updateMessage(channelId, id: edit.id, content: text) } catch {
            show(error)
          }
        }
        return
      }
      // The sender sees their message wherever they were reading: the list follows the newest
      // message from now on, so the pending row and its confirmation both arrive in view.
      scrollToBottom()
      let pending = client.sendMessage(channelId: channelId, content: text, parentId: parent)
      observeSend(pending)
    }
    @objc private func cancelMode() {
      reply = nil
      editingMessage = nil
      input.modeLabel.text = nil
      input.cancelButton.isHidden = true
      input.modeRow.isHidden = true
    }
    private func updateSendState() {
      let written = !(input.textField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        .isEmpty
      let enabled = written && !sendsHeld
      input.sendButton.isEnabled = enabled
      input.sendButton.backgroundColor =
        enabled ? theme.palette.bubbleOutgoing : theme.palette.bubbleIncoming
      input.sendButton.tintColor =
        enabled ? theme.palette.bubbleOutgoingText : theme.palette.textMuted
      // UIKit dims a disabled button's image; draw it opaque in the muted ink instead.
      input.sendButton.setImage(
        input.sendButton.image(for: .normal)?.withTintColor(
          theme.palette.textMuted, renderingMode: .alwaysOriginal), for: .disabled)
    }
    @objc private func textChanged() {
      updateSendState()
      client.startTyping(channelId)
      typingTask?.cancel()
      typingTask = Task {
        do {
          try await Task.sleep(nanoseconds: 2_000_000_000)
          client.stopTyping(channelId)
        } catch {}
      }
    }
    /// Shows the newest message and keeps the list there until the reader scrolls away.
    @objc public func scrollToBottom() {
      let hadNews = !newMessages.isHidden
      followNewest()
      list.table.layoutIfNeeded()
      restorePosition()
      // New messages can reveal an unread row without another collection update.
      if hadNews, view.window != nil, let last = channelMessages.last(where: { $0.id > 0 }) {
        client.markAsRead(channelId, id: last.id)
      }
    }
    @objc private func attach() {
      // The file is the identity's that chose it: a sign-in meanwhile drops the selection.
      pickingEpoch = client.identityEpoch
      let menu = UIAlertController(
        title: strings.attach, message: nil, preferredStyle: .actionSheet)
      menu.addAction(
        UIAlertAction(title: strings.photos, style: .default) { _ in
          var config = PHPickerConfiguration()
          config.selectionLimit = 1
          let picker = PHPickerViewController(configuration: config)
          picker.delegate = self
          self.present(picker, animated: !UIAccessibility.isReduceMotionEnabled)
        })
      menu.addAction(
        UIAlertAction(title: strings.files, style: .default) { _ in
          let picker = UIDocumentPickerViewController(
            forOpeningContentTypes: [.image, .movie, .pdf, .data], asCopy: true)
          picker.delegate = self
          self.present(picker, animated: !UIAccessibility.isReduceMotionEnabled)
        })
      menu.addAction(UIAlertAction(title: strings.cancel, style: .cancel))
      menu.popoverPresentationController?.sourceView = input.attachButton
      menu.popoverPresentationController?.sourceRect = input.attachButton.bounds
      present(menu, animated: !UIAccessibility.isReduceMotionEnabled)
    }
    public func documentPicker(
      _ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]
    ) {
      guard let epoch = takePickingEpoch(), let url = urls.first else { return }
      upload(url, epoch: epoch)
    }
    /// The identity a selection was started for, while it still is the current one.
    private func takePickingEpoch() -> UInt64? {
      defer { pickingEpoch = nil }
      guard let epoch = pickingEpoch, epoch == client.identityEpoch else { return nil }
      return epoch
    }
    public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult])
    {
      picker.dismiss(animated: !UIAccessibility.isReduceMotionEnabled)
      guard let epoch = takePickingEpoch(), let provider = results.first?.itemProvider,
        let type = provider.registeredTypeIdentifiers.first
      else { return }
      provider.loadFileRepresentation(forTypeIdentifier: type) { [weak self] url, _ in
        guard let url else { return }
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent(
          UUID().uuidString + "." + url.pathExtension)
        do {
          try FileManager.default.copyItem(at: url, to: copy)
          Task { @MainActor in self?.upload(copy, removeAfter: true, epoch: epoch) }
        } catch { Task { @MainActor in self?.show(error) } }
      }
    }
    private func upload(_ url: URL, removeAfter: Bool = false, epoch: UInt64) {
      // Resolving the file took time: another identity may have signed in since it was chosen.
      guard epoch == client.identityEpoch else {
        if removeAfter { try? FileManager.default.removeItem(at: url) }
        return
      }
      showNotice(strings.uploading + " · " + url.lastPathComponent)
      input.attachButton.isEnabled = false
      Task {
        defer { input.attachButton.isEnabled = true }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
          guard epoch == client.identityEpoch else { throw RequestSupersededError() }
          let mime =
            UTType(filenameExtension: url.pathExtension)?.preferredMIMEType
            ?? "application/octet-stream"
          _ = try await client.upload(
            channelId, fileName: url.lastPathComponent, mimeType: mime, fromFile: url)
          if removeAfter { try? FileManager.default.removeItem(at: url) }
          notice.isHidden = true
          scrollToBottom()
        } catch {
          show(
            error,
            retry: { [weak self] in self?.upload(url, removeAfter: removeAfter, epoch: epoch) })
        }
      }
    }
    private func event(_ event: ChatEvent) {
      if event.type == "connection.state" {
        reconnecting = event.payload.string != "connected"
        refreshHeaderStatus()
        if !reconnecting {
          connections += 1
          if let interruptedRead { retryRead(interruptedRead) }
        }
      }
      if event.type == "identity.reset" { return identityReset() }
      guard event.payload["channel_id"].string == channelId else { return }
      if event.type.hasPrefix("participant.") {
        agents.apply(event)
        publishParticipants()
      }
      if event.type == "typing.update" {
        let user = event.payload["user_id"].string
        if event.payload["is_typing"].bool { typing.insert(user) } else { typing.remove(user) }
        refreshHeaderStatus()
      }
      if event.type == "read.updated" {
        readers[UserKey(event.payload["user_id"].string)] = event.payload["last_read_msg_id"].int
        refreshVisibleDetails()
      }
    }
    private func resolvedLuminance(_ color: UIColor) -> CGFloat {
      let resolved = color.resolvedColor(with: traitCollection)
      var red: CGFloat = 0
      var green: CGFloat = 0
      var blue: CGFloat = 0
      if resolved.getRed(&red, green: &green, blue: &blue, alpha: nil) {
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
      }
      var white: CGFloat = 0
      return resolved.getWhite(&white, alpha: nil) ? white : 1
    }
    fileprivate func applyStringsAndIcons() {
      input.attachButton.setImage(UIImage(systemName: icons.attach), for: .normal)
      input.updatePressedIcons()
      input.attachButton.accessibilityLabel = strings.attach
      input.textField.placeholder = strings.placeholder
      input.textField.accessibilityLabel = strings.placeholder
      input.textField.attributedPlaceholder = NSAttributedString(
        string: strings.placeholder, attributes: [.foregroundColor: theme.palette.textMuted])
      input.sendButton.accessibilityLabel = strings.send
      input.cancelButton.setTitle(strings.cancel, for: .normal)
      newMessages.setTitle(strings.newMessages, for: .normal)
      empty.label.text =
        client.connectionState == .unauthorized ? strings.sessionEnded : strings.empty
      refreshHeaderStatus()
    }
    fileprivate func applyTheme() {
      switch theme.appearance {
      case .system:
        overrideUserInterfaceStyle = .unspecified
      case .light:
        overrideUserInterfaceStyle = .light
      case .dark:
        overrideUserInterfaceStyle = .dark
      case nil:
        let lightBg = theme.palette.background.resolvedColor(
          with: UITraitCollection(userInterfaceStyle: .light))
        let darkBg = theme.palette.background.resolvedColor(
          with: UITraitCollection(userInterfaceStyle: .dark))
        if lightBg == darkBg {
          overrideUserInterfaceStyle =
            resolvedLuminance(theme.palette.background) < 0.5 ? .dark : .light
        } else {
          overrideUserInterfaceStyle = .unspecified
        }
      }
      setNeedsStatusBarAppearanceUpdate()
      navigationController?.setNeedsStatusBarAppearanceUpdate()
      view.tintColor = theme.palette.primary
      headerDivider.backgroundColor = theme.palette.border
      inputDivider.backgroundColor = theme.palette.border
      notice.backgroundColor = theme.palette.surface
      noticeLabel.textColor = theme.palette.text
      view.backgroundColor = theme.palette.background
      list.table.backgroundColor = theme.palette.background
      header.titleLabel.textColor = theme.palette.text
      refreshHeaderStatus()
      // In the navigation bar the header takes the bar's own background.
      header.backgroundColor = headerInNavigationBar ? .clear : theme.palette.surface
      header.avatarLabel.backgroundColor = theme.palette.bubbleOutgoing
      header.avatarLabel.textColor = theme.palette.bubbleOutgoingText
      input.attachButton.tintColor = theme.palette.text
      input.backgroundColor = theme.palette.surface
      inputBackdrop.backgroundColor = theme.palette.surface
      input.textField.backgroundColor = theme.palette.background
      input.textField.layer.borderWidth = 1
      input.textField.layer.borderColor =
        theme.palette.controlBorder.resolvedColor(with: traitCollection).cgColor
      var jump = UIButton.Configuration.plain()
      jump.title = strings.newMessages
      jump.baseForegroundColor = theme.palette.primary
      jump.background.backgroundColor = theme.palette.surface
      jump.background.strokeColor = theme.palette.controlBorder
      jump.background.strokeWidth = 1
      jump.cornerStyle = .capsule
      jump.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16)
      newMessages.configuration = jump
      newMessages.setTitle(strings.newMessages, for: .normal)
      input.textField.font = theme.bodyReaderFont
      input.textField.attributedPlaceholder = NSAttributedString(
        string: strings.placeholder, attributes: [.foregroundColor: theme.palette.textMuted])
      updateSendState()
      input.modeRow.backgroundColor = theme.palette.bubbleIncoming
      input.modeRow.layer.cornerRadius = theme.radius.control
      input.modeLabel.textColor = theme.palette.textMuted
      input.modeLabel.font = theme.captionReaderFont
      input.textField.textColor = theme.palette.text
      empty.label.text =
        client.connectionState == .unauthorized ? strings.sessionEnded : strings.empty
      empty.label.textColor = theme.palette.textMuted
      list.table.reloadData()
    }
    func showNotice(_ message: String, retry: (() -> Void)? = nil, error: Bool = false) {
      failedSendID = nil
      interruptedRead = nil
      noticeLabel.text = message
      noticeLabel.textColor = error ? theme.palette.error : theme.palette.textMuted
      for subview in noticeButtons.arrangedSubviews {
        noticeButtons.removeArrangedSubview(subview)
        subview.removeFromSuperview()
      }
      if let retry {
        noticeButtons.addArrangedSubview(
          kithwireButton(strings.retry, theme: theme) { [weak self] in
            self?.clearNotice()
            retry()
          })
      }
      noticeButtons.addArrangedSubview(
        kithwireButton(strings.dismiss, theme: theme) { [weak self] in self?.clearNotice() })
      notice.isHidden = false
      UIAccessibility.post(notification: .announcement, argument: message)
    }
    private func show(_ error: Error, retry: (() -> Void)? = nil, sendID: String? = nil) {
      // Work of an identity that ended: the screen already shows the next one's.
      if error is RequestSupersededError { return }
      // A retry is the identity's that failed; after a sign-in it does nothing.
      let epoch = client.identityEpoch
      let guarded = retry.map { retry in
        { [weak self] in if self?.client.identityEpoch == epoch { retry() } }
      }
      showNotice(error.localizedDescription, retry: guarded, error: true)
      failedSendID = sendID
    }
    /// Hides the notice and drops its buttons, and so the retry they hold.
    private func clearNotice() {
      failedSendID = nil
      interruptedRead = nil
      for subview in noticeButtons.arrangedSubviews {
        noticeButtons.removeArrangedSubview(subview)
        subview.removeFromSuperview()
      }
      notice.isHidden = true
    }
  }
  public struct KithwireChannelView: UIViewControllerRepresentable {
    @Environment(\.colorScheme) private var colorScheme
    public let client: KithwireChatClient
    public let channelId: String
    public var theme: KithwireTheme
    public var cards: CardRegistry?
    public var strings: KithwireStringSet
    public var icons: KithwireIconSet
    public init(
      client: KithwireChatClient, channelId: String,
      theme: KithwireTheme = .standard(appearance: .system), cards: CardRegistry? = nil,
      strings: KithwireStringSet = .init(), icons: KithwireIconSet = .init()
    ) {
      self.client = client
      self.channelId = channelId
      self.theme = theme
      self.cards = cards
      self.strings = strings
      self.icons = icons
    }
    @MainActor public final class Coordinator {
      var lastTheme: KithwireTheme?
      var lastColorScheme: ColorScheme?
      var lastIcons: KithwireIconSet?
      var lastStringsSignature: [String] = []
      var lastCards: CardRegistry?
    }
    public func makeCoordinator() -> Coordinator { Coordinator() }
    public func makeUIViewController(context: Context) -> KithwireChannelViewController {
      let c = KithwireChannelViewController(client: client, channelId: channelId, cards: cards)
      c.strings = strings
      c.icons = icons
      c.theme = theme
      context.coordinator.lastTheme = theme
      context.coordinator.lastColorScheme = colorScheme
      context.coordinator.lastIcons = icons
      context.coordinator.lastStringsSignature = strings.signature
      context.coordinator.lastCards = cards
      return c
    }
    public func updateUIViewController(
      _ controller: KithwireChannelViewController, context: Context
    ) {
      let coordinator = context.coordinator
      var needsReload = false
      if let cards, coordinator.lastCards !== cards {
        controller.cards = cards
        coordinator.lastCards = cards
        needsReload = true
      }
      let nextStringsSignature = strings.signature
      let chromeChanged =
        nextStringsSignature != coordinator.lastStringsSignature || icons != coordinator.lastIcons
      if chromeChanged {
        controller.strings = strings
        controller.icons = icons
        coordinator.lastStringsSignature = nextStringsSignature
        coordinator.lastIcons = icons
        if controller.isViewLoaded {
          controller.applyStringsAndIcons()
        }
        needsReload = true
      }
      let themeChanged =
        theme != coordinator.lastTheme
        || (theme.appearance == .system && colorScheme != coordinator.lastColorScheme)
      if themeChanged {
        coordinator.lastTheme = theme
        coordinator.lastColorScheme = colorScheme
        controller.theme = theme
      } else if needsReload, controller.isViewLoaded {
        controller.list.table.reloadData()
      }
    }
  }
#endif
