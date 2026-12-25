# Standard theme

The Standard theme supplies the default colors, typography, and dimensions of Kithwire chat and the Console. A host app can [customize chat](#sdk-usage) without a change to the components or their layout.

## Source and generation

Edit only [`theme-source.json`](theme-source.json), which uses the DTCG format. `pnpm design:generate` (`scripts/design/generate-theme.mjs`) resolves it into [`theme-palettes.json`](theme-palettes.json) and writes the tokens for each target. Never edit these outputs by hand:

| Output | Path |
| --- | --- |
| Web SDK tokens | `packages/react/src/theme/standard.ts`, `packages/react/src/styles/theme.css` |
| Kithwire Console tokens | `packages/console/src/app/tokens.css` |
| React Native SDK | `packages/react-native/src/theme/standard.ts` |
| UIKit / SwiftUI | `packages/ios/Sources/KithwireChatUI/StandardTheme.swift` |
| Android Views / Compose | `packages/android/chat-ui/src/main/res/values/styles.xml`, `values/attrs.xml`, `values/dimens.xml`, `values-night/styles.xml` |

In CI, `pnpm design:check` fails in each of these cases:

- An output or the [contrast results](contrast-results.md) file is out of date.
- A declared color pair, as rendered, is below WCAG 2.2 AA.
- The code of an SDK component draws undeclared translucency (see [Accessibility](#accessibility)).

## Components and typography

The Console builds its interactive controls on the Base UI primitives in `@base-ui/react`. Shared components in `packages/console/src/components/ui` add the Tailwind styles and the Kithwire tokens, and the shadcn configuration uses the Base Nova style. Use these controls again for new screens. Feature components own the permission checks, the API queries, and sensitive actions, such as a credential reveal or a message read.

The React SDK uses Base UI for menus and dialogs. React Native, UIKit, and Android use the controls of their platform. The SDKs use platform fonts by default. The Console and the web example bundle Inter, and the Console also uses JetBrains Mono for identifiers and code.

## Palette

Chat has a white or charcoal background, neutral incoming messages, and violet replies. The send button uses the reply color. Primary card buttons have their own color pair, so a new reply color does not change them. The Console keeps its own canvas, secondary, and primary colors.

Bubbles have four equal corners. The default radius of bubbles, cards, and pill controls is 24 logical units, and you can change each one separately. A thin border separates a card from the conversation. The composer has a stronger outline, which keeps the input visible in light and dark modes.

| Role | Light | Dark | Used for |
| --- | --- | --- | --- |
| canvas | `#FFFFFF` | `#1B1B22` | Conversation background |
| surface | `#FFFFFF` | `#1B1B22` | Cards, header, composer, menus, dialogs |
| incoming | `#F1F1F2` | `#28282F` | Other people's bubbles, filled fields, secondary, pending and inactive actions |
| text | `#18181D` | `#F6F5FB` | Body text |
| muted | `#595969` | `#B4B3C3` | Timestamps, receipts, captions, Agent badge, pending and inactive actions |
| border | `#E4E4EC` | `#33333D` | Decorative dividers and card outlines (never the only edge of a control) |
| controlBorder | `#777786` | `#8F8E9F` | Edge of every control that needs a visible boundary |
| success | `#086A50` | `#58DCB6` | Success text, completed activity, answered cards |
| warning | `#914900` | `#F7BD66` | Connection banner during reconnect or offline state |
| error | `#BF2545` | `#FF98AC` | Error text |
| focus (accent) | `#6446CC` | `#B4A5FF` | Focus ring outside the control |
| primary | `#4935B0` | `#BCAFFF` | Links, interactive text and icons |
| outgoing | `#6955E5` | `#A595FF` | Own bubbles and send control |
| onOutgoing | `#FFFFFF` | `#1C123D` | Text, links and icons on outgoing |
| action | `#18181D` | `#F6F5FB` | Primary card button |
| onAction | `#FFFFFF` | `#1B1B22` | Primary card button label |
| brand | `#6955E5` | `#A595FF` | Decorative anchor for hosts, never text (web `--color-kithwire-brand` and React Native `palette.brand`) |

React Native and UIKit name the equivalent roles `background`, `textMuted`, `bubbleIncoming`, `bubbleOutgoing`, `bubbleOutgoingText`, `action`, and `actionText`. Android attributes add the prefix `kithwire_`. For all CSS variables, see [WebTheme](../../packages/react/src/theme/types.ts).

## Accessibility

The [contrast results](contrast-results.md) cover 59 pairs in each appearance, for the chat SDKs and the Console:

- Text must reach 4.5:1 on its background. This includes `onOutgoing` on `outgoing` and `onAction` on `action`.
- Keyboard focus rings and necessary control boundaries must reach 3:1 against the area around them.
- React Native draws a pressed card action at 85% opacity. The checks first composite the labels and the primary button boundary over the card, then measure the contrast.

**Borders.** The decorative `border` divides the header from the conversation, and outlines cards, reasoning, and activity panels. A control that needs a visible edge uses `controlBorder` (3:1).

| Control | Web | React Native | UIKit | Android |
| --- | --- | --- | --- | --- |
| Composer field | yes | yes | yes | yes |
| Pending and inactive card actions | yes | yes | yes | yes |
| Scroll-to-bottom / unread / jump button | yes | none (no such control) | yes ("New messages") | yes ("New messages") |
| Link preview cards | yes | yes | yes | yes |
| Attachment rows and file buttons | yes | yes | yes | yes |
| Dialog close, retry preview | yes | retry preview | — | Retry, Dismiss, Back, Open, Share |

The fill of a send button or a primary card button shows its boundary. Enabled secondary actions have a neutral fill and a high-contrast label. Pending and inactive actions keep a visible outline.

A suggested reply is a `primary` label and outline on the background, with no fill, so that it does not look like a message.

**No translucent text or control edges.** `pnpm design:check` scans the component code of every SDK (`packages/react/src`, `packages/react-native/src`, `packages/ios/Sources`, `packages/android/chat-ui/src/main`). It looks for `opacity` below 1, alpha colors, `withAlphaComponent`, `alpha`, and `setAlpha`. The check fails unless each match is a measured composited pair or a declared decorative exception. The exceptions are shadows, the modal scrim, the caret blink, and the invisible focus guard.

A pending ("Sending…") or inactive card action has opaque `muted` text on `incoming`, with `controlBorder`. A disabled send control has a `muted` icon on `incoming`.

**Focus.** On the web, every interactive control draws a 3px `focus` outline under `:focus-visible`. On Android, the controls that the SDK draws show a 2dp `kithwire_focus` ring for keyboard or D-pad focus. UIKit uses the system focus ring (iOS 15+ with a hardware keyboard). React Native uses the focus indicator of the platform.

**Links and selection (web).** Links in bubbles have an underline. Their color is `primary` in other people's bubbles and `onOutgoing` in your own. Selected text uses an opaque checked pair: `onOutgoing` on `outgoing` in other people's bubbles, and `text` on `surface` in your own.

The script computes each ratio from the token values. You must still examine the rendered output, all interaction states, and the behavior with a screen reader.

## SDK usage

### React

This light theme changes the replies, primary card buttons, typography, and corners. Always set a fill together with its foreground. If your app follows the device appearance, check both appearances.

```tsx
import "@kithwire/chat-react/styles.css";

const overrides = {
  "--color-kithwire-bubble-outgoing": "#006553",
  "--color-kithwire-bubble-outgoing-text": "#FFFFFF",
  "--color-kithwire-action": "#81394A",
  "--color-kithwire-action-text": "#FFFFFF",
  "--color-kithwire-primary": "#006553",
  "--font-kithwire-ui": '"Liberation Sans", sans-serif',
  "--radius-kithwire-bubble": "8px",
  "--radius-kithwire-card": "10px",
  "--radius-kithwire-pill": "8px",
};

<KithwireChatProvider client={client} userId={userId}
  appearance="light" theme={overrides}>
  {children}
</KithwireChatProvider>
```

The stylesheet `@kithwire/chat-react/styles.css` is mandatory. It carries the tokens, and the component rules have no fallback colors.

The `appearance` prop selects the palette:

- **Not set:** The provider root sets nothing and inherits the `--color-kithwire-*` values of the host. On `:root`, these default to the light palette, so overrides at the root continue to work.
- **`appearance="light"` or `appearance="dark"`:** The provider root sets `data-kithwire-appearance`, which applies that palette.
- **`"system"`:** The palette follows `prefers-color-scheme` from the operating system.

For a standalone component, set `data-kithwire-appearance` on its container, or pass `createStandardTheme({ appearance: "dark", overrides })` inline. `StandardThemes.light` and `StandardThemes.dark` hold the token maps, and `ThemeAppearance` is their key type. Inline overrides have priority.

### React Native

```tsx
const theme = createStandardTheme({
  appearance: "light",
  overrides: {
    palette: {
      bubbleOutgoing: "#006553",
      bubbleOutgoingText: "#FFFFFF",
      action: "#81394A",
      actionText: "#FFFFFF",
      primary: "#006553",
    },
    radius: { bubble: 8, card: 10, pill: 8 },
  },
});

<KithwireChatProvider client={client} userId={userId} theme={theme}>
  {children}
</KithwireChatProvider>
```

If a custom palette does not set `action` and `actionText`, the SDK uses `text` for the button fill and `surface` for its label.

`appearance` defaults to `"light"`, and `"system"` follows the color scheme of the device. An explicit `theme` has priority. The two themes are `StandardThemes.light` and `StandardThemes.dark`.

### UIKit and SwiftUI

```swift
var theme = KithwireTheme.standard(appearance: .light)
theme.palette.action = .black
theme.palette.actionText = .white
theme.radius.bubble = 8
screen.theme = theme
KithwireChannelView(client: client, channelId: id, theme: .standard(appearance: .light))
```

Three calls return a theme:

- `KithwireTheme.standard()` returns the light theme.
- `KithwireTheme.standard(appearance: .system)` returns dynamic `UIColor` values, which follow the device appearance automatically.
- `KithwireTheme.standard(for:)` resolves a static palette for one trait collection.

### Android Views and Compose

Set the activity theme before you inflate the channel. Inherit from `Theme.Kithwire.Light`, `Theme.Kithwire.Dark`, or `Theme.Kithwire.DayNight`. Compose wraps the same themed views.

```xml
<style name="Theme.Example.Chat" parent="Theme.Kithwire.Light">
    <item name="kithwire_bubbleOutgoing">#006553</item>
    <item name="kithwire_bubbleOutgoingText">#FFFFFF</item>
    <item name="kithwire_action">#81394A</item>
    <item name="kithwire_actionText">#FFFFFF</item>
</style>
```

To change the corners, override the dimensions `kithwire_radius_bubble`, `kithwire_radius_card`, and `kithwire_radius_pill` in the resources of your app.

### Sample apps

Every sample app has an Appearance control (System/Auto, Light, Dark):

- **Web:** in the sidebar. The component review (`/visual-review`) also has toggles for Dark mode and Large text.
- **React Native:** a toggle.
- **iOS:** the Appearance menu, or the launch argument `-KithwireAppearance light|dark|system`.
- **Android:** the appearance button, or the `appearance` intent extra.

## Validation

`pnpm design:check` makes sure that the generated tokens match the source and that every rendered pair meets WCAG 2.2 AA. It also examines the SDK component code for translucency.

Two scripts do the visual checks in a browser:

- `scripts/visual/theme-review.js` tests the component review in light, dark, and enlarged layouts. It checks action colors, opaque pending actions, focus rings in dialogs, and overflow. It also checks card states (pending, success, error, retry), focus traps, and reduced motion.
- `scripts/visual/theme-conversation.js` tests both appearances in a live conversation at 320, 390, and 1160px. The operating system uses the opposite color scheme during the test.

### Web design alignment

Web cards use 16px body text with a 24px line height, 16px padding, and full-width actions in a stack. `MessageInput` and the sample composer share the same CSS. The field has a 24px default radius, a visible outline, and a maximum height of 132px. The send button is 48px wide. Component selectors have zero specificity, so host CSS can override them.

If you build your own composer on the hooks, add these classes to your elements:

- `kithwire-composer` on the container
- `kithwire-composer-input` on the textarea
- `kithwire-composer-send` or `kithwire-composer-attach` on your buttons

The classes control only the appearance. Your app keeps its own event handlers and accessible labels.
