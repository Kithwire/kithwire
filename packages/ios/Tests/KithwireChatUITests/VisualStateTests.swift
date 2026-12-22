#if canImport(UIKit)
  import UIKit
  import XCTest
  import KithwireChat
  @testable import KithwireChatUI

  /// Deterministic component captures exclude simulator chrome and wall-clock time.
  final class VisualStateTests: XCTestCase {
    @MainActor func testCardStatesAtNarrowWidthAndAccessibilitySize() throws {
      guard #available(iOS 17.0, *) else {
        throw XCTSkip(
          "Deterministic accessibility-size captures require trait overrides on iOS 17+")
      }
      do {
        for dark in [false, true] {
          for large in [false, true] {
            let traits = UITraitCollection(
              preferredContentSizeCategory: large ? .accessibilityExtraExtraExtraLarge : .large)
            // Fonts resolve from `traits` explicitly and views from `traitOverrides` (iOS 17+),
            // avoiding the deprecated `performAsCurrent`.
            do {
              var theme = KithwireTheme.standard(appearance: dark ? .dark : .light)
              theme.bodyFont = .preferredFont(forTextStyle: .body, compatibleWith: traits)
              theme.titleFont = .preferredFont(forTextStyle: .headline, compatibleWith: traits)
              theme.captionFont = .preferredFont(forTextStyle: .caption1, compatibleWith: traits)
              if large { XCTAssertGreaterThan(theme.bodyFont.pointSize, 30) }
              let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 844))
              let host = UIViewController()
              window.traitOverrides.preferredContentSizeCategory =
                traits.preferredContentSizeCategory
              window.rootViewController = host
              window.makeKeyAndVisible()
              defer { window.isHidden = true }
              host.traitOverrides.preferredContentSizeCategory = traits.preferredContentSizeCategory
              let sheet = UIStackView()
              host.view.addSubview(sheet)
              sheet.traitOverrides.preferredContentSizeCategory =
                traits.preferredContentSizeCategory
              sheet.axis = .vertical
              sheet.spacing = 16
              sheet.backgroundColor = theme.palette.background
              var message = Message(
                channelId: "review", senderId: "alice",
                content:
                  "यह संदेश बड़े अक्षरों में भी पढ़ने योग्य होना चाहिए। Long localized text wraps without clipping.")
              message.id = 52
              message.type = "custom"
              message.customType = "action_card"
              message.metadata = [
                "title": .string("Reserve a table?"),
                "actions": .array([
                  .object(["id": .string("book"), "label": .string("Book a table")]),
                  .object(["id": .string("later"), "label": .string("Decide later")]),
                ]),
              ]
              for state in ["ready", "pending", "error", "complete"] {
                var fixture = message
                if state == "complete" {
                  fixture.metadata["_actions"] = .array([
                    .object(["action": .string("book"), "user_id": .string("Bob")])
                  ])
                }
                let card = KithwireCardView(
                  message: fixture, theme: theme, strings: .init(), pending: state == "pending",
                  error: state == "error" ? "Connection lost. Try again." : nil,
                  onAction: { _, _ in }, onOpenURL: { _ in })
                sheet.addArrangedSubview(card)
              }
              sheet.translatesAutoresizingMaskIntoConstraints = false
              NSLayoutConstraint.activate([
                sheet.leadingAnchor.constraint(equalTo: host.view.leadingAnchor, constant: 16),
                sheet.topAnchor.constraint(equalTo: host.view.topAnchor),
                sheet.widthAnchor.constraint(equalToConstant: 288),
              ])
              host.view.layoutIfNeeded()
              sheet.layoutIfNeeded()
              if large {
                let card = sheet.arrangedSubviews[0] as! KithwireCardView
                let labels = card.arrangedSubviews.compactMap { $0 as? UILabel }
                XCTAssertTrue(
                  labels.contains { $0.font.pointSize > 30 },
                  "Accessibility font must remain enlarged after layout")
              }
              for card in sheet.arrangedSubviews.compactMap({ $0 as? KithwireCardView }) {
                for button in card.actionButtons.arrangedSubviews.compactMap({ $0 as? UIButton }) {
                  XCTAssertGreaterThanOrEqual(button.bounds.height, 44)
                  XCTAssertFalse(button.titleLabel?.text?.isEmpty ?? true)
                  XCTAssertLessThanOrEqual(button.convert(button.bounds, to: sheet).maxX, 289)
                }
              }
              let format = UIGraphicsImageRendererFormat()
              format.scale = 1
              let image = UIGraphicsImageRenderer(size: sheet.bounds.size, format: format).image {
                ctx in sheet.layer.render(in: ctx.cgContext)
              }
              let name =
                "ios-\(dark ? "dark" : "light")-\(large ? "large" : "normal")"
              let directory = FileManager.default.urls(
                for: .documentDirectory, in: .userDomainMask)[
                  0]
              try FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: true)
              try XCTUnwrap(image.pngData()).write(
                to: directory.appendingPathComponent(name + ".png"))
              let attachment = XCTAttachment(image: image)
              attachment.name = name
              attachment.lifetime = .keepAlways
              add(attachment)
            }
          }
        }
      }
    }
    @MainActor func testUploadAndErrorNoticeStates() throws {
      for state in ["loading", "uploading", "error"] {
        let client = KithwireChatClient(baseURL: URL(string: "http://localhost:3100")!) { "unused" }
        let screen = KithwireChannelViewController(client: client, channelId: "review")
        screen.loadViewIfNeeded()
        screen.view.frame = CGRect(x: 0, y: 0, width: 320, height: 844)
        var retried = false
        let message =
          state == "error"
          ? "Upload failed. Try again."
          : state == "uploading" ? "Uploading · shared-notes.pdf" : "Loading…"
        screen.showNotice(
          message,
          retry: state == "error" ? { retried = true } : nil, error: state == "error")
        screen.view.layoutIfNeeded()
        func buttons(_ view: UIView) -> [UIButton] {
          (view as? UIButton).map { [$0] } ?? view.subviews.flatMap(buttons)
        }
        if state == "error" {
          let retry = try XCTUnwrap(buttons(screen.view).first { $0.titleLabel?.text == "Retry" })
          XCTAssertGreaterThanOrEqual(retry.bounds.height, 44)
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        func labels(_ view: UIView) -> [UILabel] {
          (view as? UILabel).map { [$0] } ?? view.subviews.flatMap(labels)
        }
        let notice = try XCTUnwrap(
          labels(screen.view).first { $0.text == message }?.superview)
        XCTAssertFalse(notice.isHidden)
        XCTAssertGreaterThan(notice.bounds.height, 44)
        let image = UIGraphicsImageRenderer(size: notice.bounds.size, format: format).image {
          ctx in notice.layer.render(in: ctx.cgContext)
        }
        let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        try FileManager.default.createDirectory(
          at: directory, withIntermediateDirectories: true)
        try XCTUnwrap(image.pngData()).write(
          to: directory.appendingPathComponent("ios-notice-" + state + ".png"))
        if state == "error" {
          buttons(screen.view).first { $0.titleLabel?.text == "Retry" }?.sendActions(
            for: .touchUpInside)
          XCTAssertTrue(retried)
        }
      }
    }

  }
#endif
