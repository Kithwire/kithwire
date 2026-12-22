import { useEffect, useRef } from "react";
import {
  fileTypeLabel,
  type Attachment,
  type Message,
  attachmentKind,
  type AttachmentKind,
} from "@kithwire/chat-core";
import { useLocalization } from "../../../localization/provider";
import { FileViewer } from "../../FileViewer";
import { KithwireIcon } from "../../KithwireIcon";
import { type PreviewState, useAttachmentTile } from "./use-attachment-tile";

function ImagePreview({
  url,
  attachment,
  preview,
  onPreview,
}: {
  url: string | undefined;
  attachment: Attachment;
  preview: PreviewState;
  onPreview: (state: PreviewState) => void;
}) {
  const strings = useLocalization();
  const image = useRef<HTMLImageElement>(null);
  // An image cached by the browser can finish before React attaches onLoad.
  useEffect(() => {
    const loaded = image.current;
    if (loaded?.complete)
      onPreview(loaded.naturalWidth > 0 ? "ready" : "failed");
  }, [url, onPreview]);
  const shown = url !== undefined && preview !== "failed";
  return (
    <>
      {shown && (
        <img
          ref={image}
          src={url}
          alt=""
          onLoad={() => onPreview("ready")}
          onError={() => onPreview("failed")}
        />
      )}
      {preview !== "ready" && (
        <span className="kithwire-attachment-placeholder">
          {shown ? strings.LOADING_PREVIEW : strings.PREVIEW_UNAVAILABLE}
        </span>
      )}
    </>
  );
}

function FileRow({
  attachment,
  kind,
  busy,
}: {
  attachment: Attachment;
  kind: AttachmentKind;
  busy: boolean;
}) {
  const strings = useLocalization();
  const video = kind === "video";
  return (
    <>
      <span className="kithwire-attachment-icon" aria-hidden="true">
        <KithwireIcon name={video ? "play" : "file"} />
      </span>
      <span className="kithwire-attachment-info">
        <strong title={attachment.fileName}>
          {attachment.fileName || strings.ATTACHMENT}
        </strong>
        <span>
          {strings.FILE_DETAILS(
            fileTypeLabel(attachment.fileName, strings.FILE_TYPE_GENERIC),
            attachment.fileSize,
          )}
        </span>
      </span>
      <span className="kithwire-attachment-action" aria-hidden="true">
        <KithwireIcon name={busy ? "pending" : video ? "play" : "download"} />
      </span>
    </>
  );
}

/** One attachment: an inline image or a file row, opening the viewer when clicked. */
export function AttachmentTile({
  attachment,
  message,
}: {
  attachment: Attachment;
  message: Message;
}) {
  const strings = useLocalization();
  const tile = useAttachmentTile(message, attachment);
  const openButton = useRef<HTMLButtonElement>(null);
  const { url, preview, busy, error } = tile;
  const kind = attachmentKind(attachment);
  const verb = busy
    ? strings.OPENING
    : kind === "video"
      ? strings.PLAY_VIDEO
      : strings.OPEN_FILE;

  return (
    <div className="kithwire-attachment">
      <button
        ref={openButton}
        type="button"
        className={
          kind === "image"
            ? "kithwire-attachment-media"
            : "kithwire-attachment-row"
        }
        // aria-disabled (not disabled) keeps focus on the control so the
        // busy name change is announced; handleOpen ignores repeat clicks.
        aria-disabled={busy}
        onClick={tile.openTile}
        aria-busy={busy}
        aria-label={strings.ATTACHMENT_ACTION(verb, attachment.fileName ?? "")}
      >
        {kind === "image" ? (
          <ImagePreview
            url={url}
            attachment={attachment}
            preview={preview}
            onPreview={tile.setPreview}
          />
        ) : (
          <FileRow attachment={attachment} kind={kind} busy={busy} />
        )}
      </button>
      {kind === "image" && preview === "failed" && (
        <button
          type="button"
          className="kithwire-message-content-attachment-message-5"
          onClick={(event) => {
            // Retry disappears while loading. Keep focus on the same file.
            if (event?.detail === 0) openButton.current?.focus();
            return tile.retryPreview();
          }}
        >
          <KithwireIcon name="retry" /> {strings.RETRY_PREVIEW}
        </button>
      )}
      {error && (
        <span
          role="alert"
          className="kithwire-message-content-attachment-message-10"
        >
          {error}
        </span>
      )}
      {url !== undefined && (
        <FileViewer
          open={tile.open}
          url={url}
          fileName={attachment.fileName}
          mimeType={attachment.mimeType}
          onClose={tile.close}
          onRetry={tile.refresh}
        />
      )}
    </div>
  );
}
