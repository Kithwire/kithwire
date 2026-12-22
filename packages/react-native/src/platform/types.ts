/** A file the user picked; size and type are absent when the picker cannot tell. */
export interface PickedFile {
  uri: string;
  fileName: string;
  mimeType?: string;
  fileSize?: number;
}

export type PickResult =
  | { status: "picked"; file: PickedFile }
  | { status: "cancelled" };

export interface FileServiceInterface {
  pickImage(): Promise<PickResult>;
  pickDocument(): Promise<PickResult>;
  /** Hand an http(s) URL to the OS; rejects any other URL. */
  downloadFile(url: string): Promise<void>;
}

export interface NotificationServiceInterface {
  showLocalNotification(title: string, body: string): Promise<void>;
}

export interface ClipboardServiceInterface {
  setString(text: string): void;
  getString(): Promise<string>;
}

export interface MediaServiceInterface {
  compressImage(
    uri: string,
    opts: { quality: number; maxDimension: number },
  ): Promise<string>;
  getVideoThumbnail(uri: string): Promise<string>;
}

/**
 * The native services a host lends the SDK. Each is optional: give only the
 * ones you have. Without `file` there is no attach button.
 */
export interface PlatformServices {
  file?: FileServiceInterface;
  notification?: NotificationServiceInterface;
  clipboard?: ClipboardServiceInterface;
  media?: MediaServiceInterface;
}
