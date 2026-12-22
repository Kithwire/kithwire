// Generated from docs/design/theme-source.json; run pnpm design:generate.
#if canImport(UIKit)
  import UIKit

  public enum KithwireAppearance { case light, dark, system }

  extension KithwireTheme.Spacing {
    /// Standard spacing values from docs/design/theme-source.json.
    public static let standard = KithwireTheme.Spacing(
      xs: 4, sm: 8, md: 12, card: 16, lg: 16, xl: 24,
      groupIn: 4, groupBetween: 16)
  }

  extension KithwireTheme.Radius {
    /// Standard radius values from docs/design/theme-source.json.
    public static let standard = KithwireTheme.Radius(
      sm: 6, md: 8, control: 12, card: 24, bubble: 24,
      pill: 24)
  }

  extension KithwireTheme {
    /// The Standard theme for an appearance.
    public static func standard(appearance: KithwireAppearance = .light) -> KithwireTheme {
      func color(_ hex: UInt32) -> UIColor {
        UIColor(
          red: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255,
          blue: CGFloat(hex & 255) / 255, alpha: 1)
      }
      func dynamic(_ light: UInt32, _ dark: UInt32) -> UIColor {
        UIColor { traits in traits.userInterfaceStyle == .dark ? color(dark) : color(light) }
      }
      switch appearance {
      case .light:
        return KithwireTheme(
          palette: .init(
            primary: color(0x4935B0),
            background: color(0xFFFFFF),
            surface: color(0xFFFFFF),
            text: color(0x18181D),
            textMuted: color(0x595969),
            border: color(0xE4E4EC),
            controlBorder: color(0x777786),
            bubbleIncoming: color(0xF1F1F2),
            bubbleOutgoing: color(0x6955E5),
            bubbleOutgoingText: color(0xFFFFFF),
            action: color(0x18181D),
            actionText: color(0xFFFFFF),
            error: color(0xBF2545),
            success: color(0x086A50),
            warning: color(0x914900),
            focus: color(0x6446CC)),
          spacing: .standard,
          radius: .standard,
          appearance: .light)
      case .dark:
        return KithwireTheme(
          palette: .init(
            primary: color(0xBCAFFF),
            background: color(0x1B1B22),
            surface: color(0x1B1B22),
            text: color(0xF6F5FB),
            textMuted: color(0xB4B3C3),
            border: color(0x33333D),
            controlBorder: color(0x8F8E9F),
            bubbleIncoming: color(0x28282F),
            bubbleOutgoing: color(0xA595FF),
            bubbleOutgoingText: color(0x1C123D),
            action: color(0xF6F5FB),
            actionText: color(0x1B1B22),
            error: color(0xFF98AC),
            success: color(0x58DCB6),
            warning: color(0xF7BD66),
            focus: color(0xB4A5FF)),
          spacing: .standard,
          radius: .standard,
          appearance: .dark)
      case .system:
        return KithwireTheme(
          palette: .init(
            primary: dynamic(0x4935B0, 0xBCAFFF),
            background: dynamic(0xFFFFFF, 0x1B1B22),
            surface: dynamic(0xFFFFFF, 0x1B1B22),
            text: dynamic(0x18181D, 0xF6F5FB),
            textMuted: dynamic(0x595969, 0xB4B3C3),
            border: dynamic(0xE4E4EC, 0x33333D),
            controlBorder: dynamic(0x777786, 0x8F8E9F),
            bubbleIncoming: dynamic(0xF1F1F2, 0x28282F),
            bubbleOutgoing: dynamic(0x6955E5, 0xA595FF),
            bubbleOutgoingText: dynamic(0xFFFFFF, 0x1C123D),
            action: dynamic(0x18181D, 0xF6F5FB),
            actionText: dynamic(0xFFFFFF, 0x1B1B22),
            error: dynamic(0xBF2545, 0xFF98AC),
            success: dynamic(0x086A50, 0x58DCB6),
            warning: dynamic(0x914900, 0xF7BD66),
            focus: dynamic(0x6446CC, 0xB4A5FF)),
          spacing: .standard,
          radius: .standard,
          appearance: .system)
      }
    }
  }
#endif
