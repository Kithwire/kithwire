import React from "react";
import { Image } from "react-native";
import { useTheme } from "../../providers/ThemeProvider";
import { iconAssets } from "./assets";

export function KithwireIcon({
  name,
  color,
  size = 20,
}: {
  name: keyof typeof iconAssets;
  color?: string;
  size?: number;
}) {
  const theme = useTheme();
  return (
    <Image
      source={{ uri: iconAssets[name] }}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{
        width: size,
        height: size,
        tintColor: color ?? theme.palette.textMuted,
      }}
    />
  );
}
