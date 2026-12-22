import React from "react";
import { View } from "react-native";
import type { Message } from "@kithwire/chat-core";
import { AttachmentBubble } from "./AttachmentBubble";

function attachmentBubble(testID: string) {
  return function Bubble({ message }: { message: Message }) {
    return (
      <View testID={testID} style={{ maxWidth: "84%" }}>
        <AttachmentBubble message={message} />
      </View>
    );
  };
}

/** Bubbles for file messages; they differ only in test id, kept for existing hosts. */
export const FileBubble = attachmentBubble("file-bubble");
export const ImageBubble = attachmentBubble("image-bubble");
export const VideoBubble = attachmentBubble("video-bubble");
