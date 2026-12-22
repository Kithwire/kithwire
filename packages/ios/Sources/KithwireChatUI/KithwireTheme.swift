#if canImport(UIKit)
  import UIKit
  import KithwireChat
  public struct KithwireTheme: Equatable {
    public struct Palette: Equatable {
      public var primary, background, surface, text, textMuted, border, controlBorder,
        bubbleIncoming, bubbleOutgoing, bubbleOutgoingText, action, actionText,
        error, success, warning, focus: UIColor
    }
    public struct Spacing: Equatable {
      public var xs: CGFloat
      public var sm: CGFloat
      public var md: CGFloat
      public var card: CGFloat
      public var lg: CGFloat
      public var xl: CGFloat
      public var groupIn: CGFloat
      public var groupBetween: CGFloat
      public init(
        xs: CGFloat, sm: CGFloat, md: CGFloat, card: CGFloat,
        lg: CGFloat, xl: CGFloat, groupIn: CGFloat, groupBetween: CGFloat
      ) {
        self.xs = xs
        self.sm = sm
        self.md = md
        self.card = card
        self.lg = lg
        self.xl = xl
        self.groupIn = groupIn
        self.groupBetween = groupBetween
      }
      public init() { self = .standard }
    }
    public struct Radius: Equatable {
      public var sm: CGFloat
      public var md: CGFloat
      public var control: CGFloat
      public var card: CGFloat
      public var bubble: CGFloat
      public var pill: CGFloat
      public init(
        sm: CGFloat, md: CGFloat, control: CGFloat, card: CGFloat,
        bubble: CGFloat, pill: CGFloat
      ) {
        self.sm = sm
        self.md = md
        self.control = control
        self.card = card
        self.bubble = bubble
        self.pill = pill
      }
      public init() { self = .standard }
    }
    public var palette: Palette
    public var spacing = Spacing.standard
    public var radius = Radius.standard
    /// Declared appearance mode; `.system` lets UIKit propagate trait changes automatically.
    public var appearance: KithwireAppearance?
    public var bodyFont = UIFont.preferredFont(forTextStyle: .body)
    public var captionFont = UIFont.preferredFont(forTextStyle: .caption1)
    public var titleFont = UIFont.preferredFont(forTextStyle: .headline)
    /// Standard theme matching `traitCollection`'s light/dark appearance.
    /// Prefer `.standard(appearance: .system)` to follow system appearance dynamically.
    public static func standard(for traitCollection: UITraitCollection) -> KithwireTheme {
      standard(appearance: traitCollection.userInterfaceStyle == .dark ? .dark : .light)
    }
  }
  public struct KithwireStringSet {
    public var activityComplete: (Int) -> String = { count in
      String.localizedStringWithFormat(
        count == 1 ? "%d step completed" : "%d steps completed", count)
    }
    public var placeholder = "Message", send = "Send", empty = "No messages yet",
      sessionEnded = "Session ended. Sign in again.",
      loading = "Loading…", reconnecting = "Reconnecting…", failed = "Failed · tap to retry",
      sent = "Sent", pending = "Sending…", read = "Read", typing = "is typing…", reply = "Reply",
      edit = "Edit", delete = "Delete", cancel = "Cancel", attach = "Attach",
      newMessages = "New messages ↓", reasoning = "Reasoning", activity = "Activity",
      agent = "Agent", retry = "Retry", tryAgain = "Choose an action to try again.",
      imagePreview = "Image preview", previewUnavailable = "Preview unavailable",
      openFile = "Open file", playVideo = "Play video", link = "Link", openLink = "Open link",
      invalidLink = "This link is unavailable.", actionRequired = "Action required",
      unsupportedCard = "Card", answered = "Answered", noActions = "No actions available",
      conversation = "Conversation", dismiss = "Dismiss", working = "Working…",
      uploading = "Uploading", channel = "Channel", channels = "Channels",
      emptyChannels = "No channels yet", unread = "unread", you = "You",
      collapsed = "Collapsed", expanded = "Expanded", attachment = "Attachment",
      deleted = "Message deleted", edited = "Edited", photos = "Photos", files = "Files"
    public init() {}
    var signature: [String] {
      [
        placeholder, send, empty, sessionEnded, loading, reconnecting, failed, sent, pending, read,
        typing,
        reply, edit, delete, cancel, attach, newMessages, reasoning, activity, agent, retry,
        tryAgain, imagePreview, previewUnavailable, openFile, playVideo, link, openLink,
        invalidLink, actionRequired, unsupportedCard, answered, noActions, conversation, dismiss,
        working, uploading, channel, channels, emptyChannels, unread, you, collapsed, expanded,
        attachment, deleted, edited, photos, files, activityComplete(1), activityComplete(2),
      ]
    }
  }
  public struct KithwireIconSet: Equatable {
    public var attach = "paperclip", send = "arrow.up.circle.fill", down = "arrow.down"
    public init() {}
  }
  @MainActor public protocol CardRenderer {
    func render(message: Message, onAction: @escaping (String, JSONObject) -> Void) -> UIView
  }
  @MainActor public final class CardRegistry {
    private var renderers: [String: CardRenderer] = [:]
    public init() {}
    public func register(_ type: String, renderer: CardRenderer) { renderers[type] = renderer }
    public subscript(_ type: String) -> CardRenderer? { renderers[type] }
  }
  @MainActor public enum KithwireChat {
    public private(set) static var client: KithwireChatClient?
    public static var currentUserId: String { client?.currentUserId ?? "" }
    public static func configure(
      baseURL: URL, tokenProvider: @escaping () async throws -> String,
      options: ChatClientOptions = .init(), storage: CacheStorage? = nil,
      session: URLSession = .shared
    ) -> KithwireChatClient {
      let value = KithwireChatClient(
        baseURL: baseURL, options: options, storage: storage, session: session,
        tokenProvider: tokenProvider)
      client = value
      return value
    }
  }
#endif
