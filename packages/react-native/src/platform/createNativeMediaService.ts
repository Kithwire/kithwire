import type { MediaServiceInterface } from "./types";
import { unavailable } from "./native-module";

interface ImageResizer {
  createResizedImage(
    uri: string,
    width: number,
    height: number,
    format: "JPEG",
    quality: number,
    rotation: number,
    outputPath: undefined,
    keepMeta: boolean,
    options: { mode: "contain" },
  ): Promise<{ uri: string }>;
}
interface ThumbnailCreator {
  createThumbnail(options: {
    url: string;
    timeStamp: number;
  }): Promise<{ path: string }>;
}

function loadImageResizer(): ImageResizer {
  try {
    return require("react-native-image-resizer");
  } catch {
    return unavailable("react-native-image-resizer");
  }
}
function loadThumbnailCreator(): ThumbnailCreator {
  try {
    return require("react-native-create-thumbnail");
  } catch {
    return unavailable("react-native-create-thumbnail");
  }
}

export function createNativeMediaService(): MediaServiceInterface {
  return {
    async compressImage(uri, opts) {
      const resizer = loadImageResizer();
      const quality = Math.min(
        Math.max(Math.round(opts.quality * 100), 0),
        100,
      );
      const result = await resizer.createResizedImage(
        uri,
        opts.maxDimension,
        opts.maxDimension,
        "JPEG",
        quality,
        0,
        undefined,
        false,
        { mode: "contain" },
      );
      return result.uri;
    },
    async getVideoThumbnail(uri) {
      const thumbnails = loadThumbnailCreator();
      const result = await thumbnails.createThumbnail({
        url: uri,
        timeStamp: 1000,
      });
      return result.path;
    },
  };
}
