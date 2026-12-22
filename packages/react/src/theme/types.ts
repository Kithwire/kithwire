/**
 * Inline CSS custom properties accepted by `KithwireChatProvider`'s `theme` prop.
 * Named keys mirror every `--color-kithwire-*` token emitted by `styles.css`;
 * any other custom property is also accepted.
 */
export interface WebTheme {
  "--color-kithwire-bg"?: string;
  "--color-kithwire-surface"?: string;
  "--color-kithwire-bubble-incoming"?: string;
  "--color-kithwire-text"?: string;
  "--color-kithwire-text-muted"?: string;
  "--color-kithwire-border"?: string;
  "--color-kithwire-control-border"?: string;
  "--color-kithwire-success"?: string;
  "--color-kithwire-warning"?: string;
  "--color-kithwire-error"?: string;
  "--color-kithwire-focus"?: string;
  "--color-kithwire-primary"?: string;
  "--color-kithwire-bubble-outgoing"?: string;
  "--color-kithwire-bubble-outgoing-text"?: string;
  "--color-kithwire-action"?: string;
  "--color-kithwire-action-text"?: string;
  "--color-kithwire-brand"?: string;
  "--font-kithwire-ui"?: string;
  "--font-kithwire-mono"?: string;
  "--font-size-kithwire-small"?: string;
  "--font-size-kithwire-medium"?: string;
  "--font-size-kithwire-body"?: string;
  "--font-size-kithwire-title"?: string;
  "--line-height-kithwire-small"?: string;
  "--line-height-kithwire-medium"?: string;
  "--line-height-kithwire-body"?: string;
  "--line-height-kithwire-title"?: string;
  "--font-weight-kithwire-regular"?: string;
  "--font-weight-kithwire-medium"?: string;
  "--font-weight-kithwire-semibold"?: string;
  "--space-kithwire-xs"?: string;
  "--space-kithwire-sm"?: string;
  "--space-kithwire-md"?: string;
  "--space-kithwire-card"?: string;
  "--space-kithwire-lg"?: string;
  "--space-kithwire-xl"?: string;
  "--space-kithwire-group-in"?: string;
  "--space-kithwire-group-between"?: string;
  "--radius-kithwire-sm"?: string;
  "--radius-kithwire-md"?: string;
  "--radius-kithwire-control"?: string;
  "--radius-kithwire-card"?: string;
  "--radius-kithwire-bubble"?: string;
  "--radius-kithwire-pill"?: string;
  "--z-kithwire-sticky"?: string;
  "--z-kithwire-dropdown"?: string;
  "--z-kithwire-popover"?: string;
  "--z-kithwire-modal"?: string;
  "--z-kithwire-toast"?: string;
  [key: `--${string}`]: string | undefined;
}
