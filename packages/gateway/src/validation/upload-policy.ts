const MEBIBYTE = 1024 * 1024;

export type FileCategory = "image" | "document" | "video";

export const MAX_FILE_SIZE = {
  image: 25 * MEBIBYTE,
  document: 25 * MEBIBYTE,
  video: 100 * MEBIBYTE,
} as const satisfies Record<FileCategory, number>;

interface UploadKind {
  category: FileCategory;
  // What storage serves the file as, whatever the uploader declared.
  contentType: string;
}

// The extensions an upload may have: its size limit and its served type.
const KIND_BY_EXTENSION: ReadonlyMap<string, UploadKind> = new Map([
  ["jpg", { category: "image", contentType: "image/jpeg" }],
  ["jpeg", { category: "image", contentType: "image/jpeg" }],
  ["png", { category: "image", contentType: "image/png" }],
  ["gif", { category: "image", contentType: "image/gif" }],
  ["webp", { category: "image", contentType: "image/webp" }],
  ["heic", { category: "image", contentType: "image/heic" }],
  ["pdf", { category: "document", contentType: "application/pdf" }],
  ["doc", { category: "document", contentType: "application/msword" }],
  [
    "docx",
    {
      category: "document",
      contentType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    },
  ],
  ["xls", { category: "document", contentType: "application/vnd.ms-excel" }],
  [
    "xlsx",
    {
      category: "document",
      contentType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
  ],
  ["mp4", { category: "video", contentType: "video/mp4" }],
  ["mov", { category: "video", contentType: "video/quicktime" }],
]);

// Also the native SDKs' client-side allowlist (scripts/native/conformance.ts).
export const ALLOWED_EXTENSIONS: ReadonlyArray<string> = [
  ...KIND_BY_EXTENSION.keys(),
];

export const fileExtension = (fileName: string): string =>
  fileName.split(".").pop()?.toLowerCase() ?? "";

// The size limit of an upload with `extension`, or undefined when an upload may
// not have that extension.
export const uploadLimit = (extension: string): number | undefined => {
  const kind = KIND_BY_EXTENSION.get(extension);
  return kind === undefined ? undefined : MAX_FILE_SIZE[kind.category];
};

// The type a stored file is served and described as, or undefined when an
// upload may not have that extension. Clients declare a MIME type, but a
// declared `application/pdf` over an HTML body must never reach a viewer as
// HTML, so the extension the gateway allowed decides.
export const servedContentType = (fileName: string): string | undefined =>
  KIND_BY_EXTENSION.get(fileExtension(fileName))?.contentType;
