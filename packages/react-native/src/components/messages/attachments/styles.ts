import { StyleSheet } from "react-native";

export const attachmentStyles = StyleSheet.create({
  tile: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 12,
    flexDirection: "row",
    alignItems: "center",
    minHeight: 72,
  },
  media: { borderRadius: 16, overflow: "hidden", minHeight: 180 },
  image: { width: "100%", height: 180, borderRadius: 10 },
  button: {
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
