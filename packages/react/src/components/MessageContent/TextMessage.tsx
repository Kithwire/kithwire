import type React from "react";
import { isHttpUrl, type Message } from "@kithwire/chat-core";
import { cssVariables } from "../css-variables";

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;

function trimTrailingPunctuation(raw: string): { url: string; tail: string } {
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "(") parens += 1;
    else if (ch === ")") parens -= 1;
    else if (ch === "[") brackets += 1;
    else if (ch === "]") brackets -= 1;
    else if (ch === "{") braces += 1;
    else if (ch === "}") braces -= 1;
  }
  let end = raw.length;
  while (end > 0) {
    const last = raw[end - 1];
    if (
      last === "." ||
      last === "," ||
      last === ";" ||
      last === ":" ||
      last === "!" ||
      last === "?"
    ) {
      end -= 1;
      continue;
    }
    if (last === ")" && parens < 0) {
      parens += 1;
      end -= 1;
      continue;
    }
    if (last === "]" && brackets < 0) {
      brackets += 1;
      end -= 1;
      continue;
    }
    if (last === "}" && braces < 0) {
      braces += 1;
      end -= 1;
      continue;
    }
    break;
  }
  return { url: raw.slice(0, end), tail: raw.slice(end) };
}

function linkifyText(content: string): React.ReactNode {
  if (!content.includes("http://") && !content.includes("https://")) {
    return content;
  }
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  URL_PATTERN.lastIndex = 0;
  let match = URL_PATTERN.exec(content);
  while (match !== null) {
    const start = match.index;
    const raw = match[0];
    if (start > cursor) {
      nodes.push(content.slice(cursor, start));
    }
    const { url, tail } = trimTrailingPunctuation(raw);
    if (isHttpUrl(url)) {
      nodes.push(
        <a key={start} href={url} target="_blank" rel="noopener noreferrer">
          {url}
        </a>,
      );
      if (tail) nodes.push(tail);
    } else {
      nodes.push(raw);
    }
    cursor = start + raw.length;
    match = URL_PATTERN.exec(content);
  }
  if (cursor === 0) return content;
  if (cursor < content.length) {
    nodes.push(content.slice(cursor));
  }
  return nodes;
}

export function TextMessage({
  message,
  isOwn,
}: {
  message: Message;
  isOwn: boolean;
}) {
  return (
    <div
      data-testid="text-message"
      className={"kithwire-message-content-text-message-1"}
      data-own={isOwn}
      style={cssVariables({
        "--kithwire-message-content-text-message-1-background": isOwn
          ? "var(--color-kithwire-bubble-outgoing)"
          : "var(--color-kithwire-bubble-incoming)",
        "--kithwire-message-content-text-message-1-color": isOwn
          ? "var(--color-kithwire-bubble-outgoing-text)"
          : "var(--color-kithwire-text)",
      })}
    >
      {linkifyText(message.content)}
      {message.sendingStatus === "pending" &&
        message.metadata["stream"] !== undefined && (
          <span
            data-testid="stream-cursor"
            className="kithwire-stream-cursor"
            aria-hidden="true"
          >
            ▍
          </span>
        )}
    </div>
  );
}
