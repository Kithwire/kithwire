/** Human-readable size: bytes below 1 KiB, then whole KB rounded up; empty for an invalid size. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

/**
 * Uppercased extension, or the localised generic label when there is none
 * (including a row without a file name, which the type does not admit but
 * older or broken data carries).
 */
export function fileTypeLabel(
  fileName: string | undefined,
  generic: string,
): string {
  if (typeof fileName !== "string") return generic;
  const dot = fileName.lastIndexOf(".");
  const extension = dot > 0 ? fileName.slice(dot + 1).trim() : "";
  return extension ? extension.toUpperCase() : generic;
}
