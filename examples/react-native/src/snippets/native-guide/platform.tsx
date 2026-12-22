import { Pressable, Text } from "react-native";
import {
  createNativeClipboardService,
  createNativeFileService,
  createNativeMediaService,
  createNativeNotificationService,
  type PlatformServices,
  usePlatformServices,
  useUpload,
} from "@kithwire/chat-react-native";

// #region services
const platformServices: PlatformServices = {
  // With a file service, <KithwireChannel> shows its attach button.
  file: createNativeFileService(),
  clipboard: createNativeClipboardService(),
  media: createNativeMediaService(),
  notification: createNativeNotificationService(),
};
// #endregion

// #region upload
function AttachButton({ channelId }: { channelId: string }) {
  const services = usePlatformServices();
  const { uploadAndSend, uploading, error } = useUpload(channelId);
  const files = services?.file;
  if (!files) return null;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={uploading}
      onPress={async () => {
        const picked = await files.pickDocument();
        // Resolves the stored Message, or null when the upload failed.
        if (picked.status === "picked") await uploadAndSend(picked.file);
      }}
    >
      <Text>{uploading ? "Uploading…" : (error ?? "Attach")}</Text>
    </Pressable>
  );
}
// #endregion

export { AttachButton, platformServices };
