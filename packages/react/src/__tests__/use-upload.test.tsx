import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@kithwire/chat-core";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { useUpload } from "../hooks/useUpload";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const posted: Message = {
  id: 1,
  channelId: "c",
  senderId: "u1",
  type: "file",
  content: "notes.pdf",
  metadata: {},
  clientMsgId: "x",
  isDeleted: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  sendingStatus: "sent",
};

let view: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

async function upload(client: FakeChatClient, storageOk: boolean) {
  const puts: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string }) => {
    puts.push(`${init?.method} ${url}`);
    return { ok: storageOk, status: storageOk ? 200 : 403 };
  });
  let hook!: ReturnType<typeof useUpload>;
  function Probe() {
    hook = useUpload("c");
    return null;
  }
  await act(async () => {
    view = create(
      <KithwireChatProvider client={client} userId="u1">
        <Probe />
      </KithwireChatProvider>,
    );
  });
  let sent: Message | null = null;
  await act(async () => {
    sent = await hook.uploadAndSend(
      new File(["hello"], "notes.pdf", { type: "application/pdf" }),
    );
  });
  return { sent, puts, error: hook.error };
}

function uploadingClient() {
  const client = new FakeChatClient();
  client.answerUploadUrl = async () => ({
    uploadUrl: "https://storage.example/put",
    storageKey: "k",
    expiresAt: "",
  });
  client.answerFileMessage = async () => posted;
  return client;
}

describe("useUpload", () => {
  it("puts the file to storage and posts the file message through the client", async () => {
    const client = uploadingClient();
    const { sent, puts, error } = await upload(client, true);
    expect(sent).toBe(posted);
    expect(error).toBeNull();
    expect(puts).toEqual(["PUT https://storage.example/put"]);
    const file = {
      fileName: "notes.pdf",
      mimeType: "application/pdf",
      fileSize: 5,
    };
    expect(
      client.sent.filter(
        (s) => s.type === "upload.request" || s.type === "file.send",
      ),
    ).toEqual([
      { type: "upload.request", channelId: "c", params: file },
      {
        type: "file.send",
        channelId: "c",
        params: {
          content: "notes.pdf",
          attachments: [{ storageKey: "k", ...file }],
        },
      },
    ]);
  });

  it("does not post a message when storage refuses the bytes", async () => {
    const client = uploadingClient();
    const { sent, error } = await upload(client, false);
    expect(sent).toBeNull();
    expect(error).toBe("Upload failed");
    expect(client.sent.some((s) => s.type === "file.send")).toBe(false);
  });
});
