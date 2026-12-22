import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  treeshake: false,
  external: [
    "react",
    "react-native",
    "@kithwire/chat-core",
    "uuid",
    "@react-native-clipboard/clipboard",
    "react-native-image-picker",
    "@react-native-documents/picker",
    "react-native-image-resizer",
    "react-native-create-thumbnail",
    "@notifee/react-native",
  ],
});
