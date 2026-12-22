import { isHttpUrl } from "@kithwire/chat-core";
import { useEffect, useState } from "react";
import { useLocalization } from "../localization/provider";
import { Modal } from "./Modal";
export function FileViewer({
  open,
  url,
  onClose,
  fileName,
  onRetry,
  mimeType = "image/*",
}: {
  open: boolean;
  url: string;
  onClose: () => void;
  fileName?: string;
  mimeType?: string;
  onRetry?: () => Promise<unknown>;
}) {
  const strings = useLocalization();
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [url, open]);
  const valid = isHttpUrl(url);
  const name = fileName ?? strings.PREVIEW;

  return (
    <Modal open={open} onClose={onClose} label={strings.FILE_PREVIEW}>
      <div data-testid="file-viewer" className={"kithwire-file-viewer-1"}>
        <strong className={"kithwire-file-viewer-2"}>{name}</strong>
        {!valid || failed ? (
          <p role="alert">{strings.PREVIEW_UNAVAILABLE}</p>
        ) : mimeType.startsWith("image/") ? (
          <img
            onError={() => setFailed(true)}
            src={url}
            alt={name}
            referrerPolicy="no-referrer"
            className={"kithwire-file-viewer-3"}
          />
        ) : mimeType.startsWith("video/") ? (
          <video
            onError={() => setFailed(true)}
            src={url}
            controls
            playsInline
            className={"kithwire-file-viewer-4"}
          >
            <track kind="captions" />
          </video>
        ) : mimeType === "application/pdf" ? (
          <iframe
            title={name}
            src={url}
            // No sandbox: Chrome refuses to render a PDF in a sandboxed frame.
            // Storage always serves this URL as application/pdf (gateway
            // upload-policy.ts servedContentType), so it never runs as HTML.
            referrerPolicy="no-referrer"
            className={"kithwire-file-viewer-5"}
          />
        ) : (
          <p>{strings.DOCUMENT_HINT}</p>
        )}
        {valid && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={"kithwire-file-viewer-6"}
          >
            {strings.DOWNLOAD(name)}
          </a>
        )}
        {onRetry && (!valid || failed) && (
          <button
            type="button"
            disabled={retrying}
            aria-busy={retrying || undefined}
            onClick={async () => {
              if (retrying) return;
              setRetrying(true);
              try {
                await onRetry();
                setFailed(false);
              } catch {
                setFailed(true);
              } finally {
                setRetrying(false);
              }
            }}
            className={"kithwire-file-viewer-7"}
          >
            {retrying ? strings.LOADING : strings.RETRY_PREVIEW}
          </button>
        )}
      </div>
    </Modal>
  );
}
