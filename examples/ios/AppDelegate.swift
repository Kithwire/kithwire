import KithwireChat
import KithwireChatUI
import SwiftUI
import UIKit

@main final class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    let window = UIWindow(frame: UIScreen.main.bounds)
    let navigation = SampleNavigationController(rootViewController: SignInController())
    let arguments = ProcessInfo.processInfo.arguments
    if let index = arguments.firstIndex(of: "-KithwireViewportWidth"),
      index + 1 < arguments.count, let width = Double(arguments[index + 1]), width >= 200
    {
      window.rootViewController = NarrowViewportHostController(
        child: navigation, width: CGFloat(width))
    } else {
      window.rootViewController = navigation
    }
    window.makeKeyAndVisible()
    self.window = window
    return true
  }
}
@MainActor final class NarrowViewportHostController: UIViewController {
  private let embedded: UIViewController
  private let targetWidth: CGFloat
  init(child: UIViewController, width: CGFloat) {
    self.embedded = child
    self.targetWidth = width
    super.init(nibName: nil, bundle: nil)
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:)") }
  override var childForStatusBarStyle: UIViewController? { embedded }
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    addChild(embedded)
    embedded.view.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(embedded.view)
    NSLayoutConstraint.activate([
      embedded.view.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      embedded.view.widthAnchor.constraint(equalToConstant: targetWidth),
      embedded.view.topAnchor.constraint(equalTo: view.topAnchor),
      embedded.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    embedded.didMove(toParent: self)
  }
}
@MainActor final class SampleNavigationController: UINavigationController {
  override var childForStatusBarStyle: UIViewController? { topViewController }
}
@MainActor final class SignInController: UIViewController {
  let status = UILabel()
  let progress = UIActivityIndicatorView(style: .medium)
  private let statusRow = UIStackView()
  private var hasError = false
  private var connectGeneration = 0
  var client: KithwireChatClient?
  /// The sample's appearance: follow the system, or force light or dark.
  /// Launch with `-KithwireAppearance light|dark|system` to start in one.
  enum Appearance: String, CaseIterable { case system, light, dark }
  var appearance: Appearance = .system
  var resolvedAppearance: KithwireAppearance {
    switch appearance {
    case .light: return .light
    case .dark: return .dark
    case .system: return traitCollection.userInterfaceStyle == .dark ? .dark : .light
    }
  }
  override func viewDidLoad() {
    super.viewDidLoad()
    let arguments = ProcessInfo.processInfo.arguments
    if let index = arguments.firstIndex(of: "-KithwireAppearance"), index + 1 < arguments.count,
      let value = Appearance(rawValue: arguments[index + 1])
    {
      appearance = value
    }
    title = "Kithwire"
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      title: "Appearance",
      menu: UIMenu(
        children: Appearance.allCases.map { option in
          UIAction(title: option.rawValue.capitalized) { [weak self] _ in
            self?.appearance = option
            self?.applyPalette()
          }
        }))
    navigationItem.rightBarButtonItem?.accessibilityIdentifier = "appearance"
    applyPalette()
    progress.hidesWhenStopped = true
    progress.accessibilityIdentifier = "kithwire.signInProgress"
    progress.setContentHuggingPriority(.required, for: .horizontal)
    progress.setContentCompressionResistancePriority(.required, for: .horizontal)
    status.font = .preferredFont(forTextStyle: .subheadline)
    status.adjustsFontForContentSizeCategory = true
    status.numberOfLines = 0
    status.accessibilityIdentifier = "kithwire.signInStatus"
    statusRow.axis = .horizontal
    statusRow.alignment = .center
    statusRow.spacing = 8
    statusRow.isLayoutMarginsRelativeArrangement = true
    statusRow.directionalLayoutMargins = NSDirectionalEdgeInsets(
      top: 12, leading: 24, bottom: 4, trailing: 24)
    statusRow.setContentHuggingPriority(.required, for: .vertical)
    statusRow.setContentCompressionResistancePriority(.required, for: .vertical)
    statusRow.addArrangedSubview(progress)
    statusRow.addArrangedSubview(status)
    statusRow.isHidden = true
    let stack = UIStackView()
    stack.axis = .vertical
    stack.spacing = 16
    stack.translatesAutoresizingMaskIntoConstraints = false
    let scroll = UIScrollView()
    scroll.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(stack)
    let container = UIStackView(arrangedSubviews: [statusRow, scroll])
    container.axis = .vertical
    container.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(container)
    NSLayoutConstraint.activate([
      container.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      container.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      container.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      container.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      stack.leadingAnchor.constraint(
        equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(
        equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -24),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -48),
    ])
    guard let url = Bundle.main.url(forResource: "seed", withExtension: "json"),
      let data = try? Data(contentsOf: url), let seed = try? JSONValue.parse(data)
    else {
      setStatus("Run pnpm seed and node scripts/native/prepare-samples.mjs")
      return
    }
    for user in seed["users"].array {
      let inboxButton = UIButton(type: .system)
      var inboxConfig = UIButton.Configuration.filled()
      inboxConfig.title = "\(user["displayName"].string) · Channels"
      inboxConfig.contentInsets = NSDirectionalEdgeInsets(
        top: 16, leading: 16, bottom: 16, trailing: 16)
      inboxConfig.cornerStyle = .large
      inboxButton.configuration = inboxConfig
      inboxButton.titleLabel?.numberOfLines = 0
      inboxButton.accessibilityIdentifier = "kithwire.inbox.\(user["id"].string)"
      stack.addArrangedSubview(inboxButton)
      inboxButton.addAction(
        UIAction { [weak self] _ in
          self?.connectAndOpen(user: user, seed: seed, channelId: nil, arguments: arguments)
        }, for: .touchUpInside)

      for channel in seed["channels"].array {
        let button = UIButton(type: .system)
        button.setTitle("\(user["displayName"].string) · \(channel["name"].string)", for: .normal)
        var config = UIButton.Configuration.tinted()
        config.title = "\(user["displayName"].string) · \(channel["name"].string)"
        config.contentInsets = NSDirectionalEdgeInsets(
          top: 16, leading: 16, bottom: 16, trailing: 16)
        config.cornerStyle = .large
        button.configuration = config
        button.titleLabel?.numberOfLines = 0
        stack.addArrangedSubview(button)
        button.addAction(
          UIAction { [weak self] _ in
            self?.connectAndOpen(
              user: user, seed: seed, channelId: channel["id"].string, arguments: arguments)
          }, for: .touchUpInside)
      }
    }
  }
  private func connectAndOpen(
    user: JSONValue, seed: JSONValue, channelId: String?, arguments: [String]
  ) {
    connectGeneration += 1
    let generation = connectGeneration
    Task {
      setStatus("Connecting…", connecting: true)
      do {
        client?.disconnect()
        let directory = FileManager.default.urls(
          for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(
            "kithwire/" + user["id"].string)
        guard let baseURL = URL(string: seed["gatewayUrl"].string),
          ["http", "https"].contains(baseURL.scheme), baseURL.host != nil
        else { throw KithwireError(4000, "Invalid gateway URL") }
        let client = KithwireChatClient(
          baseURL: baseURL,
          storage: try FileCacheStorage(directory: directory)
        ) { user["token"].string }
        self.client = client
        try await client.connect(userId: user["id"].string)
        guard connectGeneration == generation else { return }
        setStatus(nil)
        let theme = KithwireTheme.standard(
          appearance: appearance == .system ? .system : resolvedAppearance)
        let useSwiftUI = arguments.contains("-KithwireSwiftUI")
        if let channelId {
          let screen = makeChannelScreen(
            client: client, channelId: channelId, theme: theme, useSwiftUI: useSwiftUI)
          navigationController?.pushViewController(screen, animated: true)
        } else {
          let screen = makeChannelListScreen(
            client: client, theme: theme, useSwiftUI: useSwiftUI)
          navigationController?.pushViewController(screen, animated: true)
        }
      } catch {
        guard connectGeneration == generation else { return }
        let message =
          (error as? KithwireError)?.code == KithwireError.unauthorized.code
          ? "This demo session is no longer valid. Refresh the demo credentials and sign in again."
          : error.localizedDescription
        setStatus(message, isError: true)
      }
    }
  }
  private func makeChannelListScreen(
    client: KithwireChatClient, theme: KithwireTheme, useSwiftUI: Bool
  ) -> UIViewController {
    let onSelect: (ChannelSummary) -> Void = { [weak self] summary in
      guard let self else { return }
      let screen = self.makeChannelScreen(
        client: client, channelId: summary.id, theme: theme, useSwiftUI: useSwiftUI)
      self.navigationController?.pushViewController(screen, animated: true)
    }
    if useSwiftUI {
      let listView = KithwireChannelListView(
        client: client, theme: theme, onSelectChannel: onSelect)
      let host = UIHostingController(rootView: listView)
      host.title = "Channels"
      host.view.backgroundColor = theme.palette.background
      return host
    }
    let controller = KithwireChannelListViewController(client: client, onSelectChannel: onSelect)
    controller.theme = theme
    return controller
  }
  private func makeChannelScreen(
    client: KithwireChatClient, channelId: String, theme: KithwireTheme, useSwiftUI: Bool
  ) -> UIViewController {
    let cards = CardRegistry()
    if useSwiftUI {
      let channelView = KithwireChannelView(
        client: client, channelId: channelId, theme: theme, cards: cards)
      let host = UIHostingController(rootView: channelView)
      host.navigationItem.largeTitleDisplayMode = .never
      host.view.backgroundColor = theme.palette.background
      return host
    }
    let controller = KithwireChannelViewController(
      client: client, channelId: channelId, cards: cards)
    controller.theme = theme
    return controller
  }
  private func setStatus(_ text: String?, connecting: Bool = false, isError: Bool = false) {
    hasError = isError
    status.text = text
    let palette = KithwireTheme.standard(appearance: resolvedAppearance).palette
    status.textColor = isError ? palette.error : palette.textMuted
    if connecting {
      progress.startAnimating()
    } else {
      progress.stopAnimating()
    }
    let visible = connecting || !(text ?? "").isEmpty
    statusRow.isHidden = !visible
    if isError, let text, !text.isEmpty {
      UIAccessibility.post(notification: .announcement, argument: text)
    }
  }
  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    if appearance == .system,
      previous?.userInterfaceStyle != traitCollection.userInterfaceStyle
    {
      applyPalette()
    }
  }
  private func applyPalette() {
    // The status bar, navigation bar and SwiftUI safe areas inherit from the
    // navigation controller, outside the chat's own view hierarchy.
    let style: UIUserInterfaceStyle =
      appearance == .system ? .unspecified : appearance == .dark ? .dark : .light
    if let navigationController, navigationController.overrideUserInterfaceStyle != style {
      navigationController.overrideUserInterfaceStyle = style
      navigationController.setNeedsStatusBarAppearanceUpdate()
    }
    navigationItem.rightBarButtonItem?.title = "Appearance: " + appearance.rawValue.capitalized
    let palette = KithwireTheme.standard(appearance: resolvedAppearance).palette
    view.backgroundColor = palette.background
    view.tintColor = palette.primary
    navigationController?.navigationBar.tintColor = palette.primary
    progress.color = palette.primary
    status.textColor = hasError ? palette.error : palette.textMuted
  }

}
