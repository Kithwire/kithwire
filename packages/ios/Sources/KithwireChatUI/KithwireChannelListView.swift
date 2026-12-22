#if canImport(UIKit)
  import SwiftUI
  import UIKit
  import KithwireChat

  /// SwiftUI channel list view backed by `KithwireChannelListStore`.
  public struct KithwireChannelListView: View {
    private enum StoreSource {
      case external(KithwireChannelListStore)
      case client(KithwireChatClient, status: String?, type: String?, limit: Int?)
    }

    private struct StoreKey: Hashable {
      let clientId: ObjectIdentifier
      let status: String?
      let type: String?
      let limit: Int?
    }

    private let source: StoreSource
    public var theme: KithwireTheme
    public var strings: KithwireStringSet
    public var onSelectChannel: (ChannelSummary) -> Void

    public init(
      store: KithwireChannelListStore,
      theme: KithwireTheme = .standard(appearance: .system),
      strings: KithwireStringSet = .init(),
      onSelectChannel: @escaping (ChannelSummary) -> Void
    ) {
      self.source = .external(store)
      self.theme = theme
      self.strings = strings
      self.onSelectChannel = onSelectChannel
    }

    public init(
      client: KithwireChatClient,
      status: String? = nil,
      type: String? = nil,
      limit: Int? = nil,
      theme: KithwireTheme = .standard(appearance: .system),
      strings: KithwireStringSet = .init(),
      onSelectChannel: @escaping (ChannelSummary) -> Void
    ) {
      self.source = .client(client, status: status, type: type, limit: limit)
      self.theme = theme
      self.strings = strings
      self.onSelectChannel = onSelectChannel
    }

    public var body: some View {
      switch source {
      case .external(let store):
        KithwireChannelListContentView(
          store: store, theme: theme, strings: strings, onSelectChannel: onSelectChannel)
      case .client(let client, let status, let type, let limit):
        KithwireManagedChannelListView(
          client: client, status: status, type: type, limit: limit, theme: theme,
          strings: strings, onSelectChannel: onSelectChannel
        )
        .id(
          StoreKey(
            clientId: ObjectIdentifier(client),
            status: status,
            type: type,
            limit: limit))
      }
    }
  }

  @MainActor
  private struct KithwireManagedChannelListView: View {
    @StateObject private var store: KithwireChannelListStore
    let theme: KithwireTheme
    let strings: KithwireStringSet
    let onSelectChannel: (ChannelSummary) -> Void

    init(
      client: KithwireChatClient, status: String?, type: String?, limit: Int?,
      theme: KithwireTheme, strings: KithwireStringSet,
      onSelectChannel: @escaping (ChannelSummary) -> Void
    ) {
      _store = StateObject(
        wrappedValue: MainActor.assumeIsolated {
          KithwireChannelListStore(
            client: client, status: status, type: type, limit: limit)
        })
      self.theme = theme
      self.strings = strings
      self.onSelectChannel = onSelectChannel
    }

    var body: some View {
      KithwireChannelListContentView(
        store: store, theme: theme, strings: strings, onSelectChannel: onSelectChannel)
    }
  }

  @MainActor
  private struct KithwireChannelListContentView: View {
    @Environment(\.colorScheme) private var colorScheme
    @ObservedObject var store: KithwireChannelListStore
    let theme: KithwireTheme
    let strings: KithwireStringSet
    let onSelectChannel: (ChannelSummary) -> Void

    private func color(_ uiColor: UIColor) -> Color {
      if theme.appearance == .system {
        let traits = UITraitCollection(
          userInterfaceStyle: colorScheme == .dark ? .dark : .light)
        return Color(uiColor: uiColor.resolvedColor(with: traits))
      }
      return Color(uiColor: uiColor)
    }

    var body: some View {
      let palette = theme.palette
      let unauthorized = store.client.connectionState == .unauthorized
      ZStack {
        color(palette.background).ignoresSafeArea()
        if !unauthorized && store.isLoading && store.channels.isEmpty {
          ProgressView()
            .tint(color(palette.primary))
            .accessibilityLabel(strings.loading)
        } else if unauthorized && store.channels.isEmpty {
          Text(strings.sessionEnded)
            .font(.body)
            .foregroundColor(color(palette.textMuted))
            .multilineTextAlignment(.center)
            .padding(theme.spacing.xl)
        } else if let error = store.error, store.channels.isEmpty {
          VStack(spacing: theme.spacing.md) {
            Text(error.localizedDescription)
              .font(.body)
              .foregroundColor(color(palette.error))
              .multilineTextAlignment(.center)
            Button {
              Task { await store.retry() }
            } label: {
              Text(strings.retry)
                .font(.body.weight(.semibold))
                .foregroundColor(color(palette.actionText))
                .padding(.horizontal, theme.spacing.lg)
                .padding(.vertical, theme.spacing.sm)
                .frame(minHeight: 44)
                .background(color(palette.action))
                .clipShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("kithwire.channelList.retry")
          }
          .padding(theme.spacing.xl)
        } else if store.channels.isEmpty {
          Text(strings.emptyChannels)
            .font(.body)
            .foregroundColor(color(palette.textMuted))
            .multilineTextAlignment(.center)
            .padding(theme.spacing.xl)
            .accessibilityIdentifier("kithwire.channelList.empty")
        } else {
          VStack(spacing: 0) {
            if let error = store.error {
              HStack(spacing: theme.spacing.sm) {
                Text(error.localizedDescription)
                  .font(.caption)
                  .foregroundColor(color(palette.error))
                  .frame(maxWidth: .infinity, alignment: .leading)
                Button(strings.retry) {
                  Task { await store.retry() }
                }
                .font(.caption.weight(.semibold))
                .foregroundColor(color(palette.primary))
                .frame(minHeight: 44)
              }
              .padding(.horizontal, theme.spacing.lg)
              .padding(.vertical, theme.spacing.sm)
              .background(color(palette.surface))
            }
            List {
              ForEach(store.channels) { channel in
                Button {
                  onSelectChannel(channel)
                } label: {
                  KithwireChannelListRowView(
                    channel: channel,
                    currentUserId: store.client.currentUserId,
                    theme: theme,
                    strings: strings,
                    colorScheme: colorScheme)
                }
                .buttonStyle(.plain)
                .listRowBackground(color(palette.background))
                .listRowSeparatorTint(color(palette.border))
                .listRowInsets(
                  EdgeInsets(
                    top: theme.spacing.md, leading: theme.spacing.lg,
                    bottom: theme.spacing.md, trailing: theme.spacing.lg)
                )
                .accessibilityIdentifier("kithwire.channel.\(channel.id)")
                .onAppear {
                  if channel.id == store.channels.last?.id && store.hasMore
                    && !store.isLoading && !store.isLoadingMore && store.error == nil
                  {
                    Task { await store.loadMore() }
                  }
                }
              }
              if store.isLoadingMore {
                HStack {
                  Spacer()
                  ProgressView().tint(color(palette.primary))
                  Spacer()
                }
                .listRowBackground(color(palette.background))
                .listRowSeparator(.hidden)
              } else if store.error != nil && store.hasMore {
                HStack {
                  Spacer()
                  Button {
                    Task { await store.retry() }
                  } label: {
                    Text(strings.retry)
                      .font(.body.weight(.semibold))
                      .foregroundColor(color(palette.actionText))
                      .padding(.horizontal, theme.spacing.lg)
                      .padding(.vertical, theme.spacing.sm)
                      .frame(minHeight: 44)
                      .background(color(palette.action))
                      .clipShape(Capsule())
                  }
                  .buttonStyle(.plain)
                  .accessibilityIdentifier("kithwire.channelList.footerRetry")
                  Spacer()
                }
                .listRowBackground(color(palette.background))
                .listRowSeparator(.hidden)
              }
            }
            .listStyle(.plain)
            .modifier(KithwireHiddenListBackground())
            .refreshable {
              await store.refresh()
            }
            .accessibilityIdentifier("kithwire.channelList")
          }
        }
      }
    }
  }

  private struct KithwireHiddenListBackground: ViewModifier {
    func body(content: Content) -> some View {
      if #available(iOS 16.0, *) {
        content.scrollContentBackground(.hidden)
      } else {
        content
      }
    }
  }

  @MainActor
  private struct KithwireChannelListRowView: View {
    let channel: ChannelSummary
    let currentUserId: String
    let theme: KithwireTheme
    let strings: KithwireStringSet
    let colorScheme: ColorScheme

    private func color(_ uiColor: UIColor) -> Color {
      if theme.appearance == .system {
        let traits = UITraitCollection(
          userInterfaceStyle: colorScheme == .dark ? .dark : .light)
        return Color(uiColor: uiColor.resolvedColor(with: traits))
      }
      return Color(uiColor: uiColor)
    }

    var body: some View {
      let palette = theme.palette
      let title = KithwireChannelListFormatting.displayTitle(
        for: channel, currentUserId: currentUserId, strings: strings)
      let avatar = KithwireChannelListFormatting.avatarInfo(
        for: channel, currentUserId: currentUserId, title: title)
      let preview = KithwireChannelListFormatting.previewText(
        for: channel, currentUserId: currentUserId, strings: strings)
      let time = KithwireChannelListFormatting.formattedTimestamp(channel.lastActivityAt)
      let badge = KithwireChannelListFormatting.unreadBadgeText(for: channel)
      let a11yLabel = KithwireChannelListFormatting.accessibilityLabel(
        for: channel, currentUserId: currentUserId, strings: strings)

      HStack(alignment: .center, spacing: theme.spacing.md) {
        avatarView(avatar: avatar, palette: palette)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: theme.spacing.xs) {
          HStack(alignment: .firstTextBaseline, spacing: theme.spacing.sm) {
            Text(title)
              .font(.headline)
              .foregroundColor(color(palette.text))
              .lineLimit(1)
              .frame(maxWidth: .infinity, alignment: .leading)
            if !time.isEmpty {
              Text(time)
                .font(.caption)
                .foregroundColor(color(palette.textMuted))
                .lineLimit(1)
            }
          }
          HStack(alignment: .center, spacing: theme.spacing.sm) {
            Text(preview)
              .font(.subheadline)
              .foregroundColor(
                color(
                  (channel.unreadCount > 0 || channel.unreadCountCapped)
                    ? palette.text : palette.textMuted)
              )
              .lineLimit(1)
              .frame(maxWidth: .infinity, alignment: .leading)
            if let badge {
              Text(badge)
                .font(.caption.weight(.semibold))
                .foregroundColor(color(palette.bubbleOutgoingText))
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .frame(minWidth: 22, minHeight: 22)
                .background(color(palette.bubbleOutgoing))
                .clipShape(Capsule())
            }
          }
        }
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(a11yLabel)
    }

    @ViewBuilder
    private func avatarView(
      avatar: (initials: String, imageURL: URL?, isAgent: Bool),
      palette: KithwireTheme.Palette
    ) -> some View {
      let bg = color(avatar.isAgent ? palette.text : palette.bubbleIncoming)
      let fg = color(avatar.isAgent ? palette.surface : palette.primary)
      let fallback = ZStack {
        Circle().fill(bg)
        Text(avatar.initials)
          .font(.system(size: 16, weight: .semibold))
          .foregroundColor(fg)
      }
      if let url = avatar.imageURL {
        AsyncImage(url: url) { phase in
          if case .success(let image) = phase {
            image.resizable().scaledToFill()
          } else {
            fallback
          }
        }
        .frame(width: 44, height: 44)
        .clipShape(Circle())
      } else {
        fallback.frame(width: 44, height: 44)
      }
    }
  }
#endif
