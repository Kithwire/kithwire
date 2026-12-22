import { Linking } from "react-native";
import { isHttpUrl } from "@kithwire/chat-core";
import type { FileServiceInterface, PickResult } from "./types";
import { fileNameFromUri, unavailable } from "./native-module";

interface ImagePickerAsset {
  uri?: string;
  type?: string;
  fileName?: string;
  fileSize?: number;
}
interface ImagePicker {
  launchImageLibrary(options: {
    mediaType: "photo";
    selectionLimit: number;
  }): Promise<{ didCancel?: boolean; assets?: ImagePickerAsset[] }>;
}
interface DocumentPickerResult {
  uri: string;
  type?: string | null;
  name?: string | null;
  size?: number | null;
}
interface DocumentPicker {
  pick(options: {
    allowMultiSelection: boolean;
    type: string[];
  }): Promise<DocumentPickerResult[]>;
  isErrorWithCode(error: unknown): boolean;
  errorCodes: { OPERATION_CANCELED: string };
  types: Record<"pdf" | "doc" | "docx" | "xls" | "xlsx", string>;
}

function loadImagePicker(): ImagePicker {
  try {
    return require("react-native-image-picker");
  } catch {
    return unavailable("react-native-image-picker");
  }
}
function loadDocumentPicker(): DocumentPicker {
  try {
    return require("@react-native-documents/picker");
  } catch {
    return unavailable("@react-native-documents/picker");
  }
}

function isCancellation(picker: DocumentPicker, error: unknown): boolean {
  return (
    picker.isErrorWithCode(error) &&
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === picker.errorCodes.OPERATION_CANCELED
  );
}

export function createNativeFileService(): FileServiceInterface {
  return {
    async pickImage(): Promise<PickResult> {
      const result = await loadImagePicker().launchImageLibrary({
        mediaType: "photo",
        selectionLimit: 1,
      });
      const asset = result.assets?.[0];
      if (result.didCancel || !asset) return { status: "cancelled" };
      if (!asset.uri) throw new Error("The image picker returned no file URI");
      return {
        status: "picked",
        file: {
          uri: asset.uri,
          fileName: asset.fileName ?? fileNameFromUri(asset.uri),
          mimeType: asset.type,
          fileSize: asset.fileSize,
        },
      };
    },
    async pickDocument(): Promise<PickResult> {
      const picker = loadDocumentPicker();
      const { types } = picker;
      try {
        const [result] = await picker.pick({
          allowMultiSelection: false,
          type: [types.pdf, types.doc, types.docx, types.xls, types.xlsx],
        });
        if (!result) return { status: "cancelled" };
        return {
          status: "picked",
          file: {
            uri: result.uri,
            fileName: result.name ?? fileNameFromUri(result.uri),
            mimeType: result.type ?? undefined,
            fileSize: result.size ?? undefined,
          },
        };
      } catch (error) {
        if (isCancellation(picker, error)) return { status: "cancelled" };
        throw error;
      }
    },
    async downloadFile(url) {
      if (!isHttpUrl(url)) throw new Error("Only http(s) files can be opened");
      await Linking.openURL(url);
    },
  };
}
