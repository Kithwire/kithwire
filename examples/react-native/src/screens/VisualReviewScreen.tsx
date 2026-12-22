import React, { useState } from "react";
import { ScrollView, View, Text, Pressable } from "react-native";
import {
  ActionCard,
  MessageRenderer,
  ReasoningPanel,
  ActivityList,
  DefaultChatInput,
  useTheme,
} from "@kithwire/chat-react-native";
import type { Message, CardActionRecord } from "@kithwire/chat-core";
import { UploadStatus } from "./UploadStatus";

const base: Message = {
  id: 52,
  channelId: "review",
  senderId: "alice",
  type: "text",
  content:
    "यह संदेश बड़े अक्षरों में भी पढ़ने योग्य होना चाहिए। Long localized content stays readable.",
  metadata: {},
  clientMsgId: "review",
  isDeleted: false,
  createdAt: "2026-09-25T10:41:00Z",
  updatedAt: "2026-09-25T10:41:00Z",
  sendingStatus: "sent",
  sender: {
    userId: "alice",
    nickname: "Alice with a deliberately long display name",
  },
};
const metadata = {
  title: "Reserve a table?",
  body: "We can book for 12:30, or decide after the walk.",
  actions: [
    { id: "book", label: "Book a table" },
    { id: "later", label: "Decide later" },
  ],
};
function Card({
  fail = false,
  complete = false,
}: {
  fail?: boolean;
  complete?: boolean;
}) {
  const [actions, setActions] = useState<CardActionRecord[]>(
    complete
      ? [{ userId: "bob", action: "book", data: {}, at: base.createdAt }]
      : [],
  );
  return (
    <ActionCard
      message={base}
      messageId={52}
      customType="action_card"
      metadata={metadata}
      content=""
      currentUserId="bob"
      senderIsAgent={false}
      actions={actions}
      onAction={async (action) => {
        await new Promise<void>((resolve) => setTimeout(resolve, 1200));
        if (fail) throw new Error("Connection lost. Try again.");
        setActions([{ userId: "bob", action, data: {}, at: base.createdAt }]);
      }}
    />
  );
}

/** Local component review only: uses SDK renderers, no writes to conversations. */
export function VisualReviewScreen() {
  const { palette } = useTheme();
  const [page, setPage] = useState(0);
  const sections = [
    "Text states",
    "Card states",
    "File states",
    "Agent states",
    "Composer",
  ];
  return (
    <View style={{ flex: 1, backgroundColor: palette.background }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <Text style={{ color: palette.text, flex: 1, padding: 12 }}>
          {sections[page]}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Next state sheet"
          style={{ minHeight: 48, padding: 12 }}
          onPress={() => setPage((page + 1) % sections.length)}
        >
          <Text style={{ color: palette.primary }}>Next</Text>
        </Pressable>
      </View>
      <ScrollView
        key={page}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 12, gap: 16 }}
      >
        {page === 0 && (
          <>
            <MessageRenderer
              groupWithPrev={false}
              groupWithNext={false}
              message={base}
              isOwn={false}
            />
            <MessageRenderer
              groupWithPrev={false}
              groupWithNext={false}
              message={{ ...base, isDeleted: true }}
              isOwn={false}
            />
            <MessageRenderer
              groupWithPrev={false}
              groupWithNext={false}
              message={{
                ...base,
                content: "Edited message",
                updatedAt: "2026-09-25T10:42:00Z",
              }}
              isOwn
            />
            <MessageRenderer
              groupWithPrev={false}
              groupWithNext={false}
              message={{
                ...base,
                content: "Failed message",
                sendingStatus: "failed",
              }}
              isOwn
            />
            <MessageRenderer
              groupWithPrev={false}
              groupWithNext={false}
              message={{
                ...base,
                content: "Sending message",
                sendingStatus: "pending",
              }}
              isOwn
            />
          </>
        )}
        {page === 1 && (
          <>
            <Card />
            <Card fail />
            <Card complete />
          </>
        )}
        {page === 2 && (
          <>
            <MessageRenderer
              groupWithPrev={false}
              groupWithNext={false}
              message={{
                ...base,
                type: "file",
                content: "",
                attachments: [
                  {
                    id: 1,
                    fileName:
                      "A very long localized filename — साझा यात्रा विवरण.pdf",
                    mimeType: "application/pdf",
                    storageKey: "review",
                    fileSize: 2400,
                    url: "http://localhost:3100/missing-review-file",
                  },
                ],
              }}
              isOwn={false}
            />
            <MessageRenderer
              groupWithPrev={false}
              groupWithNext={false}
              message={{
                ...base,
                type: "file",
                content: "",
                attachments: [
                  {
                    id: 2,
                    fileName: "Unavailable.png",
                    mimeType: "image/png",
                    storageKey: "missing",
                    fileSize: 500,
                    url: "http://127.0.0.1:1/missing.png",
                  },
                ],
              }}
              isOwn={false}
            />
            <MessageRenderer
              groupWithPrev={false}
              groupWithNext={false}
              message={{ ...base, type: "file", content: "", attachments: [] }}
              isOwn={false}
            />
          </>
        )}
        {page === 3 && (
          <>
            <ReasoningPanel reasoning={base.content} streaming />
            <ActivityList
              items={[
                { id: "1", label: "Waiting for results", status: "pending" },
                { id: "2", label: "Reading shared notes", status: "running" },
                { id: "3", label: "A completed check", status: "done" },
                { id: "4", label: "Connection lost", status: "error" },
              ]}
            />
            <ActivityList
              items={[
                { id: "5", label: "Reviewed the shared notes", status: "done" },
              ]}
            />
          </>
        )}
        {page === 4 && (
          <>
            <UploadStatus uploading error={null} />
            <UploadStatus
              uploading={false}
              error="Upload failed. Choose the attachment to try again."
            />
            <DefaultChatInput
              onSend={async () => {}}
              replyTo={base}
              onCancelReply={() => {}}
            />
            <DefaultChatInput
              onSend={async () => {}}
              edit={{
                message: { ...base, content: "An edited draft" },
                onSubmit: () => {},
                onCancel: () => {},
              }}
            />
          </>
        )}
      </ScrollView>
    </View>
  );
}
