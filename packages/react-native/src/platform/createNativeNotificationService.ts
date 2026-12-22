import type { NotificationServiceInterface } from "./types";
import { unavailable } from "./native-module";

interface Notifee {
  displayNotification(notification: {
    title: string;
    body: string;
    android: { channelId: string; smallIcon: string };
  }): Promise<string>;
}

function loadNotifee(): Notifee {
  try {
    return require("@notifee/react-native").default;
  } catch {
    return unavailable("@notifee/react-native");
  }
}

export function createNativeNotificationService(): NotificationServiceInterface {
  return {
    async showLocalNotification(title, body) {
      const notifee = loadNotifee();
      await notifee.displayNotification({
        title,
        body,
        android: { channelId: "kithwire-chat", smallIcon: "ic_notification" },
      });
    },
  };
}
