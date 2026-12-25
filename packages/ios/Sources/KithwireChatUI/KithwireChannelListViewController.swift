#if canImport(UIKit)
  import UIKit
  import KithwireChat

  /// Formatting helpers shared between UIKit and SwiftUI channel lists.
  @MainActor enum KithwireChannelListFormatting {
    private static let yesterdayFormatter: DateFormatter = {
      let formatter = DateFormatter()
      formatter.dateStyle = .short
      formatter.timeStyle = .none
      formatter.doesRelativeDateFormatting = true
      return formatter
    }()

    static func displayTitle(
      for channel: ChannelSummary, currentUserId: String, strings: KithwireStringSet
    ) -> String {
      resolveChannelTitle(channel, currentUserId: currentUserId, fallback: strings.channel)
    }

    static func avatarInfo(
      for channel: ChannelSummary, currentUserId: String, title: String
    ) -> (initials: String, imageURL: URL?, isAgent: Bool) {
      let initials = kithwireInitials(title)
      let others = channel.participants.filter { !KithwireKeys.same($0.userId, currentUserId) }
      let isAgent = others.count == 1 && channel.participantCount <= 2 && others[0].isAgent
      let rawURL =
        channel.metadata["avatar_url"]?.string
        ?? channel.metadata["cover_url"]?.string
        ?? (others.count == 1 ? others[0].profileUrl : nil)
      let imageURL = validatedRemoteURL(rawURL)
      return (initials.isEmpty ? "#" : initials, imageURL, isAgent)
    }

    private static func validatedRemoteURL(_ raw: String?) -> URL? {
      guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty,
        let url = URL(string: raw),
        let scheme = url.scheme?.lowercased(),
        ["http", "https"].contains(scheme),
        url.host != nil
      else { return nil }
      return url
    }

    static func previewText(
      for channel: ChannelSummary, currentUserId: String, strings: KithwireStringSet
    ) -> String {
      guard let last = channel.lastMessage, last.isVisible(to: currentUserId) else {
        return strings.empty
      }
      if last.isDeleted { return strings.deleted }
      let fromAgent = channel.participants.contains {
        $0.isAgent && KithwireKeys.same($0.userId, last.senderId)
      }
      let written =
        fromAgent && last.type != "system"
        ? AgentMarkdown.plainText(last.content) : last.content
      let trimmed = written.trimmingCharacters(in: .whitespacesAndNewlines)
      let body: String
      if !trimmed.isEmpty {
        body = trimmed
      } else if last.type == "file" || !last.attachments.isEmpty {
        let fileName = last.attachments.first?.fileName ?? ""
        body = fileName.isEmpty ? strings.attachment : fileName
      } else if last.type == "custom" {
        let cardTitle = last.metadata["title"]?.string ?? ""
        body = cardTitle.isEmpty ? strings.unsupportedCard : cardTitle
      } else {
        body = strings.empty
      }
      if last.type == "system" { return body }
      if KithwireKeys.same(last.senderId, currentUserId) {
        return "\(strings.you): \(body)"
      }
      if channel.participantCount > 2 {
        let senderName =
          last.senderDisplayName
          ?? channel.participants.first(where: { KithwireKeys.same($0.userId, last.senderId) })
          .flatMap { profileName($0.nickname, for: $0.userId) }
          ?? last.senderId
        return "\(senderName): \(body)"
      }
      return body
    }

    static func formattedTimestamp(_ iso: String) -> String {
      guard let date = KithwireMessageTime.date(iso) else { return "" }
      if Calendar.current.isDateInToday(date) {
        return DateFormatter.localizedString(from: date, dateStyle: .none, timeStyle: .short)
      }
      if Calendar.current.isDateInYesterday(date) {
        return yesterdayFormatter.string(from: date)
      }
      return DateFormatter.localizedString(from: date, dateStyle: .short, timeStyle: .none)
    }

    static func unreadBadgeText(for channel: ChannelSummary) -> String? {
      formatChannelUnreadBadge(channel.unreadCount, capped: channel.unreadCountCapped)
    }

    static func unreadTotalBadgeText(for summary: UnreadSummary) -> String? {
      formatUnreadTotalBadge(summary.unreadMessages, capped: summary.capped)
    }

    static func unreadBadgeFont(
      from captionFont: UIFont, compatibleWith traitCollection: UITraitCollection? = nil
    ) -> UIFont {
      if let style = captionFont.fontDescriptor.object(forKey: .textStyle) as? UIFont.TextStyle {
        let defaultTraits = UITraitCollection(preferredContentSizeCategory: .large)
        let defaultSize = UIFont.preferredFont(forTextStyle: style, compatibleWith: defaultTraits)
          .pointSize
        let currentSystemSize = UIFont.preferredFont(forTextStyle: style).pointSize
        if let traitCollection, traitCollection.preferredContentSizeCategory != .unspecified {
          let base = UIFont.systemFont(ofSize: defaultSize, weight: .semibold)
          return UIFontMetrics(forTextStyle: style).scaledFont(
            for: base, compatibleWith: traitCollection)
        }
        if abs(captionFont.pointSize - currentSystemSize) > 0.5 {
          return UIFont.systemFont(ofSize: captionFont.pointSize, weight: .semibold)
        }
        let base = UIFont.systemFont(ofSize: defaultSize, weight: .semibold)
        return UIFontMetrics(forTextStyle: style).scaledFont(for: base)
      }
      let descriptor = captionFont.fontDescriptor.addingAttributes([
        .traits: [UIFontDescriptor.TraitKey.weight: UIFont.Weight.semibold]
      ])
      let base = UIFont(descriptor: descriptor, size: captionFont.pointSize)
      if let traitCollection, traitCollection.preferredContentSizeCategory != .unspecified {
        return UIFontMetrics(forTextStyle: .caption1).scaledFont(
          for: base, compatibleWith: traitCollection)
      }
      return base
    }

    static func accessibilityLabel(
      for channel: ChannelSummary, currentUserId: String, strings: KithwireStringSet
    ) -> String {
      let title = displayTitle(for: channel, currentUserId: currentUserId, strings: strings)
      let preview = previewText(for: channel, currentUserId: currentUserId, strings: strings)
      let time = formattedTimestamp(channel.lastActivityAt)
      var parts = [title]
      if let badge = unreadBadgeText(for: channel) {
        parts.append("\(badge) \(strings.unread)")
      }
      if !preview.isEmpty { parts.append(preview) }
      if !time.isEmpty { parts.append(time) }
      return parts.joined(separator: ", ")
    }
  }

  /// Dynamic-Type-scaling pill displaying a channel's unread count (`1..99` or `99+`).
  @MainActor final class KithwireUnreadBadgeView: UIView {
    let label = UILabel()

    override init(frame: CGRect) {
      super.init(frame: frame)
      clipsToBounds = true
      isAccessibilityElement = false
      label.textAlignment = .center
      label.adjustsFontForContentSizeCategory = true
      label.numberOfLines = 1
      label.translatesAutoresizingMaskIntoConstraints = false
      label.setContentCompressionResistancePriority(.required, for: .horizontal)
      label.setContentCompressionResistancePriority(.required, for: .vertical)
      addSubview(label)

      let leading = label.leadingAnchor.constraint(
        greaterThanOrEqualTo: leadingAnchor, constant: 6)
      let trailing = label.trailingAnchor.constraint(
        lessThanOrEqualTo: trailingAnchor, constant: -6)
      let top = label.topAnchor.constraint(greaterThanOrEqualTo: topAnchor, constant: 2)
      let bottom = label.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor, constant: -2)
      let minHeight = heightAnchor.constraint(greaterThanOrEqualToConstant: 22)
      let minWidth = widthAnchor.constraint(greaterThanOrEqualTo: heightAnchor)
      let collapsible = [leading, trailing, top, bottom, minHeight, minWidth]
      for constraint in collapsible {
        constraint.priority = UILayoutPriority(999)
      }

      NSLayoutConstraint.activate(
        [
          label.centerXAnchor.constraint(equalTo: centerXAnchor),
          label.centerYAnchor.constraint(equalTo: centerYAnchor),
        ] + collapsible)
      setContentHuggingPriority(.required, for: .horizontal)
      setContentCompressionResistancePriority(.required, for: .horizontal)
      setContentHuggingPriority(.required, for: .vertical)
      setContentCompressionResistancePriority(.required, for: .vertical)
    }

    required init?(coder: NSCoder) { fatalError("Use init(frame:)") }

    func configure(
      text: String?, font: UIFont, textColor: UIColor, backgroundColor: UIColor
    ) {
      label.text = text
      label.font = font
      label.textColor = textColor
      self.backgroundColor = backgroundColor
      isHidden = text == nil
      invalidateIntrinsicContentSize()
    }

    override var intrinsicContentSize: CGSize {
      guard let text = label.text, !text.isEmpty else { return .zero }
      let labelSize = label.intrinsicContentSize
      let height = max(22, ceil(labelSize.height) + 4)
      let width = max(height, ceil(labelSize.width) + 12)
      return CGSize(width: width, height: height)
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
      super.traitCollectionDidChange(previousTraitCollection)
      if previousTraitCollection?.preferredContentSizeCategory
        != traitCollection.preferredContentSizeCategory
      {
        invalidateIntrinsicContentSize()
      }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      layer.cornerRadius = bounds.height / 2
    }
  }

  /// One row in `KithwireChannelListViewController`.
  @MainActor open class KithwireChannelListCell: UITableViewCell {
    private static let avatarCache: NSCache<NSString, UIImage> = {
      let cache = NSCache<NSString, UIImage>()
      cache.totalCostLimit = 16 * 1024 * 1024
      return cache
    }()

    public let avatarLabel = UILabel()
    public let avatarImageView = UIImageView()
    public let titleLabel = UILabel()
    public let timestampLabel = UILabel()
    public let previewLabel = UILabel()
    public var unreadBadgeLabel: UILabel { unreadBadge.label }
    let unreadBadge = KithwireUnreadBadgeView()

    private let avatarContainer = UIView()
    private let topRow = UIStackView()
    private var loadedAvatarURL: URL?
    private var avatarTask: Task<Void, Never>?

    public required override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
      super.init(style: style, reuseIdentifier: reuseIdentifier)
      selectionStyle = .default
      isAccessibilityElement = true
      accessibilityTraits = .button

      avatarContainer.translatesAutoresizingMaskIntoConstraints = false
      avatarContainer.clipsToBounds = true
      avatarContainer.layer.cornerRadius = 22
      avatarContainer.isAccessibilityElement = false

      avatarLabel.translatesAutoresizingMaskIntoConstraints = false
      avatarLabel.textAlignment = .center
      avatarLabel.font = .systemFont(ofSize: 16, weight: .semibold)
      avatarLabel.isAccessibilityElement = false

      avatarImageView.translatesAutoresizingMaskIntoConstraints = false
      avatarImageView.contentMode = .scaleAspectFill
      avatarImageView.clipsToBounds = true
      avatarImageView.isHidden = true
      avatarImageView.isAccessibilityElement = false

      avatarContainer.addSubview(avatarLabel)
      avatarContainer.addSubview(avatarImageView)

      titleLabel.font = .preferredFont(forTextStyle: .headline)
      titleLabel.adjustsFontForContentSizeCategory = true
      titleLabel.numberOfLines = 1
      titleLabel.lineBreakMode = .byTruncatingTail
      titleLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
      titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

      timestampLabel.font = .preferredFont(forTextStyle: .caption1)
      timestampLabel.adjustsFontForContentSizeCategory = true
      timestampLabel.numberOfLines = 1
      timestampLabel.setContentHuggingPriority(.required, for: .horizontal)
      timestampLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

      previewLabel.font = .preferredFont(forTextStyle: .body)
      previewLabel.adjustsFontForContentSizeCategory = true
      previewLabel.numberOfLines = 1
      previewLabel.lineBreakMode = .byTruncatingTail
      previewLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
      previewLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

      topRow.addArrangedSubview(titleLabel)
      topRow.addArrangedSubview(timestampLabel)
      updateTopRowLayout()

      let bottomRow = UIStackView(arrangedSubviews: [previewLabel, unreadBadge])
      bottomRow.axis = .horizontal
      bottomRow.alignment = .center
      bottomRow.spacing = 8

      let textColumn = UIStackView(arrangedSubviews: [topRow, bottomRow])
      textColumn.axis = .vertical
      textColumn.spacing = 4

      let rowStack = UIStackView(arrangedSubviews: [avatarContainer, textColumn])
      rowStack.axis = .horizontal
      rowStack.alignment = .center
      rowStack.spacing = 12
      rowStack.translatesAutoresizingMaskIntoConstraints = false
      contentView.addSubview(rowStack)

      NSLayoutConstraint.activate([
        avatarContainer.widthAnchor.constraint(equalToConstant: 44),
        avatarContainer.heightAnchor.constraint(equalToConstant: 44),
        avatarLabel.leadingAnchor.constraint(equalTo: avatarContainer.leadingAnchor),
        avatarLabel.trailingAnchor.constraint(equalTo: avatarContainer.trailingAnchor),
        avatarLabel.topAnchor.constraint(equalTo: avatarContainer.topAnchor),
        avatarLabel.bottomAnchor.constraint(equalTo: avatarContainer.bottomAnchor),
        avatarImageView.leadingAnchor.constraint(equalTo: avatarContainer.leadingAnchor),
        avatarImageView.trailingAnchor.constraint(equalTo: avatarContainer.trailingAnchor),
        avatarImageView.topAnchor.constraint(equalTo: avatarContainer.topAnchor),
        avatarImageView.bottomAnchor.constraint(equalTo: avatarContainer.bottomAnchor),
        rowStack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16),
        rowStack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
        rowStack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 12),
        rowStack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -12),
        contentView.heightAnchor.constraint(greaterThanOrEqualToConstant: 64),
      ])
    }

    public required init?(coder: NSCoder) { fatalError("Use init(style:reuseIdentifier:)") }

    open override func prepareForReuse() {
      super.prepareForReuse()
      avatarTask?.cancel()
      avatarTask = nil
      loadedAvatarURL = nil
      avatarImageView.image = nil
      avatarImageView.isHidden = true
    }

    open override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
      super.traitCollectionDidChange(previousTraitCollection)
      if previousTraitCollection?.preferredContentSizeCategory
        != traitCollection.preferredContentSizeCategory
      {
        updateTopRowLayout()
      }
    }

    private func updateTopRowLayout() {
      let isAccessibility = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
      topRow.axis = isAccessibility ? .vertical : .horizontal
      topRow.alignment = isAccessibility ? .leading : .firstBaseline
      topRow.spacing = isAccessibility ? 2 : 8
    }

    open func configure(
      _ channel: ChannelSummary, currentUserId: String, theme: KithwireTheme,
      strings: KithwireStringSet, session: URLSession = .shared
    ) {
      backgroundColor = theme.palette.background
      contentView.backgroundColor = .clear

      let selectedBg = UIView()
      selectedBg.backgroundColor = theme.palette.bubbleIncoming
      selectedBackgroundView = selectedBg

      let title = KithwireChannelListFormatting.displayTitle(
        for: channel, currentUserId: currentUserId, strings: strings)
      let avatar = KithwireChannelListFormatting.avatarInfo(
        for: channel, currentUserId: currentUserId, title: title)
      let preview = KithwireChannelListFormatting.previewText(
        for: channel, currentUserId: currentUserId, strings: strings)
      let time = KithwireChannelListFormatting.formattedTimestamp(channel.lastActivityAt)
      let badge = KithwireChannelListFormatting.unreadBadgeText(for: channel)

      titleLabel.text = title
      titleLabel.font = theme.titleReaderFont
      titleLabel.textColor = theme.palette.text
      updateTopRowLayout()

      timestampLabel.text = time
      timestampLabel.font = theme.captionReaderFont
      timestampLabel.textColor = theme.palette.textMuted

      previewLabel.text = preview
      previewLabel.font = theme.bodyReaderFont
      previewLabel.textColor =
        (channel.unreadCount > 0 || channel.unreadCountCapped)
        ? theme.palette.text : theme.palette.textMuted

      avatarLabel.text = avatar.initials
      avatarLabel.textColor = avatar.isAgent ? theme.palette.surface : theme.palette.primary
      avatarContainer.backgroundColor =
        avatar.isAgent ? theme.palette.text : theme.palette.bubbleIncoming

      loadAvatar(avatar.imageURL, session: session)

      let badgeFont = KithwireChannelListFormatting.unreadBadgeFont(from: theme.captionFont)
      unreadBadge.configure(
        text: badge,
        font: badgeFont,
        textColor: theme.palette.bubbleOutgoingText,
        backgroundColor: theme.palette.bubbleOutgoing)

      accessibilityIdentifier = "kithwire.channel.\(channel.id)"
      accessibilityLabel = KithwireChannelListFormatting.accessibilityLabel(
        for: channel, currentUserId: currentUserId, strings: strings)
    }

    private func loadAvatar(_ url: URL?, session: URLSession) {
      guard url != loadedAvatarURL else { return }
      avatarTask?.cancel()
      avatarTask = nil
      loadedAvatarURL = url
      avatarImageView.image = nil
      avatarImageView.isHidden = true
      guard let url else { return }
      let cacheKey = url.absoluteString as NSString
      if let cached = Self.avatarCache.object(forKey: cacheKey) {
        avatarImageView.image = cached
        avatarImageView.isHidden = false
        return
      }
      avatarTask = Task { [weak self] in
        do {
          let (data, response) = try await session.data(from: url)
          guard !Task.isCancelled,
            let status = (response as? HTTPURLResponse)?.statusCode,
            (200..<300).contains(status),
            let image = UIImage(data: data)
          else { return }
          Self.avatarCache.setObject(image, forKey: cacheKey, cost: data.count)
          guard let self, self.loadedAvatarURL == url else { return }
          self.avatarImageView.image = image
          self.avatarImageView.isHidden = false
        } catch {}
      }
    }
  }

  /// UIKit channel list screen backed by `KithwireChannelListStore`.
  @MainActor
  open class KithwireChannelListViewController: UIViewController, UITableViewDataSource,
    UITableViewDelegate
  {
    public let client: KithwireChatClient
    public let store: KithwireChannelListStore
    public var theme: KithwireTheme = .standard(appearance: .system) {
      didSet { if isViewLoaded { applyTheme() } }
    }
    public var strings = KithwireStringSet() {
      didSet { if isViewLoaded { applyStrings() } }
    }
    public var onSelectChannel: ((ChannelSummary) -> Void)?
    public let tableView = UITableView(frame: .zero, style: .plain)

    private let refreshControl = UIRefreshControl()
    private let rootStack = UIStackView()
    private let contentContainer = UIView()
    private let bannerStack = UIStackView()
    private let bannerLabel = UILabel()
    private let bannerButtons = UIStackView()
    let loadingView = UIView()
    private let loadingIndicator = UIActivityIndicatorView(style: .medium)
    let emptyLabel = UILabel()
    let errorStack = UIStackView()
    private let errorLabel = UILabel()
    private var errorRetryButton: UIButton?
    private let footerSpinnerContainer = UIView(frame: CGRect(x: 0, y: 0, width: 0, height: 56))
    private let footerSpinner = UIActivityIndicatorView(style: .medium)
    private let footerRetryContainer = UIView(frame: CGRect(x: 0, y: 0, width: 0, height: 64))
    private var footerRetryButton: UIButton?

    private var changeObserver: UUID?
    private var bannerDismissed = false
    private var lastBannerErrorMessage: String?

    public init(
      client: KithwireChatClient,
      status: String? = nil,
      type: String? = nil,
      limit: Int? = nil,
      onSelectChannel: ((ChannelSummary) -> Void)? = nil
    ) {
      self.client = client
      self.store = KithwireChannelListStore(
        client: client, status: status, type: type, limit: limit)
      self.onSelectChannel = onSelectChannel
      super.init(nibName: nil, bundle: nil)
    }

    public init(
      client: KithwireChatClient,
      store: KithwireChannelListStore,
      onSelectChannel: ((ChannelSummary) -> Void)? = nil
    ) {
      self.client = client
      self.store = store
      self.onSelectChannel = onSelectChannel
      super.init(nibName: nil, bundle: nil)
    }

    public required init?(coder: NSCoder) { fatalError("Use init(client:)") }

    deinit {
      if let id = changeObserver {
        let store = self.store
        Task { @MainActor in store.removeChangeObserver(id) }
      }
    }

    open override var preferredStatusBarStyle: UIStatusBarStyle {
      let style =
        overrideUserInterfaceStyle == .unspecified
        ? traitCollection.userInterfaceStyle : overrideUserInterfaceStyle
      return style == .dark ? .lightContent : .darkContent
    }

    open override func viewDidLoad() {
      super.viewDidLoad()
      title = strings.channels

      tableView.register(KithwireChannelListCell.self, forCellReuseIdentifier: "kithwire.channel")
      tableView.dataSource = self
      tableView.delegate = self
      tableView.rowHeight = UITableView.automaticDimension
      tableView.estimatedRowHeight = 72
      tableView.separatorInset = UIEdgeInsets(top: 0, left: 72, bottom: 0, right: 0)
      tableView.accessibilityIdentifier = "kithwire.channelList"

      refreshControl.addAction(
        UIAction { [weak self] _ in
          guard let self else { return }
          Task { await self.store.refresh() }
        }, for: .valueChanged)
      tableView.refreshControl = refreshControl

      footerSpinner.translatesAutoresizingMaskIntoConstraints = false
      footerSpinnerContainer.addSubview(footerSpinner)
      NSLayoutConstraint.activate([
        footerSpinner.centerXAnchor.constraint(equalTo: footerSpinnerContainer.centerXAnchor),
        footerSpinner.centerYAnchor.constraint(equalTo: footerSpinnerContainer.centerYAnchor),
      ])

      bannerStack.axis = .vertical
      bannerStack.spacing = 8
      bannerStack.isLayoutMarginsRelativeArrangement = true
      bannerStack.layoutMargins = UIEdgeInsets(top: 12, left: 16, bottom: 12, right: 16)
      bannerLabel.numberOfLines = 0
      bannerLabel.adjustsFontForContentSizeCategory = true
      bannerButtons.axis = .horizontal
      bannerButtons.spacing = 8
      bannerButtons.distribution = .fillEqually
      bannerStack.addArrangedSubview(bannerLabel)
      bannerStack.addArrangedSubview(bannerButtons)
      bannerStack.isHidden = true

      rootStack.axis = .vertical
      rootStack.translatesAutoresizingMaskIntoConstraints = false
      rootStack.addArrangedSubview(bannerStack)
      rootStack.addArrangedSubview(contentContainer)
      view.addSubview(rootStack)

      tableView.translatesAutoresizingMaskIntoConstraints = false
      contentContainer.addSubview(tableView)

      loadingView.translatesAutoresizingMaskIntoConstraints = false
      loadingIndicator.translatesAutoresizingMaskIntoConstraints = false
      loadingView.addSubview(loadingIndicator)
      contentContainer.addSubview(loadingView)

      emptyLabel.translatesAutoresizingMaskIntoConstraints = false
      emptyLabel.textAlignment = .center
      emptyLabel.numberOfLines = 0
      emptyLabel.adjustsFontForContentSizeCategory = true
      emptyLabel.accessibilityIdentifier = "kithwire.channelList.empty"
      contentContainer.addSubview(emptyLabel)

      errorStack.axis = .vertical
      errorStack.alignment = .center
      errorStack.spacing = 12
      errorStack.translatesAutoresizingMaskIntoConstraints = false
      errorLabel.textAlignment = .center
      errorLabel.numberOfLines = 0
      errorLabel.adjustsFontForContentSizeCategory = true
      errorLabel.accessibilityIdentifier = "kithwire.channelList.error"
      errorStack.addArrangedSubview(errorLabel)
      contentContainer.addSubview(errorStack)

      NSLayoutConstraint.activate([
        rootStack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
        rootStack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
        rootStack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
        rootStack.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        tableView.leadingAnchor.constraint(equalTo: contentContainer.leadingAnchor),
        tableView.trailingAnchor.constraint(equalTo: contentContainer.trailingAnchor),
        tableView.topAnchor.constraint(equalTo: contentContainer.topAnchor),
        tableView.bottomAnchor.constraint(equalTo: contentContainer.bottomAnchor),
        loadingView.leadingAnchor.constraint(equalTo: contentContainer.leadingAnchor),
        loadingView.trailingAnchor.constraint(equalTo: contentContainer.trailingAnchor),
        loadingView.topAnchor.constraint(equalTo: contentContainer.topAnchor),
        loadingView.bottomAnchor.constraint(equalTo: contentContainer.bottomAnchor),
        loadingIndicator.centerXAnchor.constraint(equalTo: loadingView.centerXAnchor),
        loadingIndicator.centerYAnchor.constraint(equalTo: loadingView.centerYAnchor),
        emptyLabel.centerXAnchor.constraint(equalTo: contentContainer.centerXAnchor),
        emptyLabel.centerYAnchor.constraint(equalTo: contentContainer.centerYAnchor),
        emptyLabel.widthAnchor.constraint(
          lessThanOrEqualTo: contentContainer.widthAnchor, constant: -48),
        errorStack.centerXAnchor.constraint(equalTo: contentContainer.centerXAnchor),
        errorStack.centerYAnchor.constraint(equalTo: contentContainer.centerYAnchor),
        errorStack.widthAnchor.constraint(
          lessThanOrEqualTo: contentContainer.widthAnchor, constant: -48),
      ])

      changeObserver = store.onChange { [weak self] in
        self?.render()
      }
      applyTheme()
      applyStrings()
      render()
    }

    open override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
      super.traitCollectionDidChange(previousTraitCollection)
      if previousTraitCollection?.preferredContentSizeCategory
        != traitCollection.preferredContentSizeCategory
      {
        if isViewLoaded { tableView.reloadData() }
      }
      if previousTraitCollection?.hasDifferentColorAppearance(comparedTo: traitCollection) == true {
        setNeedsStatusBarAppearanceUpdate()
        navigationController?.setNeedsStatusBarAppearanceUpdate()
        if isViewLoaded { tableView.reloadData() }
      }
    }

    private func applyTheme() {
      switch theme.appearance {
      case .dark: overrideUserInterfaceStyle = .dark
      case .light: overrideUserInterfaceStyle = .light
      case .system, .none: overrideUserInterfaceStyle = .unspecified
      }
      setNeedsStatusBarAppearanceUpdate()
      view.backgroundColor = theme.palette.background
      tableView.backgroundColor = theme.palette.background
      tableView.separatorColor = theme.palette.border
      refreshControl.tintColor = theme.palette.primary
      loadingView.backgroundColor = theme.palette.background
      loadingIndicator.color = theme.palette.primary
      footerSpinner.color = theme.palette.primary
      emptyLabel.font = theme.bodyReaderFont
      emptyLabel.textColor = theme.palette.textMuted
      errorLabel.font = theme.bodyReaderFont
      errorLabel.textColor = theme.palette.error
      bannerStack.backgroundColor = theme.palette.surface
      bannerLabel.font = theme.captionReaderFont
      bannerLabel.textColor = theme.palette.error
      rebuildActionButtons()
      tableView.reloadData()
    }

    private func applyStrings() {
      title = strings.channels
      rebuildActionButtons()
      render()
    }

    private func rebuildActionButtons() {
      if let existing = errorRetryButton {
        errorStack.removeArrangedSubview(existing)
        existing.removeFromSuperview()
      }
      let retryButton = kithwireButton(strings.retry, theme: theme) { [weak self] in
        guard let self else { return }
        Task { await self.store.retry() }
      }
      retryButton.accessibilityIdentifier = "kithwire.channelList.retry"
      errorRetryButton = retryButton
      errorStack.addArrangedSubview(retryButton)

      for view in bannerButtons.arrangedSubviews {
        bannerButtons.removeArrangedSubview(view)
        view.removeFromSuperview()
      }
      bannerButtons.addArrangedSubview(
        kithwireButton(strings.retry, theme: theme) { [weak self] in
          guard let self else { return }
          self.bannerDismissed = false
          Task { await self.store.retry() }
        })
      bannerButtons.addArrangedSubview(
        kithwireButton(strings.dismiss, theme: theme) { [weak self] in
          self?.bannerDismissed = true
          self?.bannerStack.isHidden = true
        })

      if let existing = footerRetryButton {
        existing.removeFromSuperview()
      }
      let footerRetry = kithwireButton(strings.retry, theme: theme) { [weak self] in
        guard let self else { return }
        self.bannerDismissed = false
        Task { await self.store.retry() }
      }
      footerRetry.accessibilityIdentifier = "kithwire.channelList.footerRetry"
      footerRetry.translatesAutoresizingMaskIntoConstraints = false
      footerRetryContainer.addSubview(footerRetry)
      NSLayoutConstraint.activate([
        footerRetry.centerXAnchor.constraint(equalTo: footerRetryContainer.centerXAnchor),
        footerRetry.centerYAnchor.constraint(equalTo: footerRetryContainer.centerYAnchor),
      ])
      footerRetryButton = footerRetry
    }

    /// Synchronizes UIKit views with the current `KithwireChannelListStore` state.
    func render() {
      guard isViewLoaded else { return }
      if !store.isLoading && refreshControl.isRefreshing {
        refreshControl.endRefreshing()
      }

      let unauthorized = client.connectionState == .unauthorized
      let hasChannels = !store.channels.isEmpty
      let showLoading = !unauthorized && store.isLoading && !hasChannels
      let showFullError = !unauthorized && store.error != nil && !hasChannels && !showLoading
      let showEmpty =
        (unauthorized && !hasChannels)
        || (!store.isLoading && store.error == nil && !hasChannels)

      loadingView.isHidden = !showLoading
      if showLoading { loadingIndicator.startAnimating() } else { loadingIndicator.stopAnimating() }

      emptyLabel.text = unauthorized ? strings.sessionEnded : strings.emptyChannels
      emptyLabel.isHidden = !showEmpty

      errorLabel.text = store.error?.localizedDescription
      errorStack.isHidden = !showFullError

      let showTable = hasChannels
      tableView.isHidden = !showTable
      tableView.accessibilityElementsHidden = !showTable

      if let error = store.error, hasChannels {
        let message = error.localizedDescription
        if message != lastBannerErrorMessage {
          lastBannerErrorMessage = message
          bannerDismissed = false
        }
        bannerLabel.text = message
        bannerStack.isHidden = bannerDismissed
      } else {
        lastBannerErrorMessage = nil
        bannerDismissed = false
        bannerStack.isHidden = true
      }

      if store.isLoadingMore {
        footerSpinner.startAnimating()
        tableView.tableFooterView = footerSpinnerContainer
      } else if store.error != nil && hasChannels {
        footerSpinner.stopAnimating()
        tableView.tableFooterView = footerRetryContainer
      } else {
        footerSpinner.stopAnimating()
        tableView.tableFooterView = UIView(frame: .zero)
      }

      tableView.reloadData()
    }

    public func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
      store.channels.count
    }

    public func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath)
      -> UITableViewCell
    {
      let cell =
        (tableView.dequeueReusableCell(withIdentifier: "kithwire.channel", for: indexPath)
          as? KithwireChannelListCell)
        ?? KithwireChannelListCell(style: .default, reuseIdentifier: "kithwire.channel")
      let channel = store.channels[indexPath.row]
      cell.configure(
        channel, currentUserId: client.currentUserId, theme: theme, strings: strings,
        session: client.http.session)
      return cell
    }

    public func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
      tableView.deselectRow(at: indexPath, animated: true)
      guard store.channels.indices.contains(indexPath.row) else { return }
      onSelectChannel?(store.channels[indexPath.row])
    }

    public func tableView(
      _ tableView: UITableView, willDisplay cell: UITableViewCell, forRowAt indexPath: IndexPath
    ) {
      let threshold = max(0, store.channels.count - 5)
      if indexPath.row >= threshold && store.hasMore && !store.isLoading && !store.isLoadingMore
        && store.error == nil
      {
        Task { await store.loadMore() }
      }
    }
  }
#endif
