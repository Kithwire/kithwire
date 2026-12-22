#if canImport(UIKit)
  import UIKit
  import XCTest
  import KithwireChat
  @testable import KithwireChatUI

  /// Answers the channel screen's first reads: the channel, no read receipts and `history`.
  private final class ConversationHTTP: URLProtocol {
    static var history = Data()
    static var channel = Data()
    static var historyReloaded: XCTestExpectation?

    static func setMembers(_ members: [[String: String]]) throws {
      channel = try JSONSerialization.data(
        withJSONObject: [
          "id": "c", "type": "group", "status": "active", "metadata": ["name": "Room"],
          "participants": members,
        ] as [String: Any])
    }

    static func session(history: [Message], members: [[String: String]] = []) throws -> URLSession {
      try setMembers(members)
      let page: [String: Any] = [
        "messages": history.map { message in
          [
            "id": message.id, "channel_id": message.channelId, "sender_id": message.senderId,
            "type": message.type, "content": message.content,
            "client_msg_id": message.clientMsgId, "created_at": message.createdAt,
            "metadata": [String: Any](),
          ] as [String: Any]
        },
        "has_more": false,
      ]
      self.history = try JSONSerialization.data(withJSONObject: page)
      let config = URLSessionConfiguration.ephemeral
      config.protocolClasses = [ConversationHTTP.self]
      return URLSession(configuration: config)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
      let path = request.url?.path ?? ""
      var body = Self.channel
      if path.hasSuffix("/messages") { body = Self.history }
      if path.hasSuffix("/read") { body = Data(#"{"receipts":[]}"#.utf8) }
      let response = HTTPURLResponse(
        url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
      client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
      client?.urlProtocol(self, didLoad: body)
      client?.urlProtocolDidFinishLoading(self)
      if path.hasSuffix("/messages") { Self.historyReloaded?.fulfill() }
    }
    override func stopLoading() {}
  }

  private actor InterruptedToken {
    private var failures: [Error]
    init(_ failures: [Error]) { self.failures = failures }
    func next() throws -> String {
      if !failures.isEmpty { throw failures.removeFirst() }
      return "token"
    }
  }

  /// The channel screen as a window's root, recording whether UIKit has shown it.
  private final class HostedChannel: KithwireChannelViewController {
    private(set) var isShown = false
    override func viewWillAppear(_ animated: Bool) {
      isShown = true
      super.viewWillAppear(animated)
    }
    override func viewDidDisappear(_ animated: Bool) {
      isShown = false
      super.viewDidDisappear(animated)
    }
  }

  /// Where the list rests as messages arrive and its height changes.
  final class ChannelScrollTests: XCTestCase {
    private let channel = "c"
    private let keyboardHeight: CGFloat = 336

    @MainActor private func history(_ count: Int, content: (Int) -> String) -> [Message] {
      (1...count).map { index in
        var message = Message(
          channelId: channel, senderId: index.isMultiple(of: 2) ? "alice" : "bob",
          content: content(index))
        message.id = Int64(index)
        return message
      }
    }

    /// Shows the screen in a window and waits until `history` has loaded over REST. The screen's
    /// first load has finished by then, so later updates follow the rules of an open conversation.
    @MainActor private func open(
      _ history: [Message], members: [[String: String]] = []
    ) async throws -> (HostedChannel, UIWindow) {
      let client = KithwireChatClient(
        baseURL: URL(string: "https://example.invalid")!,
        session: try ConversationHTTP.session(history: history, members: members)
      ) { "token" }
      let screen = HostedChannel(client: client, channelId: channel)
      let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
      window.rootViewController = screen
      window.makeKeyAndVisible()
      window.layoutIfNeeded()
      if !screen.isShown {
        screen.beginAppearanceTransition(true, animated: false)
        screen.endAppearanceTransition()
      }
      await eventually("the history loads") { screen.channelMessages.count == history.count }
      return (screen, window)
    }

    @MainActor private func close(_ screen: HostedChannel, _ window: UIWindow) {
      window.isHidden = true
      window.rootViewController = nil
      if screen.isShown {
        screen.beginAppearanceTransition(false, animated: false)
        screen.endAppearanceTransition()
      }
      screen.client.http.session.invalidateAndCancel()
    }

    @MainActor private func eventually(
      _ what: String, file: StaticString = #filePath, line: UInt = #line,
      _ condition: @MainActor () -> Bool
    ) async {
      let deadline = Date().addingTimeInterval(10)
      while !condition(), Date() < deadline { try? await Task.sleep(nanoseconds: 5_000_000) }
      XCTAssertTrue(condition(), what, file: file, line: line)
    }

    @MainActor private func interruptedScreen(_ failures: [Error]) async throws -> HostedChannel {
      let tokens = InterruptedToken(failures)
      let client = KithwireChatClient(
        baseURL: URL(string: "https://example.invalid")!,
        session: try ConversationHTTP.session(history: history(1) { _ in "Recovered" })
      ) { try await tokens.next() }
      let screen = HostedChannel(client: client, channelId: channel)
      screen.loadViewIfNeeded()
      screen.beginAppearanceTransition(true, animated: false)
      screen.endAppearanceTransition()
      await eventually("interruption offers Retry") { self.retryButton(screen) != nil }
      return screen
    }

    @MainActor private func retryButton(_ screen: HostedChannel) -> UIButton? {
      func buttons(_ view: UIView) -> [UIButton] {
        view.subviews.flatMap { ($0 as? UIButton).map { [$0] } ?? buttons($0) }
      }
      return buttons(screen.view).first { $0.configuration?.title == screen.strings.retry }
    }

    @MainActor func testHistoryNamesSurviveReturningToTheChannel() async throws {
      let messages = history(2) { _ in "Friday plans" }
      let (screen, window) = try await open(
        messages,
        members: [
          ["user_id": "agent-eve", "nickname": "Eve"],
          ["user_id": "bob", "nickname": " Bob "],
        ])
      defer { close(screen, window) }
      @MainActor func checkNames(_ name: String) {
        XCTAssertEqual(screen.header.statusLabel.text, "Eve, " + name)
        let first =
          screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 0, section: 0))
          as! KithwireTextMessageCell
        XCTAssertEqual(first.senderLabel.text, name)
        XCTAssertTrue(screen.channelMessages[0].sender.isEmpty)
      }
      checkNames("Bob")

      // A full-screen document preview hides the controller and causes a fresh channel load.
      screen.beginAppearanceTransition(false, animated: false)
      screen.endAppearanceTransition()
      try ConversationHTTP.setMembers([
        ["user_id": "agent-eve", "nickname": "Eve"],
        ["user_id": "bob", "nickname": "Robert"],
      ])
      // The header updates before the receipts and history reads. Keep the session valid
      // until the last request has run, even when the cached rows already match.
      let reloaded = expectation(description: "history reloaded after returning")
      ConversationHTTP.historyReloaded = reloaded
      defer { ConversationHTTP.historyReloaded = nil }
      screen.beginAppearanceTransition(true, animated: false)
      screen.endAppearanceTransition()
      await eventually("the new snapshot reaches the header") {
        screen.header.statusLabel.text == "Eve, Robert" && screen.channelMessages.count == 2
      }
      checkNames("Robert")

      screen.channelMessages[1].parentId = 1
      let reply =
        screen.tableView(screen.list.table, cellForRowAt: IndexPath(row: 1, section: 0))
        as! KithwireTextMessageCell
      XCTAssertTrue(reply.bodyLabel.text?.contains("Robert") == true)
      await fulfillment(of: [reloaded], timeout: 10)
    }

    @MainActor func testDeniedHistoryDoesNotClaimTheConversationIsEmpty() async throws {
      let screen = try await interruptedScreen([KithwireError(403, "Not a participant")])
      defer { screen.client.http.session.invalidateAndCancel() }
      XCTAssertNil(screen.list.table.backgroundView)
      XCTAssertTrue(screen.list.table.accessibilityElementsHidden)
      XCTAssertTrue(screen.empty.isHidden)
      screen.input.textField.text = "Keep this draft"
      let retry = try XCTUnwrap(retryButton(screen))
      retry.sendActions(for: .touchUpInside)
      await eventually("retry loads the conversation") { screen.channelMessages.count == 1 }
      XCTAssertNil(screen.list.table.backgroundView)
      XCTAssertFalse(screen.list.table.isHidden)
      XCTAssertFalse(screen.list.table.accessibilityElementsHidden)
      XCTAssertEqual(screen.input.textField.text, "Keep this draft")
    }

    @MainActor func testSessionExpiryReplacesReconnectingAndStopsOfferingRetry() async throws {
      let (screen, window) = try await open(history(1) { _ in "Previous history" })
      defer { close(screen, window) }
      screen.input.textField.text = "Previous draft"
      screen.client.transport.onState?(.reconnecting)
      screen.client.transport.onState?(.unauthorized)
      await eventually("session ends") {
        screen.input.isHidden && !screen.empty.isHidden
      }
      XCTAssertTrue(screen.list.table.isHidden)
      XCTAssertTrue(screen.inputBackdrop.isHidden)
      XCTAssertTrue(screen.inputDivider.isHidden)
      XCTAssertTrue(screen.list.table.accessibilityElementsHidden)
      XCTAssertFalse(screen.empty.isDescendant(of: screen.list.table))
      XCTAssertTrue(screen.empty.isDescendant(of: screen.view))
      XCTAssertEqual(screen.empty.label.text, screen.strings.sessionEnded)
      XCTAssertNotEqual(screen.header.statusLabel.text, screen.strings.reconnecting)
      XCTAssertTrue(screen.channelMessages.isEmpty)
      XCTAssertEqual(screen.input.textField.text, "")
      XCTAssertNil(retryButton(screen))
    }

    @MainActor func testReconnectRestoresInterruptedChannelAndRemovesRetry() async throws {
      let screen = try await interruptedScreen([URLError(.networkConnectionLost)])
      defer { screen.client.http.session.invalidateAndCancel() }
      XCTAssertEqual(screen.header.titleLabel.text, "Channel")
      screen.client.transport.onState?(.reconnecting)
      screen.client.transport.onState?(.connected)
      await eventually("the interrupted read finishes") { screen.channelMessages.count == 1 }
      XCTAssertEqual(screen.header.titleLabel.text, "Room")
      XCTAssertNil(retryButton(screen))
    }

    @MainActor func testAnotherInterruptionKeepsManualRetry() async throws {
      let screen = try await interruptedScreen([
        URLError(.networkConnectionLost), URLError(.timedOut),
      ])
      defer { screen.client.http.session.invalidateAndCancel() }
      let first = try XCTUnwrap(retryButton(screen))
      screen.client.transport.onState?(.connected)
      await eventually("second interruption offers a fresh retry") {
        self.retryButton(screen) != nil && self.retryButton(screen) !== first
      }
      retryButton(screen)?.sendActions(for: .touchUpInside)
      await eventually("manual retry loads the conversation") { screen.channelMessages.count == 1 }
      XCTAssertNil(retryButton(screen))
    }

    @MainActor func testReconnectLeavesAnUploadRetryAlone() async throws {
      let screen = try await interruptedScreen([URLError(.networkConnectionLost)])
      defer { screen.client.http.session.invalidateAndCancel() }
      var retries = 0
      screen.showNotice("Upload failed", retry: { retries += 1 }, error: true)
      let upload = try XCTUnwrap(retryButton(screen))
      screen.client.transport.onState?(.connected)
      XCTAssertTrue(retryButton(screen) === upload)
      XCTAssertEqual(retries, 0)
    }

    /// Takes the keyboard's height off the bottom of the screen, which shortens the list as the
    /// keyboard layout guide does; a negative height gives it back.
    @MainActor private func moveKeyboard(
      _ window: UIWindow, _ screen: HostedChannel, by height: CGFloat
    ) {
      let before = screen.list.table.bounds.height
      window.frame.size.height -= height
      window.layoutIfNeeded()
      XCTAssertEqual(screen.list.table.bounds.height, before - height, accuracy: 1)
    }

    /// The reader drags to the start of the conversation.
    @MainActor private func readEarlierMessages(_ screen: HostedChannel) {
      let table = screen.list.table
      table.setContentOffset(CGPoint(x: 0, y: -table.adjustedContentInset.top), animated: false)
      table.delegate?.scrollViewDidEndDragging?(table, willDecelerate: false)
      screen.view.window?.layoutIfNeeded()
    }

    /// Types `text` into the composer and taps Send; returns once the pending message is listed.
    @MainActor private func send(_ text: String, from screen: HostedChannel) async {
      let count = screen.channelMessages.count
      screen.input.textField.text = text
      screen.input.sendButton.sendActions(for: .touchUpInside)
      await eventually("the pending message is listed") {
        screen.channelMessages.count == count + 1
      }
    }

    @MainActor private func receive(
      _ text: String, in screen: HostedChannel, clientMsgId: String = UUID().uuidString.lowercased()
    ) async {
      let count = screen.channelMessages.count
      var message = Message(
        channelId: channel, senderId: "alice", content: text, clientMsgId: clientMsgId)
      message.id = Int64(count + 1)
      screen.client.messages(channelId: channel).upsert(message)
      await eventually("the incoming message is listed") {
        screen.channelMessages.count == count + 1
      }
    }

    @MainActor private func newestText(_ screen: HostedChannel) -> String? {
      screen.view.window?.layoutIfNeeded()
      let table = screen.list.table
      let newest = IndexPath(row: table.numberOfRows(inSection: 0) - 1, section: 0)
      return (table.cellForRow(at: newest) as? KithwireTextMessageCell)?.bodyLabel.text
    }

    @MainActor private func assertNewestMessageIsInView(
      _ screen: HostedChannel, file: StaticString = #filePath, line: UInt = #line
    ) {
      screen.view.window?.layoutIfNeeded()
      let table = screen.list.table
      let rows = table.numberOfRows(inSection: 0)
      guard rows > 0, rows == screen.channelMessages.count else {
        return XCTFail("The list shows \(rows) rows", file: file, line: line)
      }
      let newest = IndexPath(row: rows - 1, section: 0)
      let row = table.rectForRow(at: newest)
      XCTAssertNotNil(
        table.cellForRow(at: newest), "The newest row is not on screen", file: file, line: line)
      XCTAssertGreaterThanOrEqual(row.minY, table.bounds.minY - 1, file: file, line: line)
      XCTAssertLessThanOrEqual(row.maxY, table.bounds.maxY + 1, file: file, line: line)
    }

    @MainActor func testHoldingComposerButtonsScalesTheSymbolWithoutFading() async throws {
      let (screen, window) = try await open(history(1) { _ in "Latest" })
      defer { close(screen, window) }
      for button in [screen.input.attachButton, screen.input.sendButton] {
        button.isEnabled = true
        let icon = try XCTUnwrap(button.currentImage)
        let frame = button.frame
        button.isHighlighted = true
        window.layoutIfNeeded()
        XCTAssertEqual(button.buttonType, .custom)
        XCTAssertLessThan(try XCTUnwrap(button.currentImage).size.width, icon.size.width)
        XCTAssertEqual(button.frame, frame)
        XCTAssertEqual(button.alpha, 1)
        button.isHighlighted = false
        XCTAssertEqual(button.currentImage?.size, icon.size)
      }
    }

    @MainActor func testLandscapeComposerRespectsBothHorizontalSafeInsets() async throws {
      let (screen, window) = try await open(history(1) { _ in "Latest" })
      defer { close(screen, window) }
      screen.additionalSafeAreaInsets = UIEdgeInsets(top: 0, left: 47, bottom: 0, right: 47)
      screen.view.setNeedsLayout()
      screen.view.layoutIfNeeded()
      let safe = screen.view.safeAreaLayoutGuide.layoutFrame
      XCTAssertGreaterThanOrEqual(safe.minX, 47)
      for button in [screen.input.attachButton, screen.input.sendButton] {
        let rect = button.convert(button.bounds, to: screen.view)
        XCTAssertGreaterThanOrEqual(rect.minX, safe.minX)
        XCTAssertLessThanOrEqual(rect.maxX, safe.maxX)
      }
    }

    @MainActor func testOpeningAConversationOfTallMessagesShowsTheNewest() async throws {
      // Every earlier row is several times the table's 80-point estimate.
      let (screen, window) = try await open(
        history(30) {
          $0 == 30 ? "Newest" : String(repeating: "A longer message that wraps. ", count: 25)
        })
      defer { close(screen, window) }
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(newestText(screen), "Newest")
    }

    @MainActor func testPresentationAnimationCannotLeaveTheReaderInHistory() async throws {
      let (screen, window) = try await open(
        history(37) { String(repeating: "Mixed row ", count: 1 + $0 % 12) })
      defer { close(screen, window) }
      let table = screen.list.table
      assertNewestMessageIsInView(screen)
      table.contentOffset.y -= 230
      table.delegate?.scrollViewDidEndScrollingAnimation?(table)
      assertNewestMessageIsInView(screen)
      await receive("See you at the lake", in: screen)
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(newMessagesButton(screen)?.isHidden, true)
    }

    @MainActor func testLateOffsetCorrectionFollowsOnlyUntilTheReaderScrollsAway() async throws {
      let (screen, window) = try await open(history(37) { "Mixed row \($0)" })
      defer { close(screen, window) }
      let table = screen.list.table
      assertNewestMessageIsInView(screen)
      table.contentOffset.y -= 64
      table.setNeedsLayout()
      table.layoutIfNeeded()
      assertNewestMessageIsInView(screen)
      readEarlierMessages(screen)
      let settled = table.contentOffset.y
      table.delegate?.scrollViewDidEndScrollingAnimation?(table)
      await receive("Later arrival", in: screen)
      XCTAssertEqual(table.contentOffset.y, settled, accuracy: 1)
      XCTAssertEqual(newMessagesButton(screen)?.isHidden, false)
    }

    @MainActor func testTheNewestMessageStaysInViewAsTheKeyboardOpensAndCloses() async throws {
      let (screen, window) = try await open(history(40) { "Message \($0)" })
      defer { close(screen, window) }
      assertNewestMessageIsInView(screen)
      moveKeyboard(window, screen, by: keyboardHeight)
      assertNewestMessageIsInView(screen)
      moveKeyboard(window, screen, by: -keyboardHeight)
      assertNewestMessageIsInView(screen)
    }

    @MainActor func testLateCardLayoutKeepsItsActionVisibleAndHittable() async throws {
      let (screen, window) = try await open(history(30) { "Message \($0)" })
      defer { close(screen, window) }
      moveKeyboard(window, screen, by: keyboardHeight)
      var action = Message(channelId: channel, senderId: "eve", content: "Join us at the park?")
      action.id = 31
      action.type = "custom"
      action.customType = "action_card"
      action.metadata = [
        "title": .string("Friday plans"),
        "actions": .array([.object(["id": .string("accept"), "label": .string("Accept")])]),
      ]
      screen.client.messages(channelId: channel).upsert(action)
      await eventually("the card arrives") { screen.channelMessages.last?.id == 31 }
      window.layoutIfNeeded()
      let table = screen.list.table
      let path = IndexPath(row: 30, section: 0)
      let cell = try XCTUnwrap(table.cellForRow(at: path) as? KithwireTextMessageCell)
      let card = try XCTUnwrap(
        cell.stack.arrangedSubviews.compactMap { $0 as? KithwireCardView }.first)
      let button = try XCTUnwrap(card.actionButtons.arrangedSubviews.first as? UIButton)
      let initial = table.rectForRow(at: path).height
      // A self-sizing card finishes measuring after the message was already displayed.
      let preview = UIView()
      preview.heightAnchor.constraint(equalToConstant: 80).isActive = true
      card.insertArrangedSubview(preview, at: 1)
      UIView.performWithoutAnimation {
        table.beginUpdates()
        table.endUpdates()
      }
      window.layoutIfNeeded()
      XCTAssertGreaterThan(table.rectForRow(at: path).height, initial + 70)
      assertNewestMessageIsInView(screen)
      let center = button.convert(
        CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: window)
      let hit = window.hitTest(center, with: nil)
      XCTAssertTrue(hit === button || hit?.isDescendant(of: button) == true)
    }

    @MainActor func testIncomingFileFollowsKeyboardAndLateInsetChanges() async throws {
      let (screen, window) = try await open(history(25) { "Message \($0)" })
      defer { close(screen, window) }
      moveKeyboard(window, screen, by: keyboardHeight)
      var file = Message(channelId: channel, senderId: "bob", content: "Agenda.pdf")
      file.id = 26
      file.type = "file"
      file.attachments = [
        Attachment(
          .object([
            "file_name": .string("Agenda.pdf"), "storage_key": .string("agenda"),
            "mime_type": .string("application/pdf"), "file_size": .integer(647),
          ]))
      ]
      screen.client.messages(channelId: channel).upsert(file)
      await eventually("the PDF arrives") { screen.channelMessages.last?.id == 26 }
      assertNewestMessageIsInView(screen)
      moveKeyboard(window, screen, by: -keyboardHeight)
      let table = screen.list.table
      table.contentInset.bottom += 48
      table.setNeedsLayout()
      window.layoutIfNeeded()
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(
        table.bounds.maxY - table.contentSize.height, table.adjustedContentInset.bottom, accuracy: 1
      )
    }

    @MainActor func testAMessageSentWithTheKeyboardOpenIsInView() async throws {
      let (screen, window) = try await open(history(40) { "Message \($0)" })
      defer { close(screen, window) }
      moveKeyboard(window, screen, by: keyboardHeight)
      await send("Sent with the keyboard open", from: screen)
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(newestText(screen), "Sent with the keyboard open")
      // The acknowledgement replaces the pending row and leaves it in view.
      let pending = try XCTUnwrap(screen.channelMessages.last)
      screen.client.messages(channelId: channel).ack(
        pending.clientMsgId, id: 41, createdAt: pending.createdAt)
      await eventually("the message is acknowledged") { screen.channelMessages.last?.id == 41 }
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(newestText(screen), "Sent with the keyboard open")
    }

    @MainActor func testSendingWhileReadingEarlierMessagesShowsTheSentMessage() async throws {
      let (screen, window) = try await open(history(40) { "Message \($0)" })
      defer { close(screen, window) }
      readEarlierMessages(screen)
      await send("Sent from further up", from: screen)
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(newestText(screen), "Sent from further up")
    }

    @MainActor func testAnIncomingMessageIsInViewWhileTheKeyboardIsOpen() async throws {
      let (screen, window) = try await open(history(40) { "Message \($0)" })
      defer { close(screen, window) }
      moveKeyboard(window, screen, by: keyboardHeight)
      await receive("Incoming", in: screen)
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(newestText(screen), "Incoming")
    }

    @MainActor func testAnIncomingMessageLeavesAReaderOfEarlierMessagesInPlace() async throws {
      let (screen, window) = try await open(history(40) { "Message \($0)" })
      defer { close(screen, window) }
      readEarlierMessages(screen)
      let table = screen.list.table
      let offset = table.contentOffset.y
      await receive("Incoming", in: screen)
      window.layoutIfNeeded()
      XCTAssertEqual(table.contentOffset.y, offset, accuracy: 1)
      XCTAssertEqual(newMessagesButton(screen)?.isHidden, false)
    }

    @MainActor func testArrivalsRespectTheSettledPositionAfterDeceleration() async throws {
      let (screen, window) = try await open(
        history(40) { String(repeating: "Message \($0) ", count: 1 + $0 % 8) })
      defer { close(screen, window) }
      let table = screen.list.table
      window.layoutIfNeeded()
      table.setContentOffset(CGPoint(x: 0, y: 480), animated: false)
      // Record the drag before layout can restore the initial follow-newest position.
      table.delegate?.scrollViewDidEndDragging?(table, willDecelerate: true)
      table.layoutIfNeeded()
      table.delegate?.scrollViewDidEndDecelerating?(table)
      // UIKit can make a final offset adjustment without another drag callback.
      let stopped = table.contentOffset.y
      table.setContentOffset(CGPoint(x: 0, y: stopped + 6), animated: false)
      window.layoutIfNeeded()
      XCTAssertEqual(table.contentOffset.y, stopped + 6, accuracy: 0.5)
      XCTAssertLessThan(table.bounds.maxY, table.contentSize.height - 100)
      let path = try XCTUnwrap(table.indexPathsForVisibleRows?.dropFirst().first)
      let cell = try XCTUnwrap(table.cellForRow(at: path))
      let settled = cell.convert(cell.bounds, to: window).minY
      for text in ["First arrival", "Second arrival"] {
        await receive(text, in: screen)
        window.layoutIfNeeded()
        let visible = try XCTUnwrap(table.cellForRow(at: path))
        XCTAssertEqual(visible.convert(visible.bounds, to: window).minY, settled, accuracy: 0.5)
        XCTAssertEqual(newMessagesButton(screen)?.isHidden, false)
      }
    }

    @MainActor func testNewMessagesTakesAReaderOfEarlierMessagesToTheNewest() async throws {
      let (screen, window) = try await open(history(40) { "Message \($0)" })
      defer { close(screen, window) }
      moveKeyboard(window, screen, by: keyboardHeight)
      readEarlierMessages(screen)
      await receive("Incoming", in: screen)
      let newMessages = try XCTUnwrap(newMessagesButton(screen))
      XCTAssertFalse(newMessages.isHidden)
      newMessages.sendActions(for: .touchUpInside)
      XCTAssertTrue(newMessages.isHidden)
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(newestText(screen), "Incoming")
      // The reader is at the newest message again, so the next one arrives in view.
      await receive("Another", in: screen)
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(newestText(screen), "Another")
    }

    @MainActor func testAnEditedMessageIsNotNewsToAReaderOfEarlierMessages() async throws {
      let messages = history(40) { "Message \($0)" }
      let (screen, window) = try await open(messages)
      defer { close(screen, window) }
      readEarlierMessages(screen)
      var edited = try XCTUnwrap(messages.last)
      edited.content = "Edited"
      screen.client.messages(channelId: channel).upsert(edited, reconcile: true)
      await eventually("the edit is listed") { screen.channelMessages.last?.content == "Edited" }
      window.layoutIfNeeded()
      XCTAssertEqual(newMessagesButton(screen)?.isHidden, true)
    }

    @MainActor func testAMessageThatArrivesAboveAnUnsentOneIsNewsToAReaderOfEarlierMessages()
      async throws
    {
      let (screen, window) = try await open(history(40) { "Message \($0)" })
      defer { close(screen, window) }
      // Nothing is connected, so the send stays unconfirmed, after every confirmed message.
      await send("Not sent yet", from: screen)
      readEarlierMessages(screen)
      await receive("Incoming", in: screen)
      window.layoutIfNeeded()
      XCTAssertEqual(
        Array(screen.channelMessages.map(\.content).suffix(2)), ["Incoming", "Not sent yet"])
      XCTAssertEqual(newMessagesButton(screen)?.isHidden, false)
    }

    @MainActor func testAMessageUnderAnotherSendersClientMsgIdIsNews() async throws {
      var messages = history(40) { "Message \($0)" }
      // Bob's; a `clientMsgId` is unique per sender, so Alice may use the same one.
      messages[8].clientMsgId = "shared-client-msg-id"
      let (screen, window) = try await open(messages)
      defer { close(screen, window) }
      readEarlierMessages(screen)
      await receive("Incoming", in: screen, clientMsgId: "shared-client-msg-id")
      window.layoutIfNeeded()
      XCTAssertEqual(newMessagesButton(screen)?.isHidden, false)
    }

    @MainActor func testAnEarlierPageIsNotNewsToAReaderOfEarlierMessages() async throws {
      let later = Array(history(60) { "Message \($0)" }.suffix(40))
      let (screen, window) = try await open(later)
      defer { close(screen, window) }
      readEarlierMessages(screen)
      let table = screen.list.table
      // The first row loses its date when earlier messages from the same day arrive.
      // A stable cell frame alone can hide a jump in the text.
      let first = try XCTUnwrap(
        table.cellForRow(at: IndexPath(row: 0, section: 0)) as? KithwireTextMessageCell)
      let before = first.bodyLabel.convert(CGPoint.zero, to: window).y
      let collection = screen.client.messages(channelId: channel)
      for earlier in history(20, content: { String(repeating: "Earlier \($0) ", count: $0) }) {
        collection.upsert(earlier, reconcile: true)
      }
      await eventually("the earlier page is listed") { screen.channelMessages.count == 60 }
      window.layoutIfNeeded()
      let path = IndexPath(row: 20, section: 0)
      XCTAssertEqual(screen.channelMessages[path.row].id, 21)
      let after = try XCTUnwrap(table.cellForRow(at: path) as? KithwireTextMessageCell)
      XCTAssertEqual(after.bodyLabel.convert(CGPoint.zero, to: window).y, before, accuracy: 1)
      XCTAssertEqual(newMessagesButton(screen)?.isHidden, true)
    }

    @MainActor func testAConversationThatFitsOnScreenAgainFollowsItsNewestMessage() async throws {
      let (screen, window) = try await open(history(5) { "Message \($0)" })
      defer { close(screen, window) }
      let table = screen.list.table
      window.layoutIfNeeded()
      XCTAssertLessThanOrEqual(table.contentSize.height, table.bounds.height)
      // A keyboard tall enough that the conversation no longer fits, by more than the distance
      // from the end at which the list still counts as resting on its newest message.
      let keyboard = table.bounds.height - table.contentSize.height + 120
      moveKeyboard(window, screen, by: keyboard)
      readEarlierMessages(screen)
      XCTAssertGreaterThan(
        table.contentSize.height - table.contentOffset.y - table.bounds.height, 100)
      // The keyboard goes away: everything is on screen, the newest message included.
      moveKeyboard(window, screen, by: -keyboard)
      assertNewestMessageIsInView(screen)
      await receive("After the keyboard closed", in: screen)
      assertNewestMessageIsInView(screen)
      XCTAssertEqual(newestText(screen), "After the keyboard closed")
      XCTAssertEqual(newMessagesButton(screen)?.isHidden, true)
    }

    @MainActor private func newMessagesButton(_ screen: HostedChannel) -> UIButton? {
      func buttons(_ view: UIView) -> [UIButton] {
        view.subviews.flatMap { ($0 as? UIButton).map { [$0] } ?? buttons($0) }
      }
      return buttons(screen.view).first { $0.title(for: .normal) == screen.strings.newMessages }
    }
  }
#endif
