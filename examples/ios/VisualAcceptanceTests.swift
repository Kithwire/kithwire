import XCTest

/// Opt-in local visual evidence. Seed with seed-visual-foundation.mjs before running.
/// Screenshots are review candidates, not automatically approved baselines.
/// Tests skip, rather than fail, when the gateway, seeded fixtures or the React Native app are
/// missing. Set KITHWIRE_GATEWAY_URL in the scheme when the gateway is not on localhost:3100.
final class VisualAcceptanceTests: XCTestCase {
  static let nativeBundle = "io.github.kithwire.sample"
  static let reactNativeBundle = "org.reactjs.native.example.ExampleApp"

  override func setUp() { continueAfterFailure = false }

  func requireGateway() throws {
    let base = ProcessInfo.processInfo.environment["KITHWIRE_GATEWAY_URL"] ?? "http://localhost:3100"
    guard let url = URL(string: base + "/health") else {
      throw XCTSkip("KITHWIRE_GATEWAY_URL is not a valid URL: \(base)")
    }
    let healthy = XCTestExpectation(description: "Gateway health")
    URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 2)) { _, response, _ in
      if (response as? HTTPURLResponse)?.statusCode == 200 { healthy.fulfill() }
    }.resume()
    if XCTWaiter.wait(for: [healthy], timeout: 3) != .completed {
      throw XCTSkip("Gateway \(url) is unreachable; start it with pnpm example:services")
    }
  }

  /// Simulator test runners can read the host checkout, where the seed scripts write fixtures.
  func requireFixture(_ name: String, in path: String) throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    guard let seed = try? String(contentsOf: root.appendingPathComponent(path), encoding: .utf8),
      seed.contains(name)
    else {
      throw XCTSkip(
        "\(path) has no \"\(name)\" fixture; run pnpm seed and node scripts/native/prepare-samples.mjs")
    }
  }

  func requireInstalled(_ app: XCUIApplication, _ bundle: String) throws {
    // Activating a missing app records an issue; expect it so the test can skip instead.
    continueAfterFailure = true
    defer { continueAfterFailure = false }
    let options = XCTExpectedFailure.Options()
    options.isStrict = false
    XCTExpectFailure("\(bundle) may not be installed", options: options) { app.activate() }
    if app.state == .notRunning || app.state == .unknown {
      throw XCTSkip("\(bundle) is not installed on this simulator; build the React Native example")
    }
  }

  func requireNative(_ fixture: String) throws {
    try requireGateway()
    try requireFixture(fixture, in: "examples/ios/seed.json")
  }

  func requireReactNative(_ app: XCUIApplication) throws {
    try requireGateway()
    try requireFixture("Friday plans", in: "examples/seed-output.json")
    try requireInstalled(app, Self.reactNativeBundle)
  }

  func capture(_ app: XCUIApplication, _ name: String) {
    let screenshot = app.screenshot()
    let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    try? screenshot.pngRepresentation.write(to: directory.appendingPathComponent(name + ".png"))
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  func conversation(_ app: XCUIApplication, prefix: String, native: Bool) {
    app.launch()
    app.activate()
    if native {
      let channel = app.buttons["Bob · Friday plans"]
      XCTAssertTrue(channel.waitForExistence(timeout: 20), app.debugDescription)
      channel.tap()
    } else {
      let signIn = app.otherElements["Sign in as Bob"]
      if signIn.waitForExistence(timeout: 10) { signIn.tap() }
      let channel = app.descendants(matching: .any).matching(
        NSPredicate(format: "label == %@", "Friday plans")
      ).firstMatch
      XCTAssertTrue(channel.waitForExistence(timeout: 30), app.debugDescription)
      channel.tap()
    }
    let message = app.staticTexts["Agreed. See you Friday!"]
    XCTAssertTrue(message.waitForExistence(timeout: 20), app.debugDescription)
    if !native {
      app.swipeUp()
      app.swipeUp()
      app.swipeUp()
    }
    capture(app, prefix + "-cards")
    app.swipeDown()
    app.swipeDown()
    capture(app, prefix + "-media")
    app.swipeDown()
    app.swipeDown()
    capture(app, prefix + "-text")
    let input = native ? app.textViews["kithwire.messageInput"] : app.textViews.firstMatch
    XCTAssertTrue(input.exists, app.debugDescription)
    input.tap()
    input.typeText("A longer message to check keyboard and composer alignment")
    capture(app, prefix + "-keyboard")
    app.terminate()
  }

  func testKithwireOwnedSessionConversation() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let data = try Data(contentsOf: root.appendingPathComponent("examples/ios/seed.json"))
    let seed = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    let people = try XCTUnwrap(seed["users"] as? [[String: Any]])
    let channels = try XCTUnwrap(seed["channels"] as? [[String: Any]])
    let display = try XCTUnwrap(people.first?["displayName"] as? String)
    let channel = try XCTUnwrap(channels.first?["name"] as? String)
    let app = XCUIApplication(bundleIdentifier: Self.nativeBundle)
    app.launch()
    let picker = app.buttons[display + " · " + channel]
    XCTAssertTrue(picker.waitForExistence(timeout: 20), app.debugDescription)
    picker.tap()
    let input = app.textViews["kithwire.messageInput"]
    XCTAssertTrue(input.waitForExistence(timeout: 20), app.debugDescription)
    let message = "Kithwire session simulator " + UUID().uuidString
    input.tap()
    input.typeText(message)
    app.buttons["kithwire.send"].tap()
    // In the list is not enough: with the keyboard still open the sent message must be on screen
    // where it can be tapped.
    let sent = app.staticTexts[message]
    XCTAssertTrue(sent.waitForExistence(timeout: 15), app.debugDescription)
    XCTAssertTrue(app.keyboards.firstMatch.exists, app.debugDescription)
    XCTAssertTrue(becomesHittable(sent), app.debugDescription)
    capture(app, "issue64-ios-sent")
    // So must a message another member sends meanwhile, without tapping New messages.
    let reply = "Kithwire session peer " + UUID().uuidString
    try post(
      reply, to: try XCTUnwrap(channels.first?["id"] as? String),
      gateway: try XCTUnwrap(seed["gatewayUrl"] as? String),
      token: try XCTUnwrap(people.dropFirst().first?["token"] as? String))
    let received = app.staticTexts[reply]
    XCTAssertTrue(received.waitForExistence(timeout: 15), app.debugDescription)
    XCTAssertTrue(becomesHittable(received), app.debugDescription)
    capture(app, "issue82-ios-received")
  }

  /// Whether `element` is on screen and uncovered, so a tap would reach it, within five seconds.
  func becomesHittable(_ element: XCUIElement) -> Bool {
    let hittable = XCTNSPredicateExpectation(
      predicate: NSPredicate(format: "isHittable == true"), object: element)
    return XCTWaiter.wait(for: [hittable], timeout: 5) == .completed
  }

  /// Sends a text message over REST as the member whose session `token` is.
  func post(_ content: String, to channel: String, gateway: String, token: String) throws {
    let url = try XCTUnwrap(URL(string: gateway + "/channels/" + channel + "/messages"))
    var request = URLRequest(url: url, timeoutInterval: 10)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    request.httpBody = try JSONSerialization.data(withJSONObject: [
      "client_msg_id": UUID().uuidString.lowercased(), "type": "text", "content": content,
    ])
    let accepted = XCTestExpectation(description: "The gateway accepts the message")
    URLSession.shared.dataTask(with: request) { _, response, _ in
      if let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) {
        accepted.fulfill()
      }
    }.resume()
    XCTAssertEqual(XCTWaiter.wait(for: [accepted], timeout: 12), .completed)
  }

  func testNativeLight() throws {
    try requireNative("Friday plans")
    let app = XCUIApplication(bundleIdentifier: Self.nativeBundle)
    app.launchArguments = ["-AppleInterfaceStyle", "Light"]
    conversation(app, prefix: "ios-light", native: true)
  }
  func testNativeDark() throws {
    try requireNative("Friday plans")
    let app = XCUIApplication(bundleIdentifier: Self.nativeBundle)
    app.launchArguments = ["-AppleInterfaceStyle", "Dark"]
    conversation(app, prefix: "ios-dark", native: true)
  }
  func testReactNativeLight() throws {
    let app = XCUIApplication(bundleIdentifier: Self.reactNativeBundle)
    try requireReactNative(app)
    app.launchArguments = ["-AppleInterfaceStyle", "Light"]
    conversation(app, prefix: "rn-ios-light", native: false)
  }
  func testReactNativeDark() throws {
    let app = XCUIApplication(bundleIdentifier: Self.reactNativeBundle)
    try requireReactNative(app)
    app.launchArguments = ["-AppleInterfaceStyle", "Dark"]
    conversation(app, prefix: "rn-ios-dark", native: false)
  }
  func testReactNativeStateSheets() throws {
    let app = XCUIApplication(bundleIdentifier: Self.reactNativeBundle)
    try requireReactNative(app)
    app.launch()
    app.activate()
    let signIn = app.otherElements["Sign in as Bob"]
    if signIn.waitForExistence(timeout: 5) { signIn.tap() }
    let review = app.buttons["Component review"]
    XCTAssertTrue(review.waitForExistence(timeout: 20), app.debugDescription)
    review.tap()
    for name in ["text", "cards", "files", "agent", "composer"] {
      capture(app, "rn-states-" + name)
      if name == "cards" {
        app.buttons.matching(NSPredicate(format: "label == %@", "Book a table")).element(boundBy: 1)
          .tap()
        capture(app, "rn-interaction-pending")
        XCTAssertTrue(app.staticTexts["Connection lost. Try again."].waitForExistence(timeout: 5))
        capture(app, "rn-interaction-error")
      }
      app.buttons["Next state sheet"].tap()
    }
    app.terminate()
  }

  func testNativeRichStates() throws {
    try requireNative("UI Review · Cards")
    let app = XCUIApplication(bundleIdentifier: Self.nativeBundle)
    app.launchArguments = ["-AppleInterfaceStyle", "Light"]
    for (channel, text) in [
      ("Cards", "Review the latest draft"), ("Files", "review.docx"),
      ("Agent", "Read shared notes"), ("Empty", "No messages yet"),
    ] {
      app.launch()
      app.activate()
      let entry = app.buttons["Bob · UI Review · " + channel]
      XCTAssertTrue(entry.waitForExistence(timeout: 20), app.debugDescription)
      entry.tap()
      XCTAssertTrue(
        app.descendants(matching: channel == "Files" ? .button : .staticText)
          .containing(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
          .waitForExistence(timeout: 10), app.debugDescription)
      capture(app, "ios-rich-" + channel.lowercased())
      if channel == "Files" {
        // The whole file row is one control labelled "Open file: name, size".
        let pdf = app.buttons.matching(
          NSPredicate(format: "label BEGINSWITH %@", "Open file: review.pdf")
        ).firstMatch
        if !pdf.isHittable { app.swipeDown() }
        XCTAssertTrue(pdf.exists, app.debugDescription)
        pdf.tap()
        XCTAssertTrue(
          app.otherElements["QLPDFViewControllerViewAccessibilityIdentifier"].waitForExistence(
            timeout: 15), app.debugDescription)
        capture(app, "ios-rich-pdf")
      }
      if channel == "Agent" {
        app.buttons["kithwire.reasoning"].tap()
        capture(app, "ios-rich-reasoning")
      }
      app.terminate()
    }
  }

  func testNativeAccessibility() throws {
    try requireNative("Friday plans")
    let app = XCUIApplication(bundleIdentifier: Self.nativeBundle)
    app.launch()
    app.activate()
    let channel = app.buttons["Bob · Friday plans"]
    XCTAssertTrue(channel.waitForExistence(timeout: 20))
    channel.tap()
    XCTAssertTrue(app.staticTexts["Agreed. See you Friday!"].waitForExistence(timeout: 20))
    if #available(iOS 17.0, *) {
      try app.performAccessibilityAudit(for: [.hitRegion, .sufficientElementDescription, .trait])
    }
    app.staticTexts["Agreed. See you Friday!"].press(forDuration: 1)
    XCTAssertTrue(app.buttons["Reply"].waitForExistence(timeout: 5), app.debugDescription)
    capture(app, "ios-message-menu")
    app.buttons["Reply"].tap()
    capture(app, "ios-reply-composer")
    app.terminate()
  }

  func testThemeNativeConversations() throws {
    try requireNative("Friday plans")
    let app = XCUIApplication(bundleIdentifier: Self.nativeBundle)
    for appearance in ["light", "dark"] {
      app.launchArguments = ["-KithwireAppearance", appearance]
      app.launch()
      app.activate()
      let channel = app.buttons["Bob · Friday plans"]
      XCTAssertTrue(channel.waitForExistence(timeout: 20))
      channel.tap()
      XCTAssertTrue(app.staticTexts["Agreed. See you Friday!"].waitForExistence(timeout: 20))
      capture(app, "ios-" + appearance + "-conversation")
      app.terminate()
    }
  }

  // Set the simulator appearance before each matching test; RN reads the system setting.
  func testThemeReactNativeLight() throws { try themeReactNativeConversations("Light") }
  func testThemeReactNativeDark() throws { try themeReactNativeConversations("Dark") }

  func themeReactNativeConversations(_ appearance: String) throws {
    let app = XCUIApplication(bundleIdentifier: Self.reactNativeBundle)
    try requireReactNative(app)
    do {
      app.launch()
      app.activate()
      let signIn = app.otherElements["Sign in as Bob"]
      if signIn.waitForExistence(timeout: 5) { signIn.tap() }
      let channel = app.descendants(matching: .any).matching(
        NSPredicate(format: "label == %@", "Friday plans")
      ).firstMatch
      XCTAssertTrue(channel.waitForExistence(timeout: 20))
      channel.tap()
      let last = app.staticTexts["Agreed. See you Friday!"]
      XCTAssertTrue(last.waitForExistence(timeout: 20))
      for _ in 0..<3 where !last.isHittable { app.swipeUp() }
      capture(app, "rn-ios-" + appearance.lowercased() + "-conversation")
      app.terminate()
    }
  }
}
