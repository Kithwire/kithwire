import {
  errorCodes,
  isErrorWithCode,
  pick,
  types,
} from "@react-native-documents/picker";
import type { useUpload } from "@kithwire/chat-react-native";
import { launchImageLibrary } from "react-native-image-picker";

export type PickedFile = Parameters<
  ReturnType<typeof useUpload>["uploadAndSend"]
>[0];

/** The photo the user picked, or `null` when they cancelled. */
export async function pickPhoto(): Promise<PickedFile | null> {
  const result = await launchImageLibrary({
    mediaType: "photo",
    selectionLimit: 1,
  });
  const asset = result.assets?.[0];
  if (result.didCancel || !asset) return null;
  return pickedFile({
    uri: asset.uri,
    fileName: asset.fileName ?? "photo.jpg",
    mimeType: asset.type ?? "image/jpeg",
    fileSize: asset.fileSize,
  });
}

/** The document the user picked, or `null` when they cancelled. */
export async function pickDocument(): Promise<PickedFile | null> {
  try {
    const [document] = await pick({
      type: [types.pdf, types.doc, types.docx, types.xls, types.xlsx],
    });
    if (!document) return null;
    return pickedFile({
      uri: document.uri,
      fileName: document.name ?? "document",
      mimeType: document.type ?? "application/octet-stream",
      fileSize: document.size ?? undefined,
    });
  } catch (error) {
    if (isErrorWithCode(error) && error.code === errorCodes.OPERATION_CANCELED)
      return null;
    throw error;
  }
}

function pickedFile(file: {
  uri: string | undefined;
  fileName: string;
  mimeType: string;
  fileSize: number | undefined;
}): PickedFile {
  if (!file.uri) throw new Error("The picker returned no file to upload.");
  if (file.fileSize === undefined)
    throw new Error("The picker could not tell the file's size.");
  return { ...file, uri: file.uri, fileSize: file.fileSize };
}
