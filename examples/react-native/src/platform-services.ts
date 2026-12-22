import {
  createNativeClipboardService,
  createNativeFileService,
  createNativeMediaService,
  createNativeNotificationService,
  type PlatformServices,
} from "@kithwire/chat-react-native";

/**
 * What the provider needs from the host. `<KithwireChannel>` shows its attach
 * button because there is a file service; the SDK's own picks with
 * `react-native-image-picker` and `@react-native-documents/picker`, which
 * this app installs. Each service loads its native module only when one of
 * its methods is called, so the modules this app does not install (clipboard,
 * image resizer, thumbnails, notifications) cost nothing.
 */
export const platformServices: PlatformServices = {
  file: createNativeFileService(),
  clipboard: createNativeClipboardService(),
  media: createNativeMediaService(),
  notification: createNativeNotificationService(),
};
