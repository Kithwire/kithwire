#if canImport(UIKit)
  import XCTest
  import UIKit
  import KithwireChat
  @testable import KithwireChatUI

  /// What an Agent's message shows that a person's does not: Markdown and suggested replies.
  final class AgentMessageTests: XCTestCase {
    private func render(_ source: String) -> NSAttributedString {
      AgentMarkdown.render(source, theme: .standard())
    }

    private func fonts(_ text: NSAttributedString, of words: String) -> UIFont {
      let range = (text.string as NSString).range(of: words)
      return text.attribute(.font, at: range.location, effectiveRange: nil) as! UIFont
    }

    private func message(_ id: Int64, _ sender: String, _ content: String, replies: [String] = [])
      -> Message
    {
      var message = Message(
        channelId: "c", senderId: sender, content: content, clientMsgId: "send-\(id)")
      message.id = id
      message.createdAt = "2026-12-17T10:00:0\(id)Z"
      message.metadata = ["suggested_replies": .array(replies.map { .string($0) })]
      return message
    }

    @MainActor private func show(_ messages: [Message]) -> KithwireChannelViewController {
      let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "c")
      screen.agentIds = ["agent"]
      screen.channelMessages = messages
      screen.loadViewIfNeeded()
      return screen
    }

    @MainActor private func cell(_ screen: KithwireChannelViewController, _ row: Int)
      -> KithwireTextMessageCell
    {
      screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: row, section: 0))
        as! KithwireTextMessageCell
    }

    @MainActor private func replies(_ cell: KithwireTextMessageCell) -> [UIButton] {
      (cell.accessibilityElements ?? []).compactMap { $0 as? UIButton }
    }

    @MainActor func testAHostCanTurnOffTheMessageMenu() {
      let screen = show([message(1, "ada", "hello")])
      func menu() -> UIContextMenuConfiguration? {
        screen.tableView(
          screen.list.table, contextMenuConfigurationForRowAt: IndexPath(row: 0, section: 0),
          point: .zero)
      }
      XCTAssertNotNil(menu())
      screen.messageMenuEnabled = false
      XCTAssertNil(menu())
    }

    func testEmphasisHeadingsAndCodeAreStyledWithoutTheirSyntax() {
      let text = render("# Fever\nTake **rest** and *water*, not `aspirin`.")
      XCTAssertEqual(text.string, "Fever\n\nTake rest and water, not aspirin.")
      XCTAssertTrue(fonts(text, of: "Fever").fontDescriptor.symbolicTraits.contains(.traitBold))
      XCTAssertGreaterThan(fonts(text, of: "Fever").pointSize, fonts(text, of: "Take").pointSize)
      XCTAssertTrue(fonts(text, of: "rest").fontDescriptor.symbolicTraits.contains(.traitBold))
      XCTAssertTrue(fonts(text, of: "water").fontDescriptor.symbolicTraits.contains(.traitItalic))
      XCTAssertTrue(
        fonts(text, of: "aspirin").fontDescriptor.symbolicTraits.contains(.traitMonoSpace))
      XCTAssertFalse(fonts(text, of: "Take").fontDescriptor.symbolicTraits.contains(.traitBold))
    }

    func testListsKeepTheirMarkersAndIndentEveryLine() {
      let text = render(
        "Try:\n\n- rest\n- fluids\n  and soup\n  1. water\n  2. tea\n\nThen call.")
      XCTAssertEqual(
        text.string,
        "Try:\n\n• rest\n• fluids\nand soup\n1. water\n2. tea\n\nThen call.")
      func indent(_ words: String) -> [CGFloat] {
        let at = (text.string as NSString).range(of: words).location
        let style =
          text.attribute(.paragraphStyle, at: at, effectiveRange: nil) as! NSParagraphStyle
        return [style.firstLineHeadIndent, style.headIndent]
      }
      XCTAssertEqual(indent("rest"), [0, 16])
      XCTAssertEqual(indent("and soup"), [16, 16])
      XCTAssertEqual(indent("tea")[0], 16)
      XCTAssertGreaterThanOrEqual(indent("tea")[1], 32)
      XCTAssertEqual(indent("Then"), [0, 0])
    }

    func testTheWrappedLinesOfAnItemStartUnderItsText() {
      let long = String(repeating: "word ", count: 30)
      for source in ["- \(long)", "1. \(long)", "12. \(long)", "- a\n  1. \(long)"] {
        let text = render(source)
        let storage = NSTextStorage(attributedString: text)
        let layout = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: 240, height: 10_000))
        container.lineFragmentPadding = 0
        layout.addTextContainer(container)
        storage.addLayoutManager(layout)
        layout.ensureLayout(for: container)
        let first = layout.glyphIndexForCharacter(
          at: (text.string as NSString).range(of: "word").location)
        var line = NSRange()
        layout.lineFragmentRect(forGlyphAt: first, effectiveRange: &line)
        let wrapped = NSMaxRange(line)
        XCTAssertLessThan(wrapped, layout.numberOfGlyphs)
        XCTAssertEqual(
          layout.location(forGlyphAt: first).x, layout.location(forGlyphAt: wrapped).x,
          accuracy: 1, source)
      }
    }

    @MainActor func testAHostsOwnFontIsUsedThroughoutAndGrowsWithTheTextSize() {
      let own = UIFont(name: "Avenir-Book", size: 16)!
      let large = UITraitCollection(preferredContentSizeCategory: .accessibilityLarge)
      var theme = KithwireTheme.standard()
      theme.bodyFont = own
      let screen = show([])
      screen.theme = theme
      XCTAssertEqual(screen.input.textField.font?.familyName, own.familyName)
      XCTAssertEqual(kithwireLabel("text", theme: theme).font.familyName, own.familyName)
      XCTAssertNotEqual(theme.readerFont(own, .body), own)
      XCTAssertGreaterThan(
        kithwireScaledFont(own, textStyle: .body, compatibleWith: large).pointSize, 16)
      // One the host has scaled itself is left as it is: UIKit refuses to scale it again.
      let scaled = UIFontMetrics(forTextStyle: .body).scaledFont(for: own, compatibleWith: large)
      XCTAssertEqual(theme.readerFont(scaled, .body), scaled)
      XCTAssertEqual(kithwireScaledFont(scaled, textStyle: .body, compatibleWith: large), scaled)
      let replies = SuggestedRepliesView(replies: ["Yes"], theme: theme) { _ in }
      let button = replies.arrangedSubviews[0] as! UIButton
      let title = button.configuration?.titleTextAttributesTransformer?(AttributeContainer())
      XCTAssertEqual(title?.uiKit.font?.familyName, own.familyName)
    }

    @MainActor func testASuggestedReplyIsAnOutlineInThePrimaryColour() {
      let theme = KithwireTheme.standard(appearance: .light)
      let replies = SuggestedRepliesView(replies: ["Yes", "No"], theme: theme) { _ in }
      let button = replies.arrangedSubviews[0] as! UIButton
      let background = button.configuration!.background
      XCTAssertEqual(background.backgroundColor, theme.palette.background)
      XCTAssertEqual(background.strokeColor, theme.palette.primary.withAlphaComponent(0.4))
      // Drawn smaller than it answers to.
      replies.frame.size = replies.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
      replies.layoutIfNeeded()
      XCTAssertGreaterThanOrEqual(button.bounds.height, 44)
      XCTAssertEqual(background.backgroundInsets.top + background.backgroundInsets.bottom, 8)
    }

    func testAFontWithoutAnItalicKeepsItsBoldAndIsSlanted() {
      var theme = KithwireTheme.standard()
      theme.bodyFont = UIFont(name: "MarkerFelt-Thin", size: 16)!
      let text = AgentMarkdown.render("***now*** *soon* later", theme: theme)
      func slant(_ words: String) -> Any? {
        text.attribute(
          .obliqueness, at: (text.string as NSString).range(of: words).location,
          effectiveRange: nil)
      }
      XCTAssertTrue(fonts(text, of: "now").fontDescriptor.symbolicTraits.contains(.traitBold))
      XCTAssertNotNil(slant("now"))
      XCTAssertNotNil(slant("soon"))
      XCTAssertNil(slant("later"))
    }

    func testAQuoteAndTheTextAfterItStandApart() {
      XCTAssertEqual(
        render("Before\n\n> quoted\n\nAfter").string, "Before\n\nquoted\n\nAfter")
      XCTAssertEqual(render("> - one\n> - two").string, "• one\n• two")
    }

    func testOnlyUnambiguousWebLinksCanBeOpened() {
      let links = AgentMarkdown.links(
        in: render(
          "[Book](https://example.com/book) [bad](javascript:alert) "
            + "[odd](https://user@example.com) https://example.com/a_b. `https://example.com/c`"))
      XCTAssertEqual(links.map(\.name), ["Book", "https://example.com/a_b"])
      XCTAssertEqual(
        links.map(\.url.absoluteString), ["https://example.com/book", "https://example.com/a_b"])
    }

    func testRawHTMLAndBareSyntaxAreShownAsWritten() {
      XCTAssertEqual(render("a <b>c</b>").string, "a <b>c</b>")
      XCTAssertEqual(render("[x]: https://example.com").string, "[x]: https://example.com")
      XCTAssertEqual(render("").string, "")
    }

    @MainActor func testOnlyAnAgentsMessageIsReadAsMarkdown() {
      let screen = show([message(1, "bob", "2 **3** 4"), message(2, "agent", "2 **3** 4")])
      XCTAssertEqual(cell(screen, 0).bodyLabel.text, "2 **3** 4")
      let agent = cell(screen, 1)
      XCTAssertEqual(agent.bodyLabel.text, "2 3 4")
      // VoiceOver reads the text, not its syntax.
      XCTAssertTrue(agent.accessibilityLabel?.contains("2 3 4") == true)
    }

    @MainActor func testALinkOpensOnATapAndAsAnAccessibilityAction() throws {
      let cell = KithwireTextMessageCell(style: .default, reuseIdentifier: nil)
      var opened: [String] = []
      cell.onOpenLink = { opened.append($0.absoluteString) }
      func render(message content: String) {
        cell.configure(
          message(1, "agent", content), own: false, grouped: false, theme: .standard(),
          strings: .init(), senderIsAgent: true)
      }
      render(message: "[Book](https://example.com/book)")
      XCTAssertTrue(cell.bodyLabel.isUserInteractionEnabled)
      let action = try XCTUnwrap(cell.bodyLabel.accessibilityCustomActions?.first)
      XCTAssertEqual(action.name, "Open link: Book")
      XCTAssertEqual(action.actionHandler?(action), true)
      XCTAssertEqual(opened, ["https://example.com/book"])

      // A reused row drops the links of the message it showed before.
      render(message: "No link")
      XCTAssertNil(cell.bodyLabel.accessibilityCustomActions)
      XCTAssertFalse(cell.bodyLabel.isUserInteractionEnabled)
    }

    @MainActor func testOnlyTheTextOfALinkTakesTheTouch() {
      let label = UILabel()
      label.numberOfLines = 0
      label.attributedText = render("Before\n\n[Book](https://example.com/book)\n\nAfter")
      label.frame = CGRect(
        origin: .zero, size: label.sizeThatFits(CGSize(width: 300, height: 1000)))
      let taps = KithwireLinkTaps(label: label)
      taps.update(openLink: "Open link")
      let middle = label.bounds.midY
      XCTAssertEqual(
        taps.url(at: CGPoint(x: 10, y: middle))?.absoluteString, "https://example.com/book")
      XCTAssertNil(taps.url(at: CGPoint(x: 10, y: 5)))
      XCTAssertNil(taps.url(at: CGPoint(x: 10, y: label.bounds.maxY - 5)))
      XCTAssertNil(taps.url(at: CGPoint(x: 290, y: middle)))
    }

    @MainActor func testTheNewestAgentMessageShowsItsRepliesUntilTheAnswer() {
      let question = message(2, "agent", "Book?", replies: ["Yes", "No"])
      let screen = show([message(1, "agent", "Hi", replies: ["Old"]), question])
      XCTAssertEqual(replies(cell(screen, 0)), [])
      XCTAssertEqual(replies(cell(screen, 1)).map { $0.configuration?.title }, ["Yes", "No"])
      screen.channelMessages.append(message(3, "alice", "Yes"))
      XCTAssertEqual(replies(cell(screen, 1)), [])
    }

    @MainActor func testAnAnswerTakesTheRepliesOffTheRowOnScreen() throws {
      let question = message(1, "agent", "Book?", replies: ["Yes"])
      let screen = show([question])
      screen.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
      let window = UIWindow(frame: screen.view.frame)
      window.addSubview(screen.view)
      window.isHidden = false
      defer {
        window.isHidden = true
        screen.view.removeFromSuperview()
      }
      func row() throws -> KithwireTextMessageCell {
        screen.view.layoutIfNeeded()
        screen.list.table.layoutIfNeeded()
        return try XCTUnwrap(
          screen.list.table.cellForRow(at: IndexPath(row: 0, section: 0))
            as? KithwireTextMessageCell)
      }
      screen.list.table.reloadData()
      XCTAssertEqual(replies(try row()).count, 1)
      let previous = screen.channelMessages
      screen.channelMessages = [question, message(2, "alice", "Yes")]
      screen.updateRows(from: previous)
      XCTAssertEqual(replies(try row()).count, 0)
    }

    @MainActor func testHeldSendsKeepTheDraft() {
      let screen = show([message(1, "agent", "Book?", replies: ["Yes"])])
      screen.input.textField.text = "My draft"
      screen.input.textField.onTextChange?()
      XCTAssertTrue(screen.input.sendButton.isEnabled)
      screen.sendsHeld = true
      XCTAssertFalse(screen.input.sendButton.isEnabled)
      screen.sendSuggestedReply("Yes")
      XCTAssertEqual(screen.client.messages(channelId: "c").messages.count, 0)
      XCTAssertEqual(screen.input.textField.text, "My draft")
      screen.sendsHeld = false
      XCTAssertTrue(screen.input.sendButton.isEnabled)
    }

    @MainActor func testAPreviewShowsAnAgentsWordsWithoutTheMarks() {
      let last = message(1, "agent", "**Rest** well:\n\n- water\n- soup")
      let channel = ChannelSummary(
        id: "c", type: "chat",
        participants: [
          Participant(userId: "agent", metadata: ["agent": .bool(true)], nickname: "Eve")
        ],
        lastMessage: last)
      XCTAssertEqual(
        KithwireChannelListFormatting.previewText(
          for: channel, currentUserId: "alice", strings: .init()),
        "Rest well: • water • soup")
    }
  }
#endif
