#if canImport(UIKit)
  import SwiftUI
  import UIKit
  import XCTest
  import KithwireChat
  @testable import KithwireChatUI

  final class ChannelListUITests: XCTestCase {
    @MainActor func testChannelListFormattingAndBadges() {
      let strings = KithwireStringSet()
      var last = Message(channelId: "c1", senderId: "bob", content: "See you soon")
      last.id = 12
      last.createdAt = "2026-09-19T12:00:00.000Z"

      let summary = ChannelSummary(
        id: "c1",
        type: "direct",
        participants: [
          Participant(userId: "alice", nickname: "Alice"),
          Participant(userId: "bob", nickname: "Bob"),
        ],
        metadata: ["name": .string("Friday plans")],
        lastActivityAt: "2026-09-19T12:00:00.000Z",
        lastMessage: last,
        unreadCount: 5)
      XCTAssertEqual(
        KithwireChannelListFormatting.displayTitle(
          for: summary, currentUserId: "alice", strings: strings),
        "Friday plans")
      XCTAssertEqual(
        KithwireChannelListFormatting.previewText(
          for: summary, currentUserId: "alice", strings: strings),
        "See you soon")
      XCTAssertEqual(KithwireChannelListFormatting.unreadBadgeText(for: summary), "5")

      let capped = ChannelSummary(
        id: "c2",
        type: "custom",
        participants: [Participant(userId: "bob", nickname: "Bob")],
        unreadCount: 99,
        unreadCountCapped: true)
      XCTAssertEqual(KithwireChannelListFormatting.unreadBadgeText(for: capped), "99+")
      XCTAssertEqual(
        KithwireChannelListFormatting.displayTitle(
          for: capped, currentUserId: "alice", strings: strings),
        "Bob")

      let zero = ChannelSummary(id: "c3", type: "custom", unreadCount: 0)
      XCTAssertNil(KithwireChannelListFormatting.unreadBadgeText(for: zero))

      // metadata.title fallback & honest total-unread badge.
      let titled = ChannelSummary(
        id: "c4",
        type: "custom",
        metadata: ["name": .string("   "), "title": .string("Billing")])
      XCTAssertEqual(
        KithwireChannelListFormatting.displayTitle(
          for: titled, currentUserId: "alice", strings: strings),
        "Billing")
      XCTAssertEqual(
        KithwireChannelListFormatting.unreadTotalBadgeText(
          for: UnreadSummary(unreadChannels: 2, unreadMessages: 3, capped: true)),
        "3+")

      // Hidden lastMessage (metadata.visible_to) must never leak into preview or VoiceOver label.
      var secret = Message(channelId: "c5", senderId: "bob", content: "Private note")
      secret.id = 20
      secret.metadata["visible_to"] = .array([.string("bob")])
      let hiddenSummary = ChannelSummary(
        id: "c5",
        type: "direct",
        participants: [
          Participant(userId: "alice", nickname: "Alice"),
          Participant(userId: "bob", nickname: "Bob"),
          Participant(userId: "carol", nickname: "Carol"),
        ],
        participantCount: 3,
        lastMessage: secret)
      XCTAssertEqual(
        KithwireChannelListFormatting.previewText(
          for: hiddenSummary, currentUserId: "alice", strings: strings),
        strings.empty)
      XCTAssertFalse(
        KithwireChannelListFormatting.accessibilityLabel(
          for: hiddenSummary, currentUserId: "alice", strings: strings
        ).contains("Private note"))

      // Sender prefix depends only on participantCount > 2, never on opaque channel.type.
      var groupMsg = Message(channelId: "c6", senderId: "bob", content: "Hey all")
      groupMsg.id = 21
      let threeMemberDirect = ChannelSummary(
        id: "c6",
        type: "direct",
        participants: [
          Participant(userId: "alice", nickname: "Alice"),
          Participant(userId: "bob", nickname: "Bob"),
          Participant(userId: "carol", nickname: "Carol"),
        ],
        participantCount: 3,
        lastMessage: groupMsg)
      XCTAssertEqual(
        KithwireChannelListFormatting.previewText(
          for: threeMemberDirect, currentUserId: "alice", strings: strings),
        "Bob: Hey all")
    }

    @MainActor func testChannelListViewControllerThemeAndCellRendering() throws {
      let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "unused" }
      let store = KithwireChannelListStore(client: client, autoLoad: false)
      defer { store.close() }
      let controller = KithwireChannelListViewController(client: client, store: store)
      controller.theme = .standard(appearance: .dark)
      controller.loadViewIfNeeded()
      XCTAssertEqual(controller.overrideUserInterfaceStyle, .dark)
      XCTAssertEqual(
        controller.view.backgroundColor,
        KithwireTheme.standard(appearance: .dark).palette.background)

      let cell = KithwireChannelListCell(style: .default, reuseIdentifier: "kithwire.channel")
      var last = Message(channelId: "c1", senderId: "bob", content: "Hello world")
      last.id = 7
      last.createdAt = "2026-09-19T12:00:00.000Z"
      let channel = ChannelSummary(
        id: "c1",
        type: "custom",
        participants: [
          Participant(userId: "alice", nickname: "Alice"),
          Participant(userId: "bob", nickname: "Bob"),
        ],
        metadata: ["name": .string("Design sync")],
        lastActivityAt: "2026-09-19T12:00:00.000Z",
        lastMessage: last,
        unreadCount: 12)
      cell.configure(
        channel, currentUserId: "alice", theme: .standard(appearance: .light), strings: .init())
      XCTAssertEqual(cell.titleLabel.text, "Design sync")
      XCTAssertEqual(cell.previewLabel.text, "Hello world")
      XCTAssertEqual(cell.avatarLabel.text, "DS")
      XCTAssertFalse(cell.unreadBadge.isHidden)
      XCTAssertEqual(cell.unreadBadgeLabel.text, "12")
      XCTAssertTrue(cell.accessibilityLabel?.contains("Design sync") ?? false)
      XCTAssertTrue(cell.accessibilityLabel?.contains("12 unread") ?? false)
      XCTAssertEqual(cell.accessibilityIdentifier, "kithwire.channel.c1")

      // Unread badge must stay compact even when preview text is very short.
      var shortMsg = Message(channelId: "c1", senderId: "bob", content: "Hi")
      shortMsg.id = 8
      shortMsg.createdAt = "2026-09-19T12:01:00.000Z"
      let shortChannel = ChannelSummary(
        id: "c1",
        type: "direct",
        participants: [
          Participant(userId: "alice", nickname: "Alice"),
          Participant(userId: "bob", nickname: "Bob"),
        ],
        metadata: ["name": .string("Bob")],
        lastActivityAt: "2026-09-19T12:01:00.000Z",
        lastMessage: shortMsg,
        unreadCount: 2)
      cell.configure(
        shortChannel, currentUserId: "alice", theme: .standard(appearance: .light),
        strings: .init())
      cell.frame = CGRect(x: 0, y: 0, width: 390, height: 72)
      cell.contentView.frame = cell.bounds
      cell.setNeedsLayout()
      cell.layoutIfNeeded()
      XCTAssertGreaterThan(cell.unreadBadge.bounds.width, 0)
      XCTAssertLessThanOrEqual(cell.unreadBadge.bounds.width, 36)
      XCTAssertGreaterThan(cell.previewLabel.bounds.width, 150)

      // SwiftUI wrapper constructs cleanly with either a store or a client.
      _ = UIHostingController(
        rootView: KithwireChannelListView(store: store, theme: .standard(appearance: .system)) {
          _ in
        })
      _ = UIHostingController(
        rootView: KithwireChannelListView(
          client: client, status: "active", type: "custom", limit: 20,
          theme: .standard(appearance: .system)
        ) { _ in })
    }

    @MainActor func testChannelListSelectionHighlightAndUnreadBadgeGeometry() {
      let theme = KithwireTheme.standard(appearance: .light)
      let cell = KithwireChannelListCell(style: .default, reuseIdentifier: "kithwire.channel")
      var msg = Message(channelId: "c1", senderId: "bob", content: "Hi")
      msg.id = 10
      msg.createdAt = "2026-09-19T12:01:00.000Z"

      func makeChannel(unreadCount: Int, capped: Bool = false) -> ChannelSummary {
        ChannelSummary(
          id: "c1",
          type: "direct",
          participants: [
            Participant(userId: "alice", nickname: "Alice"),
            Participant(userId: "bob", nickname: "Bob"),
          ],
          metadata: ["name": .string("Bob")],
          lastActivityAt: "2026-09-19T12:01:00.000Z",
          lastMessage: msg,
          unreadCount: unreadCount,
          unreadCountCapped: capped)
      }

      func layoutCell(_ cell: KithwireChannelListCell, width: CGFloat = 390) {
        let size = cell.contentView.systemLayoutSizeFitting(
          CGSize(width: width, height: UIView.layoutFittingCompressedSize.height),
          withHorizontalFittingPriority: .required,
          verticalFittingPriority: .fittingSizeLevel)
        cell.frame = CGRect(x: 0, y: 0, width: width, height: max(72, ceil(size.height)))
        cell.contentView.frame = cell.bounds
        cell.setNeedsLayout()
        cell.layoutIfNeeded()
      }

      // Selection highlight must remain visible through a clear contentView background.
      cell.configure(
        makeChannel(unreadCount: 0), currentUserId: "alice", theme: theme, strings: .init())
      layoutCell(cell)
      XCTAssertEqual(cell.backgroundColor, theme.palette.background)
      XCTAssertEqual(cell.contentView.backgroundColor, .clear)
      XCTAssertEqual(cell.selectedBackgroundView?.backgroundColor, theme.palette.bubbleIncoming)
      XCTAssertTrue(cell.unreadBadge.isHidden)
      XCTAssertEqual(cell.unreadBadge.intrinsicContentSize, .zero)

      // Default Dynamic Type: 2, 12, and 99+ keep width >= height and compact sizing.
      for (count, capped, expected) in [(2, false, "2"), (12, false, "12"), (99, true, "99+")] {
        cell.configure(
          makeChannel(unreadCount: count, capped: capped), currentUserId: "alice", theme: theme,
          strings: .init())
        layoutCell(cell)
        XCTAssertFalse(cell.unreadBadge.isHidden)
        XCTAssertEqual(cell.unreadBadgeLabel.text, expected)
        XCTAssertGreaterThanOrEqual(cell.unreadBadge.bounds.height, 22)
        XCTAssertGreaterThanOrEqual(
          cell.unreadBadge.bounds.width, cell.unreadBadge.bounds.height)
        if count == 2 {
          XCTAssertLessThanOrEqual(cell.unreadBadge.bounds.width, 36)
        }
      }

      // Accessibility AX5: badge scales without clipping and keeps width >= height.
      let ax5Traits = UITraitCollection(
        preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)
      var ax5Theme = KithwireTheme.standard(appearance: .light)
      ax5Theme.titleFont = .preferredFont(forTextStyle: .headline, compatibleWith: ax5Traits)
      ax5Theme.bodyFont = .preferredFont(forTextStyle: .body, compatibleWith: ax5Traits)
      ax5Theme.captionFont = .preferredFont(forTextStyle: .caption1, compatibleWith: ax5Traits)
      for (count, capped) in [(2, false), (12, false), (99, true)] {
        cell.configure(
          makeChannel(unreadCount: count, capped: capped), currentUserId: "alice",
          theme: ax5Theme, strings: .init())
        layoutCell(cell)
        XCTAssertFalse(cell.unreadBadge.isHidden)
        XCTAssertGreaterThanOrEqual(
          cell.unreadBadge.bounds.height, cell.unreadBadgeLabel.intrinsicContentSize.height)
        XCTAssertGreaterThanOrEqual(
          cell.unreadBadge.bounds.width, cell.unreadBadge.bounds.height)
      }
    }

    private actor OverlayTestTokenGate {
      private var tokenContinuations: [CheckedContinuation<String, Error>] = []
      private var readyContinuation: CheckedContinuation<Void, Never>?
      private var failedError: Error?

      func waitForToken() async throws -> String {
        if let failedError { throw failedError }
        return try await withCheckedThrowingContinuation { continuation in
          self.tokenContinuations.append(continuation)
          if let ready = self.readyContinuation {
            self.readyContinuation = nil
            ready.resume()
          }
        }
      }

      func waitUntilRequested() async {
        if !tokenContinuations.isEmpty || failedError != nil { return }
        await withCheckedContinuation { continuation in
          self.readyContinuation = continuation
        }
      }

      func fail(_ error: Error) {
        failedError = error
        let pending = tokenContinuations
        tokenContinuations.removeAll()
        for continuation in pending {
          continuation.resume(throwing: error)
        }
      }
    }

    @MainActor func testChannelListViewControllerCentersOverlaysWhenTableIsHidden() async throws {
      let gate = OverlayTestTokenGate()
      let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) {
        try await gate.waitForToken()
      }
      let store = KithwireChannelListStore(client: client, autoLoad: false)
      defer { store.close() }

      let controller = KithwireChannelListViewController(client: client, store: store)
      controller.loadViewIfNeeded()
      controller.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
      controller.view.setNeedsLayout()
      controller.view.layoutIfNeeded()

      // Empty state: table is hidden, empty label remains centered in the viewport.
      XCTAssertTrue(controller.tableView.isHidden)
      XCTAssertFalse(controller.emptyLabel.isHidden)
      XCTAssertTrue(controller.loadingView.isHidden)
      XCTAssertTrue(controller.errorStack.isHidden)
      let emptyCenter = controller.view.convert(
        controller.emptyLabel.center, from: controller.emptyLabel.superview)
      XCTAssertEqual(emptyCenter.x, 195, accuracy: 2)
      XCTAssertEqual(emptyCenter.y, 422, accuracy: 2)
      XCTAssertGreaterThan(controller.emptyLabel.bounds.width, 0)
      XCTAssertGreaterThan(controller.emptyLabel.bounds.height, 0)

      // Loading state: table is hidden, loading overlay fills and centers in the viewport.
      let loadTask = Task { @MainActor in
        await store.refresh()
      }
      await gate.waitUntilRequested()
      controller.view.setNeedsLayout()
      controller.view.layoutIfNeeded()

      XCTAssertTrue(controller.tableView.isHidden)
      XCTAssertFalse(controller.loadingView.isHidden)
      XCTAssertTrue(controller.emptyLabel.isHidden)
      XCTAssertTrue(controller.errorStack.isHidden)
      let loadingCenter = controller.view.convert(
        controller.loadingView.center, from: controller.loadingView.superview)
      XCTAssertEqual(loadingCenter.x, 195, accuracy: 2)
      XCTAssertEqual(loadingCenter.y, 422, accuracy: 2)
      XCTAssertEqual(controller.loadingView.bounds.width, 390, accuracy: 2)
      XCTAssertEqual(controller.loadingView.bounds.height, 844, accuracy: 2)

      // Error state: table is hidden, error stack remains centered in the viewport.
      await gate.fail(
        NSError(
          domain: "ChannelListUITests", code: 500,
          userInfo: [NSLocalizedDescriptionKey: "Temporary outage"]))
      await loadTask.value
      controller.view.setNeedsLayout()
      controller.view.layoutIfNeeded()

      XCTAssertTrue(controller.tableView.isHidden)
      XCTAssertFalse(controller.errorStack.isHidden)
      XCTAssertTrue(controller.loadingView.isHidden)
      XCTAssertTrue(controller.emptyLabel.isHidden)
      let errorCenter = controller.view.convert(
        controller.errorStack.center, from: controller.errorStack.superview)
      XCTAssertEqual(errorCenter.x, 195, accuracy: 2)
      XCTAssertEqual(errorCenter.y, 422, accuracy: 2)
      XCTAssertGreaterThan(controller.errorStack.bounds.width, 0)
      XCTAssertGreaterThan(controller.errorStack.bounds.height, 0)
    }
  }
#endif
