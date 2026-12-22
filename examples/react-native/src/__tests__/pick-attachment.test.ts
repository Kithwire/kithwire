import { beforeEach, describe, expect, it, vi } from "vitest";

const picker = vi.hoisted(() => ({
  photo: { didCancel: false, assets: [] as Record<string, unknown>[] },
  documents: [] as Record<string, unknown>[],
  documentError: undefined as unknown,
}));

vi.mock("react-native-image-picker", () => ({
  launchImageLibrary: async () => picker.photo,
}));
vi.mock("@react-native-documents/picker", () => ({
  types: { pdf: "pdf", doc: "doc", docx: "docx", xls: "xls", xlsx: "xlsx" },
  errorCodes: { OPERATION_CANCELED: "OPERATION_CANCELED" },
  isErrorWithCode: (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error,
  pick: async () => {
    if (picker.documentError) throw picker.documentError;
    return picker.documents;
  },
}));

import { pickDocument, pickPhoto } from "../screens/chat/pick-attachment";

beforeEach(() => {
  picker.photo = { didCancel: false, assets: [] };
  picker.documents = [];
  picker.documentError = undefined;
});

describe("pickPhoto", () => {
  it("returns the picked photo with its real size", async () => {
    picker.photo.assets = [
      {
        uri: "file:///a.jpg",
        fileName: "a.jpg",
        type: "image/jpeg",
        fileSize: 42,
      },
    ];
    await expect(pickPhoto()).resolves.toEqual({
      uri: "file:///a.jpg",
      fileName: "a.jpg",
      mimeType: "image/jpeg",
      fileSize: 42,
    });
  });

  it("refuses a photo of unknown size instead of claiming 0 bytes", async () => {
    picker.photo.assets = [{ uri: "file:///a.jpg" }];
    await expect(pickPhoto()).rejects.toThrow(/size/);
  });

  it("refuses a photo without a file", async () => {
    picker.photo.assets = [{ fileSize: 42 }];
    await expect(pickPhoto()).rejects.toThrow(/no file/);
  });
});

describe("pickDocument", () => {
  it("treats the picker's cancellation code as no choice", async () => {
    picker.documentError = {
      code: "OPERATION_CANCELED",
      message: "User canceled",
    };
    await expect(pickDocument()).resolves.toBeNull();
  });

  it("surfaces any other picker failure, even one mentioning cancel", async () => {
    picker.documentError = new Error("Could not cancel the previous request");
    await expect(pickDocument()).rejects.toThrow(/previous request/);
  });

  it("refuses a document of unknown size", async () => {
    picker.documents = [{ uri: "file:///a.pdf", name: "a.pdf", size: null }];
    await expect(pickDocument()).rejects.toThrow(/size/);
  });
});
