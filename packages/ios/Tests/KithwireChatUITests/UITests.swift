#if canImport(UIKit)
  import XCTest
  import SwiftUI
  import UIKit
  import KithwireChat
  @testable import KithwireChatUI
  final class UITests: XCTestCase {
    @MainActor func testIncrementalRowsPreserveUnaffectedCells() {
      let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "c")
      screen.loadViewIfNeeded()
      screen.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
      let window = UIWindow(frame: screen.view.frame)
      window.addSubview(screen.view)
      window.isHidden = false
      defer {
        window.isHidden = true
        screen.view.removeFromSuperview()
      }
      var first = Message(channelId: "c", senderId: "alice", content: "Keep my cell")
      first.id = 1
      var second = Message(channelId: "c", senderId: "alice", content: "Initial")
      second.id = 2
      screen.channelMessages = [first, second]
      screen.list.table.reloadData()
      screen.view.layoutIfNeeded()
      screen.list.table.layoutIfNeeded()
      let original = screen.list.table.cellForRow(at: IndexPath(row: 0, section: 0))
      XCTAssertNotNil(original)
      let beforeEdit = screen.channelMessages
      second.content = "Stream update"
      screen.channelMessages = [first, second]
      screen.updateRows(from: beforeEdit)
      screen.view.layoutIfNeeded()
      screen.list.table.layoutIfNeeded()
      XCTAssertTrue(screen.list.table.cellForRow(at: IndexPath(row: 0, section: 0)) === original)
      let updated =
        screen.list.table.cellForRow(at: IndexPath(row: 1, section: 0)) as? KithwireTextMessageCell
      XCTAssertEqual(updated?.bodyLabel.text, "Stream update")
      let previous = screen.channelMessages
      var third = Message(channelId: "c", senderId: "alice", content: "Appended")
      third.id = 3
      screen.channelMessages.append(third)
      screen.updateRows(from: previous)
      XCTAssertEqual(screen.list.table.numberOfRows(inSection: 0), 3)
      XCTAssertTrue(screen.list.table.cellForRow(at: IndexPath(row: 0, section: 0)) === original)
    }

    /// Two rows under one key (`client:<clientMsgId>`) must not trap the host app.
    @MainActor func testRowsThatRepeatAMessageKeyUpdateWithoutTrapping() {
      let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "c")
      screen.loadViewIfNeeded()
      screen.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
      let window = UIWindow(frame: screen.view.frame)
      window.addSubview(screen.view)
      window.isHidden = false
      defer {
        window.isHidden = true
        screen.view.removeFromSuperview()
      }
      func bodies() -> [String?] {
        screen.view.layoutIfNeeded()
        screen.list.table.layoutIfNeeded()
        return (0..<screen.list.table.numberOfRows(inSection: 0)).map {
          let cell = screen.list.table.cellForRow(at: IndexPath(row: $0, section: 0))
          return (cell as? KithwireTextMessageCell)?.bodyLabel.text
        }
      }
      var first = Message(channelId: "c", senderId: "alice", content: "First", clientMsgId: "one")
      first.id = 1
      var echo = Message(channelId: "c", senderId: "alice", content: "Echo", clientMsgId: "one")
      echo.id = 2
      var last = Message(channelId: "c", senderId: "bob", content: "Last", clientMsgId: "two")
      last.id = 3
      screen.channelMessages = [first, last]
      screen.list.table.reloadData()
      XCTAssertEqual(bodies(), ["First", "Last"])
      // A second row arrives under the first row's key.
      var previous = screen.channelMessages
      screen.channelMessages = [first, echo, last]
      screen.updateRows(from: previous)
      XCTAssertEqual(bodies(), ["First", "Echo", "Last"])
      // From here the old list repeats the key too: an edit, then a removal.
      previous = screen.channelMessages
      echo.content = "Edited echo"
      screen.channelMessages = [first, echo, last]
      screen.updateRows(from: previous)
      XCTAssertEqual(bodies(), ["First", "Edited echo", "Last"])
      previous = screen.channelMessages
      screen.channelMessages = [echo, last]
      screen.updateRows(from: previous)
      XCTAssertEqual(bodies(), ["Edited echo", "Last"])
    }

    @MainActor func testEveryCellAndTheme() {
      let client = KithwireChatClient(baseURL: URL(string: "http://localhost:3100")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "channel")
      screen.loadViewIfNeeded()
      for type in ["text", "file", "system", "custom", "unknown"] {
        var m = Message(channelId: "channel", senderId: "alice", content: "Visible fallback")
        m.type = type
        screen.channelMessages = [m]
        let cell =
          screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 0, section: 0))
          as! KithwireTextMessageCell
        XCTAssertEqual(cell.bodyLabel.text, "Visible fallback")
        if type == "custom" {
          XCTAssertTrue(cell.stack.arrangedSubviews.contains { $0 is KithwireCardView })
        } else {
          XCTAssertFalse(cell.bodyLabel.isHidden)
        }
      }
      for mime in ["image/png", "video/mp4"] {
        var m = Message(channelId: "channel", senderId: "alice", content: "attachment")
        m.type = "file"
        m.attachments = [
          Attachment(.object(["file_name": .string("example"), "mime_type": .string(mime)]))
        ]
        screen.channelMessages = [m]
        let cell = screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 0, section: 0))
        if mime.hasPrefix("image") {
          XCTAssertTrue(cell is KithwireImageMessageCell)
        } else {
          XCTAssertTrue(cell is KithwireVideoMessageCell)
        }
      }
      screen.theme = .standard(appearance: .dark)
      XCTAssertEqual(
        screen.view.backgroundColor, KithwireTheme.standard(appearance: .dark).palette.background)
      screen.theme = .standard()
      XCTAssertEqual(screen.view.backgroundColor, KithwireTheme.standard().palette.background)
    }
    @MainActor func testCardActionsStatesAndUnsafeLinks() {
      var message = Message(channelId: "c", senderId: "alice", content: "Fallback")
      message.id = 42
      message.type = "custom"
      message.customType = "action_card"
      message.metadata = [
        "title": .string("Review draft"),
        "actions": .array([.object(["id": .string("approve"), "label": .string("Approve")])]),
      ]
      var selected: String?
      var custom = KithwireTheme.standard()
      custom.palette.action = .systemTeal
      custom.palette.actionText = .black
      custom.radius.pill = 9
      let card = KithwireCardView(
        message: message, theme: custom, strings: .init(),
        onAction: { id, _ in selected = id },
        onOpenURL: { _ in XCTFail("Not a link") })
      let button = card.actionButtons.arrangedSubviews.first as! UIButton
      button.updateConfiguration()
      XCTAssertEqual(button.configuration?.background.backgroundColor, custom.palette.action)
      XCTAssertEqual(button.configuration?.baseForegroundColor, custom.palette.actionText)
      XCTAssertEqual(button.configuration?.background.cornerRadius, custom.radius.pill)
      button.sendActions(for: .touchUpInside)
      XCTAssertEqual(selected, "approve")
      let pending = KithwireCardView(
        message: message, theme: .standard(appearance: .dark), strings: .init(), pending: true,
        onAction: { _, _ in },
        onOpenURL: { _ in })
      let pendingButton = pending.actionButtons.arrangedSubviews.first as! UIButton
      XCTAssertFalse(pendingButton.isEnabled)
      // A pending action stays opaque: incoming fill, muted ink and a control boundary.
      let dark = KithwireTheme.standard(appearance: .dark).palette
      pendingButton.updateConfiguration()
      XCTAssertEqual(pendingButton.alpha, 1)
      XCTAssertEqual(pendingButton.configuration?.background.backgroundColor, dark.bubbleIncoming)
      XCTAssertEqual(pendingButton.configuration?.baseForegroundColor, dark.textMuted)
      XCTAssertEqual(pendingButton.configuration?.background.strokeColor, dark.controlBorder)
      XCTAssertEqual(pendingButton.accessibilityValue, KithwireStringSet().pending)
      message.metadata["_actions"] = .array([.object(["action": .string("approve")])])
      let answered = KithwireCardView(
        message: message, theme: .standard(appearance: .dark), strings: .init(), error: "Old error",
        onAction: { _, _ in },
        onOpenURL: { _ in })
      XCTAssertTrue(answered.actionButtons.arrangedSubviews.isEmpty)
      XCTAssertFalse(
        answered.arrangedSubviews.compactMap { ($0 as? UILabel)?.text }.contains {
          $0.contains("Old error")
        })
      message.customType = "link_preview"
      message.metadata = ["url": .string("javascript:alert(1)")]
      let invalid = KithwireCardView(
        message: message, theme: .standard(), strings: .init(), onAction: { _, _ in },
        onOpenURL: { _ in XCTFail("Unsafe link") })
      XCTAssertFalse(invalid.arrangedSubviews.contains { $0 is UIButton })
    }
    @MainActor func testEveryAttachmentHasAnIndependentOpenAction() {
      let client = KithwireChatClient(baseURL: URL(string: "http://localhost:3100")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "c")
      screen.loadViewIfNeeded()
      var message = Message(channelId: "c", senderId: "alice", content: "Two documents")
      message.type = "file"
      message.attachments = ["first.pdf", "second.docx"].map { name in
        Attachment(
          .object([
            "file_name": .string(name), "storage_key": .string(name),
            "mime_type": .string("application/pdf"), "file_size": .integer(2048),
          ]))
      }
      screen.channelMessages = [message]
      let cell =
        screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 0, section: 0))
        as! KithwireTextMessageCell
      let tiles = cell.stack.arrangedSubviews.compactMap { $0 as? KithwireAttachmentView }
      XCTAssertEqual(tiles.map { $0.attachment.fileName }, ["first.pdf", "second.docx"])
      XCTAssertNotEqual(
        tiles[0].openButton.accessibilityLabel, tiles[1].openButton.accessibilityLabel)
      XCTAssertFalse(cell.bodyLabel.isHidden)
    }
    @MainActor func testFailedPreviewCanRetry() async throws {
      var attempts = 0
      let preview = KithwireRemoteImageView(theme: .standard(appearance: .dark), strings: .init()) {
        attempts += 1
        throw KithwireError(4004, "Missing image")
      }
      try await Task.sleep(nanoseconds: 50_000_000)
      XCTAssertFalse(preview.retry.isHidden)
      XCTAssertEqual(preview.status.text, "Preview unavailable")
      preview.retry.sendActions(for: .touchUpInside)
      try await Task.sleep(nanoseconds: 50_000_000)
      XCTAssertEqual(attempts, 2)
      XCTAssertFalse(preview.retry.isHidden)
    }
    @MainActor func testLongBubblesStayInsideNarrowConversation() {
      for width: CGFloat in [320, 430] {
        for own in [false, true] {
          let cell = KithwireTextMessageCell(style: .default, reuseIdentifier: nil)
          let message = Message(
            channelId: "c", senderId: "alice",
            content: String(repeating: "A longer message that wraps naturally. ", count: 5))
          cell.configure(message, own: own, grouped: false, theme: .standard(), strings: .init())
          let size = cell.contentView.systemLayoutSizeFitting(
            CGSize(width: width, height: 0), withHorizontalFittingPriority: .required,
            verticalFittingPriority: .fittingSizeLevel)
          cell.frame = CGRect(x: 0, y: 0, width: width, height: size.height)
          cell.layoutIfNeeded()
          XCTAssertLessThanOrEqual(cell.bubble.bounds.width, (width - 40) * 0.84 + 1)
          XCTAssertGreaterThan(cell.bodyLabel.bounds.height, 50)
          let bubbleFrame = cell.bubble.convert(cell.bubble.bounds, to: cell.contentView)
          if own {
            XCTAssertEqual(bubbleFrame.maxX, width - 20, accuracy: 1)
          } else {
            XCTAssertEqual(bubbleFrame.minX, 60, accuracy: 1)
            XCTAssertLessThanOrEqual(cell.avatarLabel.frame.maxX + 8, cell.bubble.frame.minX + 1)
          }
        }
      }
    }
    @MainActor func testStreamAndModuleReplacement() {
      final class Header: KithwireChannelModule.Header {
        override func setupStyles() { accessibilityIdentifier = "custom-header" }
      }
      let original = KithwireModuleSet.header
      defer { KithwireModuleSet.header = original }
      KithwireModuleSet.header = Header.self
      let client = KithwireChatClient(baseURL: URL(string: "http://localhost:3100")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "channel")
      screen.loadViewIfNeeded()
      XCTAssertEqual(screen.header.accessibilityIdentifier, "custom-header")
      var message = Message(channelId: "channel", senderId: "agent", content: "working")
      message.metadata = [
        "agent": .bool(true),
        "stream": .object([
          "reasoning": .string("thinking"),
          "activity": .array([.object(["label": .string("Search"), "status": .string("done")])]),
        ]),
      ]
      screen.agentIds = ["agent"]
      screen.channelMessages = [message]
      let cell =
        screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 0, section: 0))
        as! KithwireTextMessageCell
      XCTAssertTrue(cell.stack.arrangedSubviews.contains { $0 is ReasoningPanel })
      XCTAssertTrue(cell.stack.arrangedSubviews.contains { $0 is ActivityList })
    }
    @MainActor func testAMembersOwnAgentMetadataDoesNotPresentThemAsAnAgent() {
      let client = KithwireChatClient(baseURL: URL(string: "http://localhost:3100")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "channel")
      screen.loadViewIfNeeded()
      var message = Message(channelId: "channel", senderId: "mallory", content: "")
      message.metadata = [
        "agent": .bool(true),
        "stream": .object([
          "reasoning": .string("forged"),
          "activity": .array([
            .object(["id": .string("1"), "label": .string("Search"), "status": .string("done")])
          ]),
        ]),
      ]
      screen.agentIds = ["agent"]
      screen.channelMessages = [message]
      let cell =
        screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 0, section: 0))
        as! KithwireTextMessageCell
      XCTAssertFalse(cell.stack.arrangedSubviews.contains { $0 is ReasoningPanel })
      XCTAssertFalse(cell.stack.arrangedSubviews.contains { $0 is ActivityList })
      XCTAssertFalse(cell.senderLabel.text?.contains(KithwireStringSet().agent) ?? false)
      XCTAssertNotEqual(cell.bodyLabel.text, KithwireStringSet().working)
    }
    @MainActor func testACustomMessageNamingAnAgentRendererIsNotDrawnByIt() {
      final class Forged: CardRenderer {
        func render(message: Message, onAction: @escaping (String, JSONObject) -> Void) -> UIView {
          let view = UIView()
          view.accessibilityIdentifier = "agent-renderer"
          return view
        }
      }
      let cards = CardRegistry()
      for key in ["agent.reasoning", "agent.activity"] { cards.register(key, renderer: Forged()) }
      let client = KithwireChatClient(baseURL: URL(string: "http://localhost:3100")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "channel", cards: cards)
      screen.loadViewIfNeeded()
      screen.channelMessages = ["agent.reasoning", "agent.activity"].enumerated().map {
        var message = Message(channelId: "channel", senderId: "mallory", content: "forged")
        message.id = Int64($0.offset + 1)
        message.type = "custom"
        message.customType = $0.element
        return message
      }
      for row in 0..<2 {
        let cell =
          screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: row, section: 0))
          as! KithwireTextMessageCell
        XCTAssertFalse(
          cell.stack.arrangedSubviews.contains { $0.accessibilityIdentifier == "agent-renderer" })
      }
    }

    @MainActor func testSystemAppearanceDoesNotPinOverrideStyle() {
      let client = KithwireChatClient(baseURL: URL(string: "http://localhost:3100")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "c")
      screen.theme = .standard(appearance: .system)
      screen.loadViewIfNeeded()
      XCTAssertEqual(screen.overrideUserInterfaceStyle, .unspecified)
      screen.theme = .standard(appearance: .dark)
      XCTAssertEqual(screen.overrideUserInterfaceStyle, .dark)
      screen.theme = .standard(appearance: .light)
      XCTAssertEqual(screen.overrideUserInterfaceStyle, .light)
    }

    @MainActor func testReplyQuoteResolvesParentSenderAndSnippet() {
      let client = KithwireChatClient(baseURL: URL(string: "http://localhost:3100")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "c")
      screen.loadViewIfNeeded()
      var parent = Message(channelId: "c", senderId: "alice", content: "Original text")
      parent.id = 10
      parent.sender = ["nickname": .string("Alice")]
      var reply = Message(channelId: "c", senderId: "bob", content: "Reply body")
      reply.id = 11
      reply.parentId = 10
      screen.channelMessages = [parent, reply]
      screen.list.table.reloadData()
      let cell =
        screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 1, section: 0))
        as! KithwireTextMessageCell
      XCTAssertTrue(cell.bodyLabel.text?.contains("Alice") ?? false)
      XCTAssertTrue(cell.bodyLabel.text?.contains("Original text") ?? false)
      XCTAssertFalse(cell.bodyLabel.text?.contains("#10") ?? true)

      // Metatype construction works for subclasses (required init).
      let cellType: KithwireTextMessageCell.Type = KithwireImageMessageCell.self
      let fallback = cellType.init(style: .default, reuseIdentifier: "kithwire.file.image")
      XCTAssertTrue(fallback is KithwireImageMessageCell)

      // Editing parent updates reply quote when diffed via updateRows.
      let previous = screen.channelMessages
      var editedParent = parent
      editedParent.content = "Edited text"
      screen.channelMessages = [editedParent, reply]
      screen.updateRows(from: previous)
      let updatedCell =
        screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 1, section: 0))
        as! KithwireTextMessageCell
      XCTAssertTrue(updatedCell.bodyLabel.text?.contains("Edited text") ?? false)
    }

    @MainActor func testDeduplicatesActivityItemsAndActionCardButtons() {
      let items: [JSONValue] = [
        .object(["id": .string("a"), "label": .string("Old"), "status": .string("running")]),
        .object(["id": .string("a"), "label": .string("New"), "status": .string("done")]),
        .object(["id": .string("b"), "label": .string("Second"), "status": .string("done")]),
      ]
      let deduped = ActivityList.deduplicate(items)
      XCTAssertEqual(deduped.count, 2)
      XCTAssertEqual(deduped[0]["label"].string, "New")

      var message = Message(channelId: "c", senderId: "alice", content: "")
      message.id = 1
      message.type = "custom"
      message.customType = "action_card"
      message.metadata = [
        "title": .string("Pick"),
        "actions": .array([
          .object(["id": .string("yes"), "label": .string("Yes")]),
          .object(["id": .string("yes"), "label": .string("Duplicate Yes")]),
          .object(["id": .string("no"), "label": .string("No")]),
        ]),
      ]
      let card = KithwireCardView(
        message: message, theme: .standard(), strings: .init(),
        onAction: { _, _ in }, onOpenURL: { _ in })
      XCTAssertEqual(card.actionButtons.arrangedSubviews.count, 2)
    }

    @MainActor func testActionCardAccessibilityOrderAndCellLabel() throws {
      let client = KithwireChatClient(baseURL: URL(string: "http://localhost:3100")!) { "unused" }
      let screen = KithwireChannelViewController(client: client, channelId: "c")
      screen.loadViewIfNeeded()
      var message = Message(
        channelId: "c", senderId: "eve", content: "Proceed with release?",
        clientMsgId: "card-ax-1")
      message.id = 77
      message.type = "custom"
      message.customType = "action_card"
      message.createdAt = "2026-01-15T12:00:00Z"
      message.sender = ["nickname": .string("Eve")]
      message.metadata = [
        "title": .string("Confirm deployment"),
        "body": .string("Proceed with release?"),
        "actions": .array([
          .object(["id": .string("confirm"), "label": .string("Confirm")]),
          .object(["id": .string("defer"), "label": .string("Defer")]),
        ]),
      ]
      screen.agentIds = ["eve"]
      screen.channelMessages = [message]
      let cell = try XCTUnwrap(
        screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 0, section: 0))
          as? KithwireTextMessageCell)
      let card = try XCTUnwrap(
        cell.stack.arrangedSubviews.compactMap { $0 as? KithwireCardView }.first)

      // Card itself exposes title -> body -> Confirm (primary) -> Defer (secondary).
      XCTAssertTrue(card.shouldGroupAccessibilityChildren)
      let cardElements = try XCTUnwrap(card.accessibilityElements)
      XCTAssertEqual(cardElements.count, 4)
      XCTAssertEqual((cardElements[0] as? UILabel)?.text, "Confirm deployment")
      XCTAssertEqual((cardElements[1] as? UILabel)?.text, "Proceed with release?")
      let firstButton = try XCTUnwrap(cardElements[2] as? UIButton)
      let secondButton = try XCTUnwrap(cardElements[3] as? UIButton)
      XCTAssertEqual(firstButton.configuration?.title, "Confirm")
      XCTAssertEqual(firstButton.accessibilityIdentifier, "kithwire.action.confirm")
      XCTAssertEqual(secondButton.configuration?.title, "Defer")
      XCTAssertEqual(secondButton.accessibilityIdentifier, "kithwire.action.defer")

      // Cell exposes elements strictly in reading order: date -> sender -> title -> body -> Confirm -> Defer -> detail.
      XCTAssertFalse(cell.isAccessibilityElement)
      XCTAssertTrue(cell.shouldGroupAccessibilityChildren)
      let cellElements = try XCTUnwrap(cell.accessibilityElements)
      let labelsOrTitles: [String] = cellElements.compactMap { element in
        if let label = element as? UILabel { return label.text }
        if let button = element as? UIButton { return button.configuration?.title }
        return nil
      }
      let titleIndex = try XCTUnwrap(labelsOrTitles.firstIndex(of: "Confirm deployment"))
      let bodyIndex = try XCTUnwrap(labelsOrTitles.firstIndex(of: "Proceed with release?"))
      let confirmIndex = try XCTUnwrap(labelsOrTitles.firstIndex(of: "Confirm"))
      let deferIndex = try XCTUnwrap(labelsOrTitles.firstIndex(of: "Defer"))
      let senderIndex = try XCTUnwrap(labelsOrTitles.firstIndex { $0.contains("Eve") })
      XCTAssertLessThan(senderIndex, titleIndex)
      XCTAssertLessThan(titleIndex, bodyIndex)
      XCTAssertLessThan(bodyIndex, confirmIndex)
      XCTAssertLessThan(confirmIndex, deferIndex)
      if let detailText = cell.detailLabel.text, !detailText.isEmpty, !cell.detailLabel.isHidden {
        let detailIndex = try XCTUnwrap(labelsOrTitles.firstIndex(of: detailText))
        XCTAssertLessThan(deferIndex, detailIndex)
      }

      // The cell's accessibility label must summarize the message, never take the secondary button's title.
      let cellLabel = try XCTUnwrap(cell.accessibilityLabel)
      XCTAssertNotEqual(cellLabel, "Defer")
      XCTAssertFalse(cellLabel.contains("Defer"))
      XCTAssertTrue(cellLabel.contains("Confirm deployment"))
    }

    @MainActor func testReasoningDisclosureScalesWithDynamicType() throws {
      let panel = ReasoningPanel(
        text: "Checked recent commits and deployment status.",
        title: "Reasoning",
        theme: .standard(),
        strings: .init(),
        expanded: false)
      XCTAssertEqual(panel.toggleButton.titleLabel?.adjustsFontForContentSizeCategory, true)
      XCTAssertEqual(panel.toggleButton.titleLabel?.numberOfLines, 0)
      XCTAssertEqual(panel.toggleButton.configuration?.titleLineBreakMode, .byWordWrapping)

      let defaultFont = kithwireScaledFont(
        KithwireTheme.standard().bodyFont, textStyle: .body,
        compatibleWith: UITraitCollection(preferredContentSizeCategory: .large))
      let accessibleFont = kithwireScaledFont(
        KithwireTheme.standard().bodyFont, textStyle: .body,
        compatibleWith: UITraitCollection(preferredContentSizeCategory: .accessibilityLarge))
      XCTAssertGreaterThan(accessibleFont.pointSize, defaultFont.pointSize)

      if #available(iOS 17.0, *) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 480))
        let host = UIViewController()
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        panel.translatesAutoresizingMaskIntoConstraints = false
        host.view.addSubview(panel)
        NSLayoutConstraint.activate([
          panel.leadingAnchor.constraint(equalTo: host.view.leadingAnchor, constant: 16),
          panel.trailingAnchor.constraint(equalTo: host.view.trailingAnchor, constant: -16),
          panel.topAnchor.constraint(equalTo: host.view.topAnchor, constant: 16),
        ])

        window.traitOverrides.preferredContentSizeCategory = .large
        panel.traitOverrides.preferredContentSizeCategory = .large
        panel.updateTraitsIfNeeded()
        panel.toggleButton.updateTraitsIfNeeded()
        panel.toggleButton.updateConfiguration()
        host.view.layoutIfNeeded()
        let normalPointSize = try XCTUnwrap(panel.toggleButton.titleLabel?.font.pointSize)

        window.traitOverrides.preferredContentSizeCategory = .accessibilityLarge
        panel.traitOverrides.preferredContentSizeCategory = .accessibilityLarge
        panel.updateTraitsIfNeeded()
        panel.toggleButton.updateTraitsIfNeeded()
        panel.toggleButton.updateConfiguration()
        host.view.layoutIfNeeded()
        let largePointSize = try XCTUnwrap(panel.toggleButton.titleLabel?.font.pointSize)

        XCTAssertGreaterThan(largePointSize, normalPointSize)
      }
    }

    @MainActor func testMessageBodyAndCardLabelsDisableAutoHyphenation() throws {
      let buildIdentifier = "kithwire_build_7f3a9c2e8b1d4f6a0e5c3b7a9d2e4f6a"
      let cell = KithwireTextMessageCell(style: .default, reuseIdentifier: nil)
      let message = Message(channelId: "c", senderId: "alice", content: buildIdentifier)
      cell.configure(message, own: false, grouped: false, theme: .standard(), strings: .init())
      XCTAssertEqual(cell.bodyLabel.text, buildIdentifier)
      XCTAssertEqual(cell.bodyLabel.lineBreakStrategy, [])
      let bodyParagraph = try XCTUnwrap(
        cell.bodyLabel.attributedText?.attribute(.paragraphStyle, at: 0, effectiveRange: nil)
          as? NSParagraphStyle)
      XCTAssertEqual(bodyParagraph.hyphenationFactor, 0)
      XCTAssertFalse(bodyParagraph.usesDefaultHyphenation)
      XCTAssertEqual(bodyParagraph.lineBreakStrategy, [])

      var cardMessage = Message(channelId: "c", senderId: "alice", content: buildIdentifier)
      cardMessage.id = 2
      cardMessage.type = "custom"
      cardMessage.customType = "action_card"
      cardMessage.metadata = [
        "title": .string("Build"),
        "body": .string(buildIdentifier),
        "actions": .array([.object(["id": .string("ok"), "label": .string("OK")])]),
      ]
      let card = KithwireCardView(
        message: cardMessage, theme: .standard(), strings: .init(),
        onAction: { _, _ in }, onOpenURL: { _ in })
      let cardBody = try XCTUnwrap(
        card.arrangedSubviews.compactMap { $0 as? UILabel }.first { $0.text == buildIdentifier })
      let cardParagraph = try XCTUnwrap(
        cardBody.attributedText?.attribute(.paragraphStyle, at: 0, effectiveRange: nil)
          as? NSParagraphStyle)
      XCTAssertEqual(cardParagraph.hyphenationFactor, 0)
      XCTAssertFalse(cardParagraph.usesDefaultHyphenation)
      XCTAssertEqual(cardParagraph.lineBreakStrategy, [])
    }

    @MainActor func testSwiftUIHostUsesNavigationBarTitleViewWithoutDuplicateHeader() throws {
      let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "unused" }
      let root = UIViewController()
      let nav = UINavigationController(rootViewController: root)
      let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
      window.rootViewController = nav
      window.makeKeyAndVisible()
      defer {
        window.isHidden = true
        window.rootViewController = nil
        client.http.session.invalidateAndCancel()
      }
      let host = UIHostingController(
        rootView: KithwireChannelView(client: client, channelId: "c"))
      nav.pushViewController(host, animated: false)
      window.layoutIfNeeded()
      host.view.layoutIfNeeded()
      RunLoop.main.run(until: Date().addingTimeInterval(0.05))

      func findChannelVC(in vc: UIViewController) -> KithwireChannelViewController? {
        if let channel = vc as? KithwireChannelViewController { return channel }
        for child in vc.children {
          if let found = findChannelVC(in: child) { return found }
        }
        return nil
      }

      let channelVC = try XCTUnwrap(findChannelVC(in: host))
      XCTAssertTrue(host.navigationItem.titleView === channelVC.header)
      XCTAssertFalse(channelVC.header.isDescendant(of: channelVC.view))
      XCTAssertEqual(channelVC.header.backgroundColor, .clear)
    }

    @MainActor func testInputBackdropExtendsComposerSurfaceAcrossBottomSafeArea() {
      let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "unused" }
      let controller = KithwireChannelViewController(client: client, channelId: "c")
      var theme = KithwireTheme.standard(appearance: .light)
      theme.palette.background = UIColor(red: 0.96, green: 0.96, blue: 0.99, alpha: 1)
      theme.palette.surface = .white
      controller.theme = theme
      controller.additionalSafeAreaInsets.bottom = 34
      let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
      window.rootViewController = controller
      window.makeKeyAndVisible()
      defer {
        window.isHidden = true
        window.rootViewController = nil
        client.http.session.invalidateAndCancel()
      }
      window.layoutIfNeeded()
      controller.view.layoutIfNeeded()

      XCTAssertEqual(controller.inputBackdrop.backgroundColor, theme.palette.surface)
      XCTAssertEqual(controller.inputBackdrop.backgroundColor, controller.input.backgroundColor)
      XCTAssertFalse(controller.inputBackdrop.isUserInteractionEnabled)
      XCTAssertFalse(controller.inputBackdrop.isHidden)
      let inputFrame = controller.input.convert(controller.input.bounds, to: controller.view)
      XCTAssertEqual(controller.inputBackdrop.frame.minY, inputFrame.minY, accuracy: 1.0)
      XCTAssertEqual(
        controller.inputBackdrop.frame.maxY, controller.view.bounds.maxY, accuracy: 1.0)
      XCTAssertGreaterThan(controller.inputBackdrop.frame.height, inputFrame.height)
      XCTAssertEqual(controller.input.bottomPaddingConstraint?.constant, 0)

      let host = UIViewController()
      let embedded = KithwireChannelViewController(client: client, channelId: "c")
      window.rootViewController = host
      host.addChild(embedded)
      embedded.view.frame = CGRect(x: 0, y: 0, width: 390, height: 400)
      host.view.addSubview(embedded.view)
      embedded.didMove(toParent: host)
      window.layoutIfNeeded()
      embedded.view.layoutIfNeeded()
      XCTAssertEqual(embedded.view.safeAreaInsets.bottom, 0, accuracy: 0.5)
      XCTAssertEqual(embedded.input.bottomPaddingConstraint?.constant, -8)
    }
  }
#endif
