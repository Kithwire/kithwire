"use client";

import { useState } from "react";
import { parseWebUrl } from "@kithwire/chat-core";
import type { CardRenderProps } from "./types";

export function LinkPreviewCard({ metadata }: CardRenderProps) {
  const link = parseWebUrl(metadata["url"]);
  const title = typeof metadata.title === "string" ? metadata.title : undefined;
  const description =
    typeof metadata.description === "string" ? metadata.description : undefined;
  const image = parseWebUrl(metadata["imageUrl"]);

  // A link preview thumbnail is a remote URL the sender does not control:
  // it can 404, be blocked, or time out. Drop the <img> when that happens
  // instead of leaving a broken-image box with sprawling alt text in the card.
  const [imageFailed, setImageFailed] = useState(false);

  const Root = link ? "a" : "div";
  return (
    <Root
      data-testid="linkpreviewcard"
      className="kithwire-cards-link-preview-card-1"
      {...(link
        ? { href: link.href, target: "_blank", rel: "noopener noreferrer" }
        : {})}
    >
      {image && !imageFailed && (
        <img
          src={image.href}
          alt=""
          className="kithwire-cards-link-preview-card-2"
          onError={() => setImageFailed(true)}
        />
      )}
      <div className="kithwire-cards-link-preview-card-3">
        {link && (
          <span className="kithwire-cards-link-preview-card-6">
            {link.host}
          </span>
        )}
        {title && (
          <div className="kithwire-cards-link-preview-card-4">{title}</div>
        )}
        {description && (
          <div className="kithwire-cards-link-preview-card-5">
            {description}
          </div>
        )}
      </div>
    </Root>
  );
}
