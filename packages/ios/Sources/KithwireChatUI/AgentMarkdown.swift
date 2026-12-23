#if canImport(UIKit)
  import UIKit

  extension NSAttributedString.Key {
    /// The `URL` a stretch of Agent text opens. Not `.link`: a label would draw that its own way.
    static let kithwireLink = NSAttributedString.Key("io.github.kithwire.link")
    /// Code, in which a bare URL is only text.
    static let kithwireCode = NSAttributedString.Key("io.github.kithwire.code")
  }

  /// The Markdown an Agent writes, as styled text. Raw HTML is shown as written, an image by its
  /// alternative text, and only an unambiguous http(s) link can be opened.
  enum AgentMarkdown {
    struct Link: Equatable {
      let range: NSRange
      let url: URL
      /// The text that is the link.
      let name: String
    }

    static func render(
      _ source: String, theme: KithwireTheme, compatibleWith traits: UITraitCollection? = nil
    ) -> NSAttributedString {
      let style = Style(theme: theme, traits: traits)
      let options = AttributedString.MarkdownParsingOptions(
        allowsExtendedAttributes: false, interpretedSyntax: .full,
        failurePolicy: .returnPartiallyParsedIfPossible)
      guard let parsed = try? AttributedString(markdown: source, options: options) else {
        return style.plain(source)
      }
      var renderer = Renderer(style: style)
      for run in parsed.runs {
        renderer.append(
          String(parsed[run.range].characters), block: run.presentationIntent?.components ?? [],
          inline: run.inlinePresentationIntent ?? [], link: run.link)
      }
      let text = renderer.finish()
      // Nothing but syntax (a link definition, say): show what the Agent wrote.
      guard !text.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        return style.plain(source)
      }
      linkBareURLs(text, style: style)
      return text
    }

    /// The words without the marks, on one line, for a preview.
    static func plainText(_ source: String) -> String {
      render(source, theme: .standard()).string
        .split(whereSeparator: \.isNewline).joined(separator: " ")
        .trimmingCharacters(in: .whitespaces)
    }

    static func links(in text: NSAttributedString) -> [Link] {
      var links: [Link] = []
      text.enumerateAttribute(
        .kithwireLink, in: NSRange(location: 0, length: text.length)
      ) { value, range, _ in
        guard let url = value as? URL else { return }
        links.append(
          Link(range: range, url: url, name: (text.string as NSString).substring(with: range)))
      }
      return links
    }

    /// `url` when a tap may open it: http(s), with a host, and no user name that could pass for one.
    static func openable(_ url: URL?) -> URL? {
      guard let url, let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
        let host = url.host, !host.isEmpty, url.user == nil, url.password == nil
      else { return nil }
      return url
    }

    private static let bareURL = try! NSRegularExpression(
      pattern: "https?://[^\\s<>\"]+", options: .caseInsensitive)

    /// A URL written without link syntax opens too, except inside code.
    private static func linkBareURLs(_ text: NSMutableAttributedString, style: Style) {
      let whole = NSRange(location: 0, length: text.length)
      let string = text.string as NSString
      for match in bareURL.matches(in: text.string, range: whole) {
        var end = NSMaxRange(match.range)
        while end > match.range.location,
          ".,;:!?)]'*_".contains(string.substring(with: NSRange(location: end - 1, length: 1)))
        {
          end -= 1
        }
        let range = NSRange(location: match.range.location, length: end - match.range.location)
        var taken = false
        text.enumerateAttributes(in: range) { attributes, _, _ in
          if attributes[.kithwireLink] != nil || attributes[.kithwireCode] != nil { taken = true }
        }
        guard !taken, let url = openable(URL(string: string.substring(with: range))) else {
          continue
        }
        text.addAttributes(style.link(url), range: range)
      }
    }

    struct Style {
      let font: UIFont
      let palette: KithwireTheme.Palette
      let step: CGFloat

      init(theme: KithwireTheme, traits: UITraitCollection?) {
        palette = theme.palette
        step = theme.spacing.lg
        // A label scales a text-style font by itself, but not the fonts derived from one here.
        if let traits, traits.preferredContentSizeCategory != .unspecified,
          let style = theme.bodyFont.fontDescriptor.object(forKey: .textStyle) as? UIFont.TextStyle
        {
          font = UIFont.preferredFont(forTextStyle: style, compatibleWith: traits)
        } else {
          font = theme.bodyReaderFont
        }
      }

      func plain(_ text: String) -> NSAttributedString {
        let styled = NSMutableAttributedString(attributedString: kithwireUnhyphenatedText(text))
        styled.addAttributes(
          [.font: font, .foregroundColor: palette.text],
          range: NSRange(location: 0, length: styled.length))
        return styled
      }

      /// A link keeps its underline: colour alone never marks it.
      func link(_ url: URL) -> [NSAttributedString.Key: Any] {
        [
          .kithwireLink: url, .foregroundColor: palette.primary,
          .underlineStyle: NSUnderlineStyle.single.rawValue,
        ]
      }

      func font(bold: Bool, italic: Bool, code: Bool, scale: CGFloat) -> UIFont {
        let size = font.pointSize * scale
        if code { return .monospacedSystemFont(ofSize: size, weight: bold ? .bold : .regular) }
        var traits = font.fontDescriptor.symbolicTraits
        if bold { traits.insert(.traitBold) }
        if italic { traits.insert(.traitItalic) }
        guard let descriptor = font.fontDescriptor.withSymbolicTraits(traits) else {
          // A host's font may come without an italic; its bold still counts.
          return italic
            ? self.font(bold: bold, italic: false, code: false, scale: scale) : font.withSize(size)
        }
        return UIFont(descriptor: descriptor, size: size)
      }
    }

    private struct Renderer {
      typealias Block = [PresentationIntent.IntentType]
      let style: Style
      private let text = NSMutableAttributedString()
      /// The block being written, innermost container first, and where it began.
      private var block: Block?
      private var blockStart = 0
      private var openedItem: Int?
      /// How far the text of each list item stands in from the item around it.
      private var items: [Int: CGFloat] = [:]

      init(style: Style) { self.style = style }

      mutating func append(
        _ run: String, block next: Block, inline: InlinePresentationIntent, link: URL?
      ) {
        if block.map({ $0.map(\.identity) }) != next.map(\.identity) { begin(next) }
        var code = inline.contains(.code)
        var bold = inline.contains(.stronglyEmphasized)
        var scale: CGFloat = 1
        var quoted = false
        var written = run
        for component in next {
          switch component.kind {
          case .header(let level):
            bold = true
            scale = level == 1 ? 1.25 : level == 2 ? 1.125 : 1
          case .codeBlock:
            code = true
            while written.hasSuffix("\n") { written.removeLast() }
          case .thematicBreak: written = "———"
          case .tableHeaderRow: bold = true
          case .blockQuote: quoted = true
          default: break
          }
        }
        // An Agent breaks a line where it wants one, as people do in chat.
        if inline.contains(.softBreak) || inline.contains(.lineBreak) { written = "\n" }
        let italic = inline.contains(.emphasized)
        let font = style.font(bold: bold, italic: italic, code: code, scale: scale)
        var attributes: [NSAttributedString.Key: Any] = [
          .font: font,
          .foregroundColor: quoted ? style.palette.textMuted : style.palette.text,
        ]
        if italic, !code, !font.fontDescriptor.symbolicTraits.contains(.traitItalic) {
          attributes[.obliqueness] = 0.2
        }
        if code {
          attributes[.kithwireCode] = true
          attributes[.backgroundColor] = style.palette.surface
        }
        if inline.contains(.strikethrough) {
          attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        }
        if let url = AgentMarkdown.openable(link) {
          attributes.merge(style.link(url)) { $1 }
        }
        text.append(NSAttributedString(string: written, attributes: attributes))
      }

      mutating func finish() -> NSMutableAttributedString {
        endBlock()
        return text
      }

      private mutating func begin(_ next: Block) {
        endBlock()
        if let block, text.length > 0 {
          text.append(style.plain(Self.separator(from: block, to: next)))
        }
        blockStart = text.length
        block = next
        openedItem = nil
        // The innermost item that has not shown its marker yet; the ones around it open with it.
        for (index, component) in next.enumerated() {
          guard case .listItem(let ordinal) = component.kind,
            items[component.identity] == nil
          else { continue }
          items[component.identity] = style.step
          guard openedItem == nil else { continue }
          openedItem = component.identity
          var ordered = false
          if next.indices.contains(index + 1), case .orderedList = next[index + 1].kind {
            ordered = true
          }
          let marker = NSMutableAttributedString(
            attributedString: style.plain(ordered ? "\(ordinal). " : "• "))
          // The marker is as wide as the indent, so wrapped lines start under the item's text.
          let width = marker.size().width
          if width < style.step {
            marker.addAttribute(
              .kern, value: style.step - width,
              range: NSRange(location: marker.length - 1, length: 1))
          } else {
            items[component.identity] = width.rounded(.up)
          }
          text.append(marker)
        }
      }

      /// Blocks stand a blank line apart; the lines of one list or table follow each other.
      private static func separator(from previous: Block, to next: Block) -> String {
        let shared = Set(previous.map(\.identity)).intersection(next.map(\.identity))
        var lines = "\n\n"
        for component in next where shared.contains(component.identity) {
          switch component.kind {
          case .tableHeaderRow, .tableRow: return " | "
          case .table, .orderedList, .unorderedList: lines = "\n"
          default: break
          }
        }
        return lines
      }

      /// Indents the block under the lists and quotes around it. A line break starts a paragraph,
      /// so only the first line has room for a marker.
      private func endBlock() {
        guard let block, text.length > blockStart else { return }
        let indent = block.reduce(CGFloat(0)) {
          switch $1.kind {
          case .listItem: return $0 + (items[$1.identity] ?? style.step)
          case .blockQuote: return $0 + style.step
          default: return $0
          }
        }
        let range = NSRange(location: blockStart, length: text.length - blockStart)
        text.addAttribute(
          .paragraphStyle, value: Self.paragraph(first: indent, rest: indent), range: range)
        guard let openedItem, let width = items[openedItem] else { return }
        let firstLine = (text.string as NSString).paragraphRange(
          for: NSRange(location: blockStart, length: 0))
        text.addAttribute(
          .paragraphStyle, value: Self.paragraph(first: indent - width, rest: indent),
          range: NSIntersectionRange(firstLine, range))
      }

      private static func paragraph(first: CGFloat, rest: CGFloat) -> NSParagraphStyle {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byWordWrapping
        paragraph.lineBreakStrategy = []
        paragraph.hyphenationFactor = 0
        paragraph.usesDefaultHyphenation = false
        paragraph.firstLineHeadIndent = first
        paragraph.headIndent = rest
        return paragraph
      }
    }
  }

  /// Opens the links of a label's Agent text on a tap. Every other touch goes on to the row, so a
  /// long press still opens the message's menu. VoiceOver gets each link as an action.
  @MainActor final class KithwireLinkTaps: NSObject, UIGestureRecognizerDelegate {
    private weak var label: UILabel?
    private var links: [AgentMarkdown.Link] = []
    var onOpen: (URL) -> Void = { _ in }

    init(label: UILabel) {
      self.label = label
      super.init()
      let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
      tap.delegate = self
      label.addGestureRecognizer(tap)
    }

    func update(openLink: String) {
      links = label?.attributedText.map(AgentMarkdown.links) ?? []
      label?.isUserInteractionEnabled = !links.isEmpty
      label?.accessibilityCustomActions =
        links.isEmpty
        ? nil
        : links.map { link in
          UIAccessibilityCustomAction(name: "\(openLink): \(link.name)") { [weak self] _ in
            self?.onOpen(link.url)
            return true
          }
        }
    }

    func url(at point: CGPoint) -> URL? {
      guard let label, !links.isEmpty, let text = label.attributedText else { return nil }
      let storage = NSTextStorage(attributedString: text)
      let layout = NSLayoutManager()
      layout.usesFontLeading = false
      let container = NSTextContainer(
        size: CGSize(width: label.bounds.width, height: .greatestFiniteMagnitude))
      container.lineFragmentPadding = 0
      layout.addTextContainer(container)
      storage.addLayoutManager(layout)
      layout.ensureLayout(for: container)
      return links.first { link in
        var hit = false
        layout.enumerateEnclosingRects(
          forGlyphRange: layout.glyphRange(
            forCharacterRange: link.range, actualCharacterRange: nil),
          withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0), in: container
        ) { rect, stop in
          // A finger is wider than a line of text.
          guard rect.insetBy(dx: -4, dy: -4).contains(point) else { return }
          hit = true
          stop.pointee = true
        }
        return hit
      }?.url
    }

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
      if let url = url(at: tap.location(in: label)) { onOpen(url) }
    }

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch
    ) -> Bool {
      url(at: touch.location(in: label)) != nil
    }
  }

  /// The replies an Agent suggests, one button per line on the side of the User's own messages.
  @MainActor public final class SuggestedRepliesView: UIStackView {
    public init(
      replies: [String], theme: KithwireTheme = .standard(), onReply: @escaping (String) -> Void
    ) {
      super.init(frame: .zero)
      axis = .vertical
      alignment = .trailing
      spacing = theme.spacing.sm
      accessibilityIdentifier = "kithwire.suggestedReplies"
      for reply in replies {
        let button = kithwireButton(reply, theme: theme) { onReply(reply) }
        button.configuration?.cornerStyle = .fixed
        button.configuration?.background.cornerRadius = theme.radius.pill
        addArrangedSubview(button)
      }
    }
    public required init(coder: NSCoder) { fatalError("Use init(replies:theme:onReply:)") }
    public override var accessibilityElements: [Any]? {
      get { arrangedSubviews }
      set {}
    }
  }
#endif
