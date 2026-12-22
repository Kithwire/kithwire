import { describe, expect, it } from "vitest";
import { Linking } from "react-native";
import { createNativeClipboardService } from "../platform/createNativeClipboardService";
import { createNativeFileService } from "../platform/createNativeFileService";
import { createNativeMediaService } from "../platform/createNativeMediaService";
import { createNativeNotificationService } from "../platform/createNativeNotificationService";
import { NativeModuleUnavailableError } from "../platform/native-module";

// None of the optional native modules is installed in this workspace.
describe("native platform services without their native modules", () => {
  it("reject instead of reporting a cancelled pick or a silent no-op", async () => {
    const file = createNativeFileService();
    await expect(file.pickImage()).rejects.toBeInstanceOf(
      NativeModuleUnavailableError,
    );
    await expect(file.pickDocument()).rejects.toMatchObject({
      moduleName: "@react-native-documents/picker",
    });
    await expect(
      createNativeMediaService().compressImage("file:///a.jpg", {
        quality: 0.8,
        maxDimension: 1024,
      }),
    ).rejects.toBeInstanceOf(NativeModuleUnavailableError);
    await expect(
      createNativeNotificationService().showLocalNotification("t", "b"),
    ).rejects.toBeInstanceOf(NativeModuleUnavailableError);
    await expect(
      createNativeClipboardService().getString(),
    ).rejects.toBeInstanceOf(NativeModuleUnavailableError);
  });
});

describe("downloadFile", () => {
  it("hands only http(s) URLs to the OS", async () => {
    const opened: string[] = [];
    const openURL = Linking.openURL;
    Linking.openURL = async (url: string) => {
      opened.push(url);
    };
    try {
      const file = createNativeFileService();
      await file.downloadFile("https://cdn.example/report.pdf");
      await expect(file.downloadFile("javascript:alert(1)")).rejects.toThrow(
        "Only http(s) files can be opened",
      );
      expect(opened).toEqual(["https://cdn.example/report.pdf"]);
    } finally {
      Linking.openURL = openURL;
    }
  });
});
