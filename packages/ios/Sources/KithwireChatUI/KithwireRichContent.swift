#if canImport(UIKit)
  import UIKit
  import ImageIO
  import KithwireChat

  func kithwireUnhyphenatedText(
    _ text: String, alignment: NSTextAlignment = .natural,
    lineBreakMode: NSLineBreakMode = .byWordWrapping
  ) -> NSAttributedString {
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = alignment
    paragraph.lineBreakMode = lineBreakMode
    paragraph.lineBreakStrategy = []
    paragraph.hyphenationFactor = 0
    paragraph.usesDefaultHyphenation = false
    return NSAttributedString(string: text, attributes: [.paragraphStyle: paragraph])
  }

  func kithwireScaledFont(
    _ font: UIFont, textStyle: UIFont.TextStyle, compatibleWith traitCollection: UITraitCollection
  ) -> UIFont {
    if font.kithwireIsScaled { return font }
    if traitCollection.preferredContentSizeCategory == .unspecified {
      if font.fontDescriptor.object(forKey: .textStyle) != nil {
        return font
      }
      return UIFontMetrics(forTextStyle: textStyle).scaledFont(for: font)
    }
    if let style = font.fontDescriptor.object(forKey: .textStyle) as? UIFont.TextStyle {
      return UIFont.preferredFont(forTextStyle: style, compatibleWith: traitCollection)
    }
    return UIFontMetrics(forTextStyle: textStyle).scaledFont(
      for: font, compatibleWith: traitCollection)
  }

  extension UIFont {
    /// Whether `UIFontMetrics` made this font. It refuses, with an exception, to scale one twice,
    /// and nothing but equality tells such a font from a plain one.
    fileprivate var kithwireIsScaled: Bool {
      fontDescriptor.object(forKey: .textStyle) == nil
        && self != UIFont(descriptor: fontDescriptor, size: pointSize)
    }
  }

  extension KithwireTheme {
    /// `font` for a label that adjusts to the text size: a host's own font grows with it too, as
    /// the system's text styles do by themselves.
    func readerFont(_ font: UIFont, _ textStyle: UIFont.TextStyle) -> UIFont {
      guard font.fontDescriptor.object(forKey: .textStyle) == nil, !font.kithwireIsScaled else {
        return font
      }
      return UIFontMetrics(forTextStyle: textStyle).scaledFont(for: font)
    }
    var bodyReaderFont: UIFont { readerFont(bodyFont, .body) }
    var captionReaderFont: UIFont { readerFont(captionFont, .caption1) }
    var titleReaderFont: UIFont { readerFont(titleFont, .headline) }
  }

  @MainActor func kithwireLabel(
    _ text: String, theme: KithwireTheme, caption: Bool = false,
    lineBreakMode: NSLineBreakMode = .byWordWrapping
  ) -> UILabel {
    let label = UILabel()
    label.numberOfLines = 0
    label.font = caption ? theme.captionReaderFont : theme.bodyReaderFont
    label.textColor = caption ? theme.palette.textMuted : theme.palette.text
    label.lineBreakMode = lineBreakMode
    label.lineBreakStrategy = []
    label.adjustsFontForContentSizeCategory = true
    label.attributedText = kithwireUnhyphenatedText(
      text, alignment: .natural, lineBreakMode: lineBreakMode)
    return label
  }

  enum KithwireButtonRole { case standard, primaryAction, secondaryAction, suggestion }

  /// A filled button with explicit, opaque colours in every state: UIKit's own disabled
  /// dimming would draw its title and fill translucent. Inactive actions keep a
  /// visible boundary and muted ink. A suggestion is an outline in the primary colour, lighter than
  /// the messages around it, and drawn smaller than the 44 points it answers to.
  @MainActor func kithwireButton(
    _ title: String, symbol: String? = nil, theme: KithwireTheme,
    role: KithwireButtonRole = .standard,
    action: @escaping () -> Void
  ) -> UIButton {
    let button = UIButton(type: .system)
    var config = UIButton.Configuration.filled()
    config.title = title
    config.image = symbol.flatMap { UIImage(systemName: $0) }
    config.imagePadding = 8
    if role != .standard {
      config.cornerStyle = .fixed
      config.background.cornerRadius = theme.radius.pill
    } else {
      config.cornerStyle = .medium
    }
    let side: CGFloat = role == .suggestion ? 16 : 12
    config.contentInsets = NSDirectionalEdgeInsets(
      top: 12, leading: side, bottom: 12, trailing: side)
    if role == .suggestion {
      // Half its height on one line of text; a longer reply keeps the same corners.
      config.background.cornerRadius = min(theme.radius.pill, 18)
      config.background.backgroundInsets = NSDirectionalEdgeInsets(
        top: 4, leading: 0, bottom: 4, trailing: 0)
    }
    config.titleLineBreakMode = .byWordWrapping
    button.configuration = config
    let palette = theme.palette
    let bodyFont = theme.bodyFont
    button.configurationUpdateHandler = { button in
      guard var config = button.configuration else { return }
      let font = kithwireScaledFont(
        bodyFont, textStyle: .body, compatibleWith: button.traitCollection)
      let suggestion = role == .suggestion
      let activeCard = role != .standard && !suggestion && button.isEnabled
      let filled = role == .primaryAction && button.isEnabled
      let fill: UIColor
      if suggestion {
        fill = button.isHighlighted ? palette.primary.withAlphaComponent(0.12) : palette.background
      } else {
        fill = filled ? palette.action : palette.bubbleIncoming
      }
      let ink: UIColor
      if !button.isEnabled {
        ink = palette.textMuted
      } else if filled {
        ink = palette.actionText
      } else {
        ink = activeCard ? palette.text : palette.primary
      }
      config.baseBackgroundColor = fill
      config.baseForegroundColor = ink
      config.background.backgroundColor = fill
      config.background.backgroundColorTransformer = UIConfigurationColorTransformer { _ in fill }
      config.background.strokeColor =
        suggestion
        ? palette.primary.withAlphaComponent(0.4) : activeCard ? fill : palette.controlBorder
      config.background.strokeWidth = 1
      config.imageColorTransformer = UIConfigurationColorTransformer { _ in ink }
      config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
        var attributes = $0
        attributes.font = font
        attributes.foregroundColor = ink
        return attributes
      }
      button.configuration = config
    }
    button.updateConfiguration()
    button.titleLabel?.numberOfLines = 0
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    button.addAction(UIAction { _ in action() }, for: .touchUpInside)
    return button
  }

  /// A bounded image preview with explicit loading, failure and retry states.
  @MainActor public final class KithwireRemoteImageView: UIStackView {
    private static let cache: NSCache<NSString, UIImage> = {
      let cache = NSCache<NSString, UIImage>()
      cache.totalCostLimit = 32 * 1024 * 1024
      return cache
    }()
    public let preview = UIImageView()
    public let status = UILabel()
    public let retry = UIButton(type: .system)
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var heightConstraint: NSLayoutConstraint!
    private var task: Task<Void, Never>?
    private let source: () async throws -> URL
    private let strings: KithwireStringSet
    private let session: URLSession
    public init(
      theme: KithwireTheme, strings: KithwireStringSet, session: URLSession = .shared,
      source: @escaping () async throws -> URL
    ) {
      self.session = session
      self.source = source
      self.strings = strings
      super.init(frame: .zero)
      axis = .vertical
      spacing = theme.spacing.sm
      preview.contentMode = .scaleAspectFit
      preview.clipsToBounds = true
      preview.layer.cornerRadius = theme.radius.control
      preview.backgroundColor = theme.palette.bubbleIncoming
      heightConstraint = preview.heightAnchor.constraint(equalToConstant: 160)
      heightConstraint.isActive = true
      preview.isAccessibilityElement = true
      preview.accessibilityLabel = strings.imagePreview
      status.font = theme.captionReaderFont
      status.adjustsFontForContentSizeCategory = true
      status.textColor = theme.palette.textMuted
      status.textAlignment = .center
      status.numberOfLines = 0
      retry.setTitle(strings.retry, for: .normal)
      retry.tintColor = theme.palette.primary
      retry.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      retry.addAction(UIAction { [weak self] _ in self?.load() }, for: .touchUpInside)
      [preview, spinner, status, retry].forEach(addArrangedSubview)
      load()
    }
    public required init(coder: NSCoder) { fatalError("Use init(theme:strings:source:)") }
    private func applyImage(_ image: UIImage) {
      preview.image = image
      let targetWidth = max(bounds.width, 260)
      let ratio = image.size.height / max(image.size.width, 1)
      heightConstraint.constant = min(260, max(80, (targetWidth * ratio).rounded()))
      preview.isHidden = false
      status.isHidden = true
      spinner.stopAnimating()
    }
    public func load() {
      task?.cancel()
      preview.isHidden = false
      retry.isHidden = true
      status.isHidden = false
      status.text = strings.loading
      spinner.startAnimating()
      let source = self.source
      let session = self.session
      task = Task { [weak self] in
        do {
          let url = try await source()
          guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme) else {
            throw KithwireError(4000, "Unsupported URL")
          }
          let key = url.absoluteString as NSString
          if let cached = Self.cache.object(forKey: key) {
            guard !Task.isCancelled, let self else { return }
            applyImage(cached)
            onLayoutChange?()
            return
          }
          let (data, response) = try await session.data(from: url)
          guard !Task.isCancelled else { return }
          guard let response = response as? HTTPURLResponse,
            (200..<300).contains(response.statusCode), data.count <= 25 * 1024 * 1024
          else { throw KithwireError(4000, "Preview unavailable") }
          let decoded: (CGImage, Int)? = await Task.detached(priority: .userInitiated) {
            guard !Task.isCancelled,
              let imageSource = CGImageSourceCreateWithData(data as CFData, nil),
              let cgImage = CGImageSourceCreateThumbnailAtIndex(
                imageSource, 0,
                [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceThumbnailMaxPixelSize: 1200,
                  kCGImageSourceCreateThumbnailWithTransform: true,
                ] as CFDictionary)
            else { return nil }
            return (cgImage, cgImage.bytesPerRow * cgImage.height)
          }.value
          guard !Task.isCancelled else { return }
          guard let (cgImage, cost) = decoded else {
            throw KithwireError(4000, "Preview unavailable")
          }
          let image = UIImage(cgImage: cgImage)
          Self.cache.setObject(image, forKey: key, cost: cost)
          guard !Task.isCancelled, let self else { return }
          applyImage(image)
        } catch {
          guard !Task.isCancelled, let self else { return }
          spinner.stopAnimating()
          status.text = strings.previewUnavailable
          retry.isHidden = false
        }
        self?.onLayoutChange?()
      }
    }
    public var onLayoutChange: (() -> Void)?
    deinit { task?.cancel() }
  }

  @MainActor public final class KithwireAttachmentView: UIStackView {
    public let attachment: Attachment
    public let openButton: UIButton
    private var remoteImage: KithwireRemoteImageView?
    private var customAccessibilityElements: [Any]?
    public init(
      attachment: Attachment, theme: KithwireTheme, strings: KithwireStringSet,
      session: URLSession = .shared,
      source: @escaping () async throws -> URL, onOpen: @escaping () -> Void
    ) {
      self.attachment = attachment
      openButton = kithwireButton(
        attachment.mimeType.hasPrefix("video/") ? strings.playVideo : strings.openFile,
        symbol: attachment.mimeType.hasPrefix("video/")
          ? "play.circle.fill" : "arrow.down.document", theme: theme, action: onOpen)
      super.init(frame: .zero)
      let isImage = attachment.mimeType.hasPrefix("image/")
      let isVideo = attachment.mimeType.hasPrefix("video/")
      axis = isImage ? .vertical : .horizontal
      alignment = isImage ? .fill : .center
      spacing = theme.spacing.md
      isLayoutMarginsRelativeArrangement = true
      layoutMargins =
        isImage
        ? .zero
        : UIEdgeInsets(
          top: theme.spacing.md, left: theme.spacing.md, bottom: theme.spacing.md,
          right: theme.spacing.md)
      backgroundColor = isImage ? .clear : theme.palette.surface
      layer.cornerRadius = theme.radius.control
      // The whole row is one control, so its edge is a control boundary.
      layer.borderWidth = isImage ? 0 : 1
      layer.borderColor = theme.palette.controlBorder.cgColor
      accessibilityIdentifier = "kithwire.attachment.\(attachment.storageKey)"
      isAccessibilityElement = false
      shouldGroupAccessibilityChildren = true
      openButton.accessibilityLabel = "\(strings.openFile): \(attachment.fileName)"
      if isImage {
        let image = KithwireRemoteImageView(
          theme: theme, strings: strings, session: session, source: source)
        remoteImage = image
        image.onLayoutChange = { [weak self] in self?.onLayoutChange?() }
        image.preview.isAccessibilityElement = false
        openButton.configurationUpdateHandler = nil
        openButton.configuration = .plain()
        openButton.setTitle(nil, for: .normal)
        openButton.setImage(nil, for: .normal)
        // Overlay only the preview; the retry control remains independently accessible.
        openButton.translatesAutoresizingMaskIntoConstraints = false
        image.addSubview(openButton)
        NSLayoutConstraint.activate([
          openButton.leadingAnchor.constraint(equalTo: image.preview.leadingAnchor),
          openButton.trailingAnchor.constraint(equalTo: image.preview.trailingAnchor),
          openButton.topAnchor.constraint(equalTo: image.preview.topAnchor),
          openButton.bottomAnchor.constraint(equalTo: image.preview.bottomAnchor),
        ])
        addArrangedSubview(image)
      } else {
        let icon = UIImageView(image: UIImage(systemName: isVideo ? "play.rectangle" : "doc.text"))
        icon.tintColor = theme.palette.textMuted
        icon.contentMode = .scaleAspectFit
        icon.widthAnchor.constraint(equalToConstant: 24).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 24).isActive = true
        addArrangedSubview(icon)
        let labels = UIStackView()
        labels.axis = .vertical
        labels.spacing = 4
        let size = ByteCountFormatter.string(
          fromByteCount: attachment.fileSize, countStyle: .file)
        let name = kithwireLabel(
          attachment.fileName, theme: theme, lineBreakMode: .byTruncatingMiddle)
        name.font = UIFont.preferredFont(forTextStyle: .subheadline)
        name.numberOfLines = 2
        let details = kithwireLabel(
          [(attachment.fileName as NSString).pathExtension.uppercased(), size]
            .filter { !$0.isEmpty }.joined(separator: " · "), theme: theme, caption: true)
        // The whole row is one control, so its parts are not separate VoiceOver elements.
        name.isAccessibilityElement = false
        details.isAccessibilityElement = false
        labels.addArrangedSubview(name)
        labels.addArrangedSubview(details)
        addArrangedSubview(labels)
        // Decorative trailing affordance; `openButton` covers the whole row as its tap target.
        let affordance = UIImageView(
          image: UIImage(systemName: isVideo ? "play.circle" : "arrow.down"))
        affordance.tintColor = theme.palette.primary
        affordance.contentMode = .center
        affordance.widthAnchor.constraint(equalToConstant: 44).isActive = true
        addArrangedSubview(affordance)
        openButton.configurationUpdateHandler = nil
        openButton.configuration = .plain()
        openButton.setTitle(nil, for: .normal)
        openButton.setImage(nil, for: .normal)
        openButton.accessibilityLabel =
          "\(isVideo ? strings.playVideo : strings.openFile): \(attachment.fileName), \(size)"
        openButton.translatesAutoresizingMaskIntoConstraints = false
        addSubview(openButton)
        NSLayoutConstraint.activate([
          openButton.leadingAnchor.constraint(equalTo: leadingAnchor),
          openButton.trailingAnchor.constraint(equalTo: trailingAnchor),
          openButton.topAnchor.constraint(equalTo: topAnchor),
          openButton.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
        heightAnchor.constraint(greaterThanOrEqualToConstant: 72).isActive = true
      }
    }
    public var onLayoutChange: (() -> Void)?
    public override var accessibilityElements: [Any]? {
      get {
        if let customAccessibilityElements { return customAccessibilityElements }
        var elements: [Any] = [openButton]
        if let remoteImage {
          if !remoteImage.status.isHidden, !(remoteImage.status.text ?? "").isEmpty {
            elements.append(remoteImage.status)
          }
          if !remoteImage.retry.isHidden {
            elements.append(remoteImage.retry)
          }
        }
        return elements
      }
      set { customAccessibilityElements = newValue }
    }
    public required init(coder: NSCoder) {
      fatalError("Use init(attachment:theme:strings:source:onOpen:)")
    }
  }

  /// Built-in interoperable link/action cards. Registry overrides retain precedence.
  @MainActor public final class KithwireCardView: UIStackView {
    public let actionButtons = UIStackView()
    private let headingLabel: UILabel
    private let cardBodyLabel: UILabel?
    private var linkPreview: KithwireRemoteImageView?
    private var linkImageButton: UIButton?
    private var linkOpenButton: UIButton?
    private var customAccessibilityElements: [Any]?
    public init(
      message: Message, theme: KithwireTheme, strings: KithwireStringSet,
      session: URLSession = .shared,
      pending: Bool = false, error: String? = nil,
      resolveUser: (String) -> String = { $0 },
      onAction: @escaping (String, JSONObject) -> Void, onOpenURL: @escaping (URL) -> Void
    ) {
      let meta = message.metadata
      let kind = message.customType ?? ""
      let link = ["link", "link_preview"].contains(kind)
      let actionable = ["action", "action_card"].contains(kind)
      let heading = kithwireLabel(
        meta["title"]?.string.isEmpty == false
          ? meta["title"]!.string
          : (link ? strings.link : actionable ? strings.actionRequired : strings.unsupportedCard),
        theme: theme)
      heading.font = theme.titleReaderFont
      let body = meta[link ? "description" : "body"]?.string ?? message.content
      let bodyLabel = body.isEmpty ? nil : kithwireLabel(body, theme: theme)
      self.headingLabel = heading
      self.cardBodyLabel = bodyLabel
      super.init(frame: .zero)
      axis = .vertical
      spacing = theme.spacing.md
      isLayoutMarginsRelativeArrangement = true
      layoutMargins = UIEdgeInsets(
        top: theme.spacing.card, left: theme.spacing.card, bottom: theme.spacing.card,
        right: theme.spacing.card)
      layer.cornerRadius = theme.radius.card
      layer.cornerCurve = .continuous
      backgroundColor = theme.palette.surface
      accessibilityIdentifier = "kithwire.card.\(message.clientMsgId)"
      isAccessibilityElement = false
      shouldGroupAccessibilityChildren = true
      // A link preview is one control, so its edge is a control boundary; other cards are outlined.
      layer.borderColor = (link ? theme.palette.controlBorder : theme.palette.border).cgColor
      layer.borderWidth = link ? 1 : 0.5
      addArrangedSubview(heading)
      if let bodyLabel { addArrangedSubview(bodyLabel) }
      if link {
        var preview: KithwireRemoteImageView?
        if let raw = meta["imageUrl"]?.string, let url = URL(string: raw),
          let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
          let host = url.host, !host.isEmpty
        {
          let image = KithwireRemoteImageView(theme: theme, strings: strings, session: session) {
            url
          }
          image.onLayoutChange = { [weak self] in self?.onLayoutChange?() }
          insertArrangedSubview(image, at: 0)
          preview = image
          linkPreview = image
        }
        if let url = meta["url"].flatMap({ URL(string: $0.string) }),
          let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
          let host = url.host, !host.isEmpty
        {
          let hostLabel = kithwireLabel(host, theme: theme, caption: true)
          addArrangedSubview(hostLabel)
          let open = kithwireButton(heading.text ?? host, theme: theme) { onOpenURL(url) }
          open.configurationUpdateHandler = nil
          open.configuration = .plain()
          open.setTitle(nil, for: .normal)
          open.accessibilityLabel = [heading.text, bodyLabel?.text, host, strings.openLink]
            .compactMap { $0 }.joined(separator: ", ")
          linkOpenButton = open
          // The overlay speaks for the text; the image and its Retry stay separately reachable.
          for label in [heading, bodyLabel, hostLabel] { label?.isAccessibilityElement = false }
          open.translatesAutoresizingMaskIntoConstraints = false
          addSubview(open)
          NSLayoutConstraint.activate([
            open.leadingAnchor.constraint(equalTo: leadingAnchor),
            open.trailingAnchor.constraint(equalTo: trailingAnchor),
            // Cover text below the preview so a failed image's Retry stays tappable.
            open.topAnchor.constraint(equalTo: preview?.bottomAnchor ?? topAnchor),
            open.bottomAnchor.constraint(equalTo: bottomAnchor),
          ])
          if let preview {
            let imageTap = UIButton(type: .system)
            imageTap.accessibilityLabel = open.accessibilityLabel
            imageTap.addAction(UIAction { _ in onOpenURL(url) }, for: .touchUpInside)
            imageTap.translatesAutoresizingMaskIntoConstraints = false
            preview.preview.isAccessibilityElement = false
            preview.addSubview(imageTap)
            linkImageButton = imageTap
            NSLayoutConstraint.activate([
              imageTap.leadingAnchor.constraint(equalTo: preview.preview.leadingAnchor),
              imageTap.trailingAnchor.constraint(equalTo: preview.preview.trailingAnchor),
              imageTap.topAnchor.constraint(equalTo: preview.preview.topAnchor),
              imageTap.bottomAnchor.constraint(equalTo: preview.preview.bottomAnchor),
            ])
          }
        } else {
          addArrangedSubview(kithwireLabel(strings.invalidLink, theme: theme, caption: true))
        }
      }
      if actionable {
        let actions = meta["actions"]?.array ?? []
        let last = meta["_actions"]?.array.last
        actionButtons.axis = .vertical
        actionButtons.spacing = theme.spacing.sm
        actionButtons.isAccessibilityElement = false
        actionButtons.shouldGroupAccessibilityChildren = true
        var seenIds = Set<String>()
        for option in (last == nil ? actions : []) {
          let id = option["id"].string
          guard !id.isEmpty, seenIds.insert(id).inserted else { continue }
          // The first action is primary; while one is being sent, every action is inactive.
          let button = kithwireButton(
            option["label"].string.isEmpty ? id : option["label"].string, theme: theme,
            role: actionButtons.arrangedSubviews.isEmpty ? .primaryAction : .secondaryAction
          ) { onAction(id, [:]) }
          button.accessibilityIdentifier = "kithwire.action.\(id)"
          button.isEnabled = !pending && last == nil && message.id > 0
          if pending { button.accessibilityValue = strings.pending }
          actionButtons.addArrangedSubview(button)
        }
        actionButtons.accessibilityElements = actionButtons.arrangedSubviews.filter { !$0.isHidden }
        // Answered cards have no buttons; hiding the empty stack avoids an extra spacing gap.
        actionButtons.isHidden = actionButtons.arrangedSubviews.isEmpty
        addArrangedSubview(actionButtons)
        if let last {
          let id = last["action"].string
          let label = actions.first { $0["id"].string == id }?["label"].string ?? id
          let result = kithwireLabel(
            "\(strings.answered): \(label) · \(resolveUser(last["user_id"].string))", theme: theme,
            caption: true
          )
          result.textColor = theme.palette.success
          addArrangedSubview(result)
        } else if pending {
          addArrangedSubview(kithwireLabel(strings.pending, theme: theme, caption: true))
        } else if let error {
          let label = kithwireLabel(error + "\n" + strings.tryAgain, theme: theme, caption: true)
          label.textColor = theme.palette.error
          addArrangedSubview(label)
        } else if actions.isEmpty {
          addArrangedSubview(kithwireLabel(strings.noActions, theme: theme, caption: true))
        }
      }
    }
    var accessibilitySummaryParts: [String] {
      if let open = linkOpenButton {
        return [open.accessibilityLabel].compactMap { $0 }.filter { !$0.isEmpty }
      }
      return [headingLabel.text, cardBodyLabel?.text].compactMap { $0 }.filter { !$0.isEmpty }
    }
    public override var accessibilityElements: [Any]? {
      get {
        if let customAccessibilityElements { return customAccessibilityElements }
        var elements: [Any] = []
        if let open = linkOpenButton {
          if let preview = linkPreview {
            if let imageButton = linkImageButton, !preview.preview.isHidden {
              elements.append(imageButton)
            }
            if !preview.status.isHidden, !(preview.status.text ?? "").isEmpty {
              elements.append(preview.status)
            }
            if !preview.retry.isHidden {
              elements.append(preview.retry)
            }
          }
          elements.append(open)
          return elements
        }
        for view in arrangedSubviews where !view.isHidden {
          if view === actionButtons {
            elements.append(contentsOf: actionButtons.arrangedSubviews.filter { !$0.isHidden })
          } else {
            elements.append(view)
          }
        }
        return elements
      }
      set { customAccessibilityElements = newValue }
    }
    public var onLayoutChange: (() -> Void)?
    public required init(coder: NSCoder) {
      fatalError("Use init(message:theme:strings:pending:error:onAction:onOpenURL:)")
    }
  }
#endif
