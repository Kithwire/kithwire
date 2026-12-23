#if canImport(UIKit)
  import UIKit
  import KithwireChat
  @MainActor open class KithwireModuleComponent: UIView {
    public required init() {
      super.init(frame: .zero)
      setupViews()
      setupLayouts()
      setupStyles()
    }
    public required init?(coder: NSCoder) { fatalError("Use init()") }
    open func setupViews() {}
    open func setupLayouts() {}
    open func setupStyles() {}
  }
  @MainActor public protocol KithwireChannelListDelegate: AnyObject {
    func didSelectMessage(_ message: Message)
    func loadEarlierMessages()
  }
  @MainActor public protocol KithwireChannelListDataSource: AnyObject {
    var channelMessages: [Message] { get }
  }
  @MainActor public enum KithwireChannelModule {
    open class Header: KithwireModuleComponent {
      public let titleLabel = UILabel(), statusLabel = UILabel(), avatarLabel = UILabel()
      open override func setupViews() {
        avatarLabel.textAlignment = .center
        avatarLabel.font = .systemFont(ofSize: 19, weight: .semibold)
        avatarLabel.layer.cornerRadius = 18
        avatarLabel.clipsToBounds = true
        // Decorative: the title beside it already names the conversation.
        avatarLabel.isAccessibilityElement = false
        let labels = UIStackView(arrangedSubviews: [titleLabel, statusLabel])
        labels.axis = .vertical
        labels.spacing = 4
        let row = UIStackView(arrangedSubviews: [avatarLabel, labels])
        row.alignment = .center
        row.spacing = 12
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        // Margins, not constants: the navigation bar title view variant removes them.
        directionalLayoutMargins = NSDirectionalEdgeInsets(
          top: 4, leading: 20, bottom: 4, trailing: 20)
        NSLayoutConstraint.activate([
          avatarLabel.widthAnchor.constraint(equalToConstant: 36),
          avatarLabel.heightAnchor.constraint(equalToConstant: 36),
          row.leadingAnchor.constraint(equalTo: layoutMarginsGuide.leadingAnchor),
          row.trailingAnchor.constraint(equalTo: layoutMarginsGuide.trailingAnchor),
          row.topAnchor.constraint(equalTo: layoutMarginsGuide.topAnchor),
          row.bottomAnchor.constraint(equalTo: layoutMarginsGuide.bottomAnchor),
        ])
        titleLabel.font = .preferredFont(forTextStyle: .headline)
        statusLabel.font = .preferredFont(forTextStyle: .caption1)
        titleLabel.adjustsFontForContentSizeCategory = true
        statusLabel.adjustsFontForContentSizeCategory = true
        statusLabel.text = KithwireStringSet().conversation
        // Long titles and statuses truncate instead of widening the header.
        for label in [titleLabel, statusLabel] {
          label.lineBreakMode = .byTruncatingTail
          label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        }
      }
    }
    open class List: KithwireModuleComponent {
      /// Self-sizing rows can change the scrollable height after the stack has sized the list.
      /// UIKit may adjust the offset after measuring rows even at the same total height.
      private final class MessageTable: UITableView {
        var onLayout: ((_ resized: Bool, _ offsetOnly: Bool) -> Void)?
        private var lastOffset: CGFloat = 0
        private var lastSize = CGSize.zero
        private var lastHeight: CGFloat = 0
        private var lastInsets = UIEdgeInsets.zero
        override func layoutSubviews() {
          super.layoutSubviews()
          let resized = bounds.size != lastSize
          let offsetOnly =
            !resized && contentSize.height == lastHeight && adjustedContentInset == lastInsets
          guard !offsetOnly || contentOffset.y != lastOffset else { return }
          lastOffset = contentOffset.y
          lastSize = bounds.size
          lastHeight = contentSize.height
          lastInsets = adjustedContentInset
          onLayout?(resized, offsetOnly)
        }
      }
      private let messageTable = MessageTable(frame: .zero, style: .plain)
      public var table: UITableView { messageTable }
      public weak var messageDelegate: KithwireChannelListDelegate?
      public weak var messageDataSource: KithwireChannelListDataSource?
      func onTableLayout(_ handle: @escaping (Bool, Bool) -> Void) {
        messageTable.onLayout = handle
      }
      open override func setupViews() {
        table.translatesAutoresizingMaskIntoConstraints = false
        addSubview(table)
        NSLayoutConstraint.activate([
          table.leadingAnchor.constraint(equalTo: leadingAnchor),
          table.trailingAnchor.constraint(equalTo: trailingAnchor),
          table.topAnchor.constraint(equalTo: topAnchor),
          table.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
        table.separatorStyle = .none
        table.keyboardDismissMode = .interactive
        table.estimatedRowHeight = 80
        table.contentInset = UIEdgeInsets(top: 12, left: 0, bottom: 16, right: 0)
      }
    }
    open class Input: KithwireModuleComponent {
      // System buttons fade the glyph while held. Keep the whole 44 pt target and use a
      // smaller symbol for feedback without changing the theme's foreground or fill.
      public let textField = KithwireComposerTextView(), sendButton = UIButton(type: .custom),
        attachButton = UIButton(type: .custom), modeLabel = UILabel(),
        cancelButton = UIButton(type: .system)
      public let modeRow = UIStackView()
      /// The rows of the composer, top to bottom. A subclass can add its own above or below them.
      public let rows = UIStackView()
      var bottomPaddingConstraint: NSLayoutConstraint?
      func updatePressedIcons() {
        for button in [attachButton, sendButton] {
          let icon = button.image(for: .normal)
          button.setImage(
            icon?.applyingSymbolConfiguration(.init(scale: .small)) ?? icon, for: .highlighted)
        }
      }
      open override func setupViews() {
        textField.accessibilityIdentifier = "kithwire.messageInput"
        sendButton.accessibilityIdentifier = "kithwire.send"
        sendButton.setImage(
          UIImage(
            systemName: "arrow.up",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 19, weight: .semibold)),
          for: .normal)
        sendButton.accessibilityLabel = "Send"
        sendButton.layer.cornerRadius = 22
        attachButton.setImage(UIImage(systemName: "paperclip"), for: .normal)
        updatePressedIcons()
        attachButton.accessibilityLabel = "Attach"
        cancelButton.setTitle("Cancel", for: .normal)
        cancelButton.isHidden = true
        modeLabel.numberOfLines = 2
        modeLabel.adjustsFontForContentSizeCategory = true
        modeRow.isLayoutMarginsRelativeArrangement = true
        modeRow.directionalLayoutMargins = NSDirectionalEdgeInsets(
          top: 0, leading: 12, bottom: 0, trailing: 8)
        modeRow.spacing = 8
        modeLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        modeRow.addArrangedSubview(modeLabel)
        modeRow.addArrangedSubview(cancelButton)
        modeRow.isHidden = true
        let row = UIStackView(arrangedSubviews: [attachButton, textField, sendButton])
        row.spacing = 8
        row.alignment = .bottom
        rows.addArrangedSubview(modeRow)
        rows.addArrangedSubview(row)
        rows.axis = .vertical
        rows.spacing = 4
        rows.translatesAutoresizingMaskIntoConstraints = false
        addSubview(rows)
        attachButton.setContentHuggingPriority(.required, for: .horizontal)
        sendButton.setContentHuggingPriority(.required, for: .horizontal)
        textField.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        textField.setContentHuggingPriority(.defaultLow, for: .horizontal)
        let bottomPadding = rows.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8)
        bottomPaddingConstraint = bottomPadding
        NSLayoutConstraint.activate([
          rows.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
          rows.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
          rows.topAnchor.constraint(equalTo: topAnchor, constant: 8),
          bottomPadding,
          attachButton.widthAnchor.constraint(equalToConstant: 44),
          attachButton.heightAnchor.constraint(equalToConstant: 44),
          sendButton.widthAnchor.constraint(equalToConstant: 44),
          sendButton.heightAnchor.constraint(equalToConstant: 44),
          cancelButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
          cancelButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 44),
          textField.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
      }
    }
    open class StatusEmpty: KithwireModuleComponent {
      public let label = UILabel()
      open override func setupViews() {
        label.text = "No messages yet"
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        label.numberOfLines = 0
        addSubview(label)
        NSLayoutConstraint.activate([
          label.centerXAnchor.constraint(equalTo: centerXAnchor),
          label.centerYAnchor.constraint(equalTo: centerYAnchor),
          label.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -48),
        ])
      }
    }
    open class StatusLoading: KithwireModuleComponent {
      public let indicator = UIActivityIndicatorView(style: .medium)
      open override func setupViews() {
        indicator.translatesAutoresizingMaskIntoConstraints = false
        addSubview(indicator)
        NSLayoutConstraint.activate([
          indicator.centerXAnchor.constraint(equalTo: centerXAnchor),
          indicator.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        indicator.startAnimating()
      }
    }
  }
  @MainActor public enum KithwireModuleSet {
    public static var header: KithwireChannelModule.Header.Type = KithwireChannelModule.Header.self
    public static var list: KithwireChannelModule.List.Type = KithwireChannelModule.List.self
    public static var input: KithwireChannelModule.Input.Type = KithwireChannelModule.Input.self
    public static var statusEmpty: KithwireChannelModule.StatusEmpty.Type = KithwireChannelModule
      .StatusEmpty.self
    public static var statusLoading: KithwireChannelModule.StatusLoading.Type =
      KithwireChannelModule
      .StatusLoading.self
  }
  @MainActor open class KithwireTextMessageCell: UITableViewCell {
    public let stack = UIStackView(), bodyLabel = UILabel(), detailLabel = UILabel()
    public let dateLabel = UILabel(), senderLabel = UILabel(), avatarLabel = UILabel(),
      bubble = UIView()
    private let row = UIView()
    private var leading: NSLayoutConstraint!, trailing: NSLayoutConstraint!,
      centered: NSLayoutConstraint!, senderInset: NSLayoutConstraint!,
      detailInset: NSLayoutConstraint!, topInset: NSLayoutConstraint!,
      bottomInset: NSLayoutConstraint!
    private let outer = UIStackView()
    private var customAccessibilityElements: [Any]?
    private var customAccessibilityLabel: String?
    private lazy var linkTaps = KithwireLinkTaps(label: bodyLabel)
    /// Writes the body again, for fonts that do not follow Dynamic Type by themselves.
    private var renderBody: (() -> Void)?
    private var suggestedReplies: SuggestedRepliesView?
    /// A link in an Agent's text was tapped.
    public var onOpenLink: (URL) -> Void = { _ in }
    /// Avatar width plus spacing: incoming bubbles and their labels start after it.
    static let avatarGutter: CGFloat = 40
    public required override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
      super.init(style: style, reuseIdentifier: reuseIdentifier)
      selectionStyle = .none
      isAccessibilityElement = false
      shouldGroupAccessibilityChildren = true
      contentView.shouldGroupAccessibilityChildren = true
      outer.shouldGroupAccessibilityChildren = true
      row.shouldGroupAccessibilityChildren = true
      bubble.shouldGroupAccessibilityChildren = true
      stack.shouldGroupAccessibilityChildren = true
      [dateLabel, senderLabel, row, detailLabel].forEach(outer.addArrangedSubview)
      outer.axis = .vertical
      outer.spacing = 4
      // Explicit leading constraints (below) let sender/detail labels align with the bubble.
      outer.alignment = .trailing
      outer.translatesAutoresizingMaskIntoConstraints = false
      contentView.addSubview(outer)
      stack.axis = .vertical
      stack.spacing = 8
      stack.translatesAutoresizingMaskIntoConstraints = false
      bubble.translatesAutoresizingMaskIntoConstraints = false
      bubble.layoutMargins = UIEdgeInsets(top: 10, left: 12, bottom: 10, right: 12)
      bubble.layer.cornerRadius = 16
      bubble.layer.cornerCurve = .continuous
      row.addSubview(bubble)
      avatarLabel.translatesAutoresizingMaskIntoConstraints = false
      avatarLabel.textAlignment = .center
      avatarLabel.font = .systemFont(ofSize: 12, weight: .medium)
      avatarLabel.layer.cornerRadius = 16
      avatarLabel.clipsToBounds = true
      // Decorative: the sender label carries the name for VoiceOver.
      avatarLabel.isAccessibilityElement = false
      row.addSubview(avatarLabel)
      NSLayoutConstraint.activate([
        avatarLabel.leadingAnchor.constraint(equalTo: row.leadingAnchor),
        avatarLabel.bottomAnchor.constraint(equalTo: row.bottomAnchor),
        avatarLabel.widthAnchor.constraint(equalToConstant: 32),
        avatarLabel.heightAnchor.constraint(equalToConstant: 32),
      ])
      bubble.addSubview(stack)
      centered = bubble.centerXAnchor.constraint(equalTo: row.centerXAnchor)
      leading = bubble.leadingAnchor.constraint(
        equalTo: row.leadingAnchor, constant: Self.avatarGutter)
      trailing = bubble.trailingAnchor.constraint(equalTo: row.trailingAnchor)
      let senderInset = senderLabel.leadingAnchor.constraint(equalTo: outer.leadingAnchor)
      let detailInset = detailLabel.leadingAnchor.constraint(equalTo: outer.leadingAnchor)
      let topInset = outer.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4)
      let bottomInset = outer.bottomAnchor.constraint(
        equalTo: contentView.bottomAnchor, constant: 0)
      self.senderInset = senderInset
      self.detailInset = detailInset
      self.topInset = topInset
      self.bottomInset = bottomInset
      NSLayoutConstraint.activate([
        dateLabel.leadingAnchor.constraint(equalTo: outer.leadingAnchor),
        row.leadingAnchor.constraint(equalTo: outer.leadingAnchor),
        senderInset, detailInset, topInset, bottomInset,
        outer.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 20),
        outer.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -20),
        bubble.topAnchor.constraint(equalTo: row.topAnchor),
        bubble.bottomAnchor.constraint(equalTo: row.bottomAnchor),
        bubble.widthAnchor.constraint(lessThanOrEqualTo: row.widthAnchor, multiplier: 0.84),
        stack.leadingAnchor.constraint(equalTo: bubble.layoutMarginsGuide.leadingAnchor),
        stack.trailingAnchor.constraint(equalTo: bubble.layoutMarginsGuide.trailingAnchor),
        stack.topAnchor.constraint(equalTo: bubble.layoutMarginsGuide.topAnchor),
        stack.bottomAnchor.constraint(equalTo: bubble.layoutMarginsGuide.bottomAnchor),
      ])
      bodyLabel.numberOfLines = 0
      bodyLabel.lineBreakMode = .byWordWrapping
      bodyLabel.lineBreakStrategy = []
      bodyLabel.adjustsFontForContentSizeCategory = true
      detailLabel.adjustsFontForContentSizeCategory = true
      senderLabel.adjustsFontForContentSizeCategory = true
      dateLabel.adjustsFontForContentSizeCategory = true
      dateLabel.textAlignment = .center
      dateLabel.isHidden = true
      stack.addArrangedSubview(bodyLabel)
    }
    public required init?(coder: NSCoder) { fatalError("Use init") }
    open override func prepareForReuse() {
      super.prepareForReuse()
      resetDynamicContent()
    }
    func resetDynamicContent() {
      for view in stack.arrangedSubviews where view !== bodyLabel {
        stack.removeArrangedSubview(view)
        view.removeFromSuperview()
      }
      renderBody = nil
      suggestedReplies?.removeFromSuperview()
      suggestedReplies = nil
      bodyLabel.isHidden = false
      bodyLabel.attributedText = nil
      linkTaps.update(openLink: "")
      dateLabel.isHidden = true
      dateLabel.text = nil
      senderLabel.isHidden = true
      senderLabel.text = nil
      detailLabel.isHidden = false
      detailLabel.text = nil
      avatarLabel.isHidden = true
      avatarLabel.text = nil
    }
    /// The text shown for `message.content`: an Agent's as Markdown, a person's as they typed it.
    open func renderContent(_ message: Message, senderIsAgent: Bool, theme: KithwireTheme)
      -> NSAttributedString
    {
      if senderIsAgent && message.type != "system" {
        return AgentMarkdown.render(
          message.content, theme: theme, compatibleWith: traitCollection)
      }
      return kithwireUnhyphenatedText(
        message.content, alignment: message.type == "system" ? .center : .natural)
    }
    open override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
      super.traitCollectionDidChange(previousTraitCollection)
      if previousTraitCollection?.preferredContentSizeCategory
        != traitCollection.preferredContentSizeCategory
      {
        renderBody?()
      }
    }
    /// Shows the answers an Agent offers below its message, on the side of the User's own ones.
    func showSuggestedReplies(
      _ replies: [String], theme: KithwireTheme, onReply: @escaping (String) -> Void
    ) {
      guard !replies.isEmpty else { return }
      let view = SuggestedRepliesView(replies: replies, theme: theme, onReply: onReply)
      outer.addArrangedSubview(view)
      view.leadingAnchor.constraint(
        greaterThanOrEqualTo: outer.leadingAnchor, constant: Self.avatarGutter
      ).isActive = true
      suggestedReplies = view
    }
    /// `senderIsAgent` is the sender's `Participant.isAgent`: only an Agent participant gets the
    /// Agent badge and the streaming text, whatever its message's metadata says.
    open func configure(
      _ message: Message, own: Bool, grouped: Bool, theme: KithwireTheme,
      strings: KithwireStringSet,
      senderIsAgent: Bool = false, parentMessage: Message? = nil
    ) {
      resetDynamicContent()
      backgroundColor = theme.palette.background
      outer.spacing = theme.spacing.xs
      stack.spacing = theme.spacing.sm
      topInset.constant = grouped ? theme.spacing.groupIn : theme.spacing.groupBetween
      bottomInset.constant = 0
      bubble.layer.cornerRadius = theme.radius.bubble
      bubble.layoutMargins = UIEdgeInsets(
        top: 10, left: theme.spacing.md, bottom: 10, right: theme.spacing.md)
      bodyLabel.font = theme.bodyReaderFont
      detailLabel.font = theme.captionReaderFont
      senderLabel.font = theme.captionReaderFont
      dateLabel.font = theme.captionReaderFont
      dateLabel.textColor = theme.palette.textMuted
      senderLabel.textColor = theme.palette.textMuted
      bodyLabel.textColor = own ? theme.palette.bubbleOutgoingText : theme.palette.text
      bubble.backgroundColor = own ? theme.palette.bubbleOutgoing : theme.palette.bubbleIncoming
      let system = message.type == "system" || message.isDeleted
      leading.isActive = !own && !system
      trailing.isActive = own && !system
      centered.isActive = system
      senderInset.constant = own || system ? 0 : Self.avatarGutter
      detailInset.constant = senderInset.constant
      if system {
        bubble.backgroundColor = .clear
        bodyLabel.textColor = theme.palette.textMuted
        bodyLabel.font = theme.captionReaderFont
      }
      bodyLabel.textAlignment = system ? .center : .natural
      let replyPrefix: String
      if message.parentId != nil {
        if let parent = parentMessage {
          let who = parent.senderDisplayName ?? parent.senderId
          let snippet =
            parent.isDeleted
            ? strings.deleted
            : parent.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              ? strings.attachment : parent.content
          replyPrefix = "↩\u{FE0E} \(strings.reply): \(who) — \(snippet)\n"
        } else {
          replyPrefix = "↩\u{FE0E} \(strings.reply)\n"
        }
      } else {
        replyPrefix = ""
      }
      if message.isDeleted {
        bodyLabel.attributedText = kithwireUnhyphenatedText(strings.deleted, alignment: .center)
      } else if senderIsAgent && message.isStream && message.content.isEmpty {
        bodyLabel.attributedText = kithwireUnhyphenatedText(strings.working)
      } else {
        let render = { [weak self] in
          guard let self else { return }
          let content = renderContent(message, senderIsAgent: senderIsAgent, theme: theme)
          if replyPrefix.isEmpty {
            bodyLabel.attributedText = content
          } else {
            let quoted = NSMutableAttributedString(
              attributedString: kithwireUnhyphenatedText(
                replyPrefix, alignment: system ? .center : .natural))
            // Beside Markdown, which names its fonts, the label's own no longer applies.
            if senderIsAgent {
              quoted.addAttributes(
                [.font: theme.bodyReaderFont, .foregroundColor: theme.palette.text],
                range: NSRange(location: 0, length: quoted.length))
            }
            quoted.append(content)
            bodyLabel.attributedText = quoted
          }
          linkTaps.onOpen = { [weak self] in self?.onOpenLink($0) }
          linkTaps.update(openLink: strings.openLink)
        }
        render()
        if senderIsAgent { renderBody = render }
      }
      let sender = message.senderDisplayName ?? message.senderId
      avatarLabel.text = kithwireInitials(sender)
      avatarLabel.textColor = senderIsAgent ? theme.palette.surface : theme.palette.primary
      avatarLabel.backgroundColor =
        senderIsAgent ? theme.palette.text : theme.palette.bubbleIncoming
      avatarLabel.isHidden = own || system
      senderLabel.text =
        sender + (senderIsAgent ? " · " + strings.agent : "")
      senderLabel.isHidden = own || grouped || message.type == "system" || message.isDeleted
      let time = Self.messageTime(message.createdAt)
      detailLabel.text = [
        time,
        message.type == "text" && !message.updatedAt.isEmpty
          && message.updatedAt != message.createdAt ? strings.edited : nil,
        own
          ? (message.sendingStatus == .failed
            ? strings.failed : message.sendingStatus == .pending ? strings.pending : strings.sent)
          : nil,
      ].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
      detailLabel.textColor =
        message.sendingStatus == .failed ? theme.palette.error : theme.palette.textMuted
      let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
      detailLabel.textAlignment = own ? (isRTL ? .left : .right) : .natural
      accessibilityIdentifier = "kithwire.message.\(message.clientMsgId)"
    }
    open override var accessibilityElements: [Any]? {
      get {
        if let customAccessibilityElements { return customAccessibilityElements }
        var elements: [Any] = []
        if !dateLabel.isHidden, !(dateLabel.text ?? "").isEmpty {
          elements.append(dateLabel)
        }
        if !senderLabel.isHidden, !(senderLabel.text ?? "").isEmpty {
          elements.append(senderLabel)
        }
        for view in stack.arrangedSubviews where !view.isHidden {
          if let card = view as? KithwireCardView {
            if let cardElements = card.accessibilityElements {
              elements.append(contentsOf: cardElements)
            }
          } else if let attachment = view as? KithwireAttachmentView {
            if let attachmentElements = attachment.accessibilityElements {
              elements.append(contentsOf: attachmentElements)
            }
          } else if let reasoning = view as? ReasoningPanel {
            if let reasoningElements = reasoning.accessibilityElements {
              elements.append(contentsOf: reasoningElements)
            }
          } else if let activity = view as? ActivityList {
            if let activityElements = activity.accessibilityElements {
              elements.append(contentsOf: activityElements)
            }
          } else if view === bodyLabel {
            if !(bodyLabel.text ?? "").isEmpty {
              elements.append(bodyLabel)
            }
          } else if let nested = view.accessibilityElements {
            elements.append(contentsOf: nested)
          } else {
            elements.append(view)
          }
        }
        if !detailLabel.isHidden, !(detailLabel.text ?? "").isEmpty {
          elements.append(detailLabel)
        }
        elements.append(contentsOf: suggestedReplies?.arrangedSubviews ?? [])
        return elements
      }
      set { customAccessibilityElements = newValue }
    }
    open override var accessibilityLabel: String? {
      get {
        if let customAccessibilityLabel { return customAccessibilityLabel }
        var parts: [String] = []
        if !dateLabel.isHidden, let text = dateLabel.text, !text.isEmpty {
          parts.append(text)
        }
        if !senderLabel.isHidden, let text = senderLabel.text, !text.isEmpty {
          parts.append(text)
        }
        for view in stack.arrangedSubviews where !view.isHidden {
          if let card = view as? KithwireCardView {
            parts.append(contentsOf: card.accessibilitySummaryParts)
          } else if let attachment = view as? KithwireAttachmentView {
            if let label = attachment.openButton.accessibilityLabel, !label.isEmpty {
              parts.append(label)
            }
          } else if view === bodyLabel, let text = bodyLabel.text, !text.isEmpty {
            parts.append(text)
          }
        }
        if !detailLabel.isHidden, let text = detailLabel.text, !text.isEmpty {
          parts.append(text)
        }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
      }
      set { customAccessibilityLabel = newValue }
    }
    static func messageTime(_ value: String) -> String {
      guard let date = KithwireMessageTime.date(value) else { return "" }
      return DateFormatter.localizedString(from: date, dateStyle: .none, timeStyle: .short)
    }
  }
  /// Cached ISO 8601 parsing for message rows; the UI runs on the main actor.
  @MainActor enum KithwireMessageTime {
    static let fractional: ISO8601DateFormatter = {
      let formatter = ISO8601DateFormatter()
      formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      return formatter
    }()
    static let plain = ISO8601DateFormatter()
    static func date(_ value: String) -> Date? {
      fractional.date(from: value) ?? plain.date(from: value)
    }
  }
  /// The gateway fills in the user ID for a profile without a nickname.
  func profileName(_ name: String?, for userId: String) -> String? {
    guard let name = name?.trimmingCharacters(in: .whitespacesAndNewlines),
      !name.isEmpty, !KithwireKeys.same(name, userId)
    else { return nil }
    return name
  }
  extension Message {
    var senderDisplayName: String? {
      profileName(sender["nickname"]?.string, for: senderId)
        ?? profileName(sender["name"]?.string, for: senderId)
    }
  }
  /// Up to two initials, one per word, matching the React Native avatar.
  func kithwireInitials(_ name: String) -> String {
    name.split(whereSeparator: { $0.isWhitespace }).prefix(2).compactMap { $0.first }
      .map { String($0) }.joined().uppercased()
  }
  @MainActor open class KithwireFileMessageCell: KithwireTextMessageCell {}
  @MainActor open class KithwireImageMessageCell: KithwireFileMessageCell {}
  @MainActor open class KithwireVideoMessageCell: KithwireFileMessageCell {}
  @MainActor open class KithwireSystemMessageCell: KithwireTextMessageCell {}
  @MainActor open class KithwireCustomCardCell: KithwireTextMessageCell {}
  @MainActor open class KithwireUnknownMessageCell: KithwireTextMessageCell {}
  @MainActor public final class ReasoningPanel: UIStackView {
    public let toggleButton = UIButton(type: .system)
    public let contentLabel: UILabel
    private var customAccessibilityElements: [Any]?
    public init(
      text: String, title: String, theme: KithwireTheme = .standard(),
      strings: KithwireStringSet = .init(), expanded: Bool = false,
      onToggle: ((Bool) -> Void)? = nil, onLayoutChange: @escaping () -> Void = {}
    ) {
      let label = kithwireLabel(text, theme: theme)
      self.contentLabel = label
      super.init(frame: .zero)
      axis = .vertical
      spacing = theme.spacing.sm
      isAccessibilityElement = false
      shouldGroupAccessibilityChildren = true
      label.isHidden = !expanded
      let collapsedChevron =
        effectiveUserInterfaceLayoutDirection == .rightToLeft ? " ◂" : " ▸"
      var config = UIButton.Configuration.plain()
      config.title = title + (expanded ? " ▾" : collapsedChevron)
      config.baseForegroundColor = theme.palette.primary
      config.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0)
      config.titleAlignment = .leading
      config.titleLineBreakMode = .byWordWrapping
      toggleButton.configuration = config
      let bodyFont = theme.bodyFont
      let primaryColor = theme.palette.primary
      toggleButton.configurationUpdateHandler = { button in
        guard var updated = button.configuration else { return }
        let scaledFont = kithwireScaledFont(
          bodyFont, textStyle: .body, compatibleWith: button.traitCollection)
        updated.baseForegroundColor = primaryColor
        updated.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
          var attributes = $0
          attributes.font = scaledFont
          attributes.foregroundColor = primaryColor
          return attributes
        }
        button.configuration = updated
        if button.titleLabel?.font != scaledFont {
          button.titleLabel?.font = scaledFont
        }
        button.titleLabel?.adjustsFontForContentSizeCategory = true
        button.titleLabel?.numberOfLines = 0
        button.titleLabel?.lineBreakMode = .byWordWrapping
      }
      toggleButton.updateConfiguration()
      toggleButton.contentHorizontalAlignment = .leading
      toggleButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      toggleButton.accessibilityValue = expanded ? strings.expanded : strings.collapsed
      toggleButton.accessibilityIdentifier = "kithwire.reasoning"
      addArrangedSubview(toggleButton)
      addArrangedSubview(label)
      toggleButton.addAction(
        UIAction { [weak self] _ in
          guard let self else { return }
          self.contentLabel.isHidden.toggle()
          let isExpanded = !self.contentLabel.isHidden
          let rtl = self.effectiveUserInterfaceLayoutDirection == .rightToLeft
          let glyph = isExpanded ? " ▾" : (rtl ? " ◂" : " ▸")
          self.toggleButton.configuration?.title = title + glyph
          self.toggleButton.accessibilityValue = isExpanded ? strings.expanded : strings.collapsed
          onToggle?(isExpanded)
          onLayoutChange()
        }, for: .touchUpInside)
    }
    public override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
      super.traitCollectionDidChange(previousTraitCollection)
      if previousTraitCollection?.preferredContentSizeCategory
        != traitCollection.preferredContentSizeCategory
      {
        toggleButton.setNeedsUpdateConfiguration()
        toggleButton.updateConfiguration()
      }
    }
    public override var accessibilityElements: [Any]? {
      get {
        if let customAccessibilityElements { return customAccessibilityElements }
        var elements: [Any] = [toggleButton]
        if !contentLabel.isHidden, !(contentLabel.text ?? "").isEmpty {
          elements.append(contentLabel)
        }
        return elements
      }
      set { customAccessibilityElements = newValue }
    }
    public required init(coder: NSCoder) { fatalError("Use init") }
  }
  @MainActor public final class ActivityList: UIStackView {
    private var toggleButton: UIButton?
    private let rows = UIStackView()
    private var customAccessibilityElements: [Any]?
    public init(
      items: [JSONValue], theme: KithwireTheme = .standard(), strings: KithwireStringSet = .init(),
      summary: String? = nil, expanded: Bool = false, onToggle: ((Bool) -> Void)? = nil,
      onLayoutChange: @escaping () -> Void = {}
    ) {
      super.init(frame: .zero)
      axis = .vertical
      spacing = theme.spacing.sm
      isAccessibilityElement = false
      shouldGroupAccessibilityChildren = true
      let deduped = Self.deduplicate(items)
      rows.axis = .vertical
      rows.spacing = theme.spacing.xs
      let complete = deduped.allSatisfy { $0["status"].string == "done" }
      if complete, let summary {
        let toggle = kithwireButton(
          summary, symbol: expanded ? "chevron.down" : "chevron.forward", theme: theme
        ) {}
        // A disclosure, not a filled control: primary ink on whatever is behind it.
        toggle.configurationUpdateHandler = nil
        toggle.configuration?.background.backgroundColor = .clear
        toggle.configuration?.baseForegroundColor = theme.palette.primary
        toggle.contentHorizontalAlignment = .leading
        toggle.accessibilityValue = expanded ? strings.expanded : strings.collapsed
        toggleButton = toggle
        toggle.addAction(
          UIAction { [weak self, weak toggle] _ in
            guard let self else { return }
            self.rows.isHidden.toggle()
            let isExpanded = !self.rows.isHidden
            toggle?.configuration?.image = UIImage(
              systemName: isExpanded ? "chevron.down" : "chevron.forward")
            toggle?.accessibilityValue = isExpanded ? strings.expanded : strings.collapsed
            onToggle?(isExpanded)
            onLayoutChange()
          }, for: .touchUpInside)
        rows.isHidden = !expanded
        addArrangedSubview(toggle)
      }
      addArrangedSubview(rows)
      for item in deduped {
        let status = item["status"].string
        let icon =
          status == "done" ? "✓" : status == "error" ? "!" : status == "running" ? "◉" : "○"
        let label = kithwireLabel("\(icon) \(item["label"].string)", theme: theme, caption: true)
        label.textColor =
          status == "error"
          ? theme.palette.error : status == "done" ? theme.palette.success : theme.palette.textMuted
        label.accessibilityLabel = item["label"].string + ", " + status
        rows.addArrangedSubview(label)
      }
    }
    public override var accessibilityElements: [Any]? {
      get {
        if let customAccessibilityElements { return customAccessibilityElements }
        var elements: [Any] = []
        if let toggleButton, !toggleButton.isHidden {
          elements.append(toggleButton)
        }
        if !rows.isHidden {
          elements.append(contentsOf: rows.arrangedSubviews.filter { !$0.isHidden })
        }
        return elements
      }
      set { customAccessibilityElements = newValue }
    }
    static func deduplicate(_ items: [JSONValue]) -> [JSONValue] {
      var result: [JSONValue] = []
      var indexById: [String: Int] = [:]
      for item in items {
        let id = item["id"].string
        if !id.isEmpty, let existing = indexById[id] {
          result[existing] = item
        } else {
          if !id.isEmpty { indexById[id] = result.count }
          result.append(item)
        }
      }
      return result
    }
    public required init(coder: NSCoder) { fatalError("Use init") }
  }
#endif
