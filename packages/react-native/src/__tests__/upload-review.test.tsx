import React, { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@kithwire/chat-core";
import { FakeChatClient, type SentByClient } from "@kithwire/chat-core/testing";
import { useUpload, MAX_IN_MEMORY_UPLOAD_BYTES } from "../hooks/useUpload";
import { LocalizationProvider } from "../localization/provider";
import { ChatProvider } from "../providers/ChatProvider";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** Requests made outside the gateway (local file reads, storage PUTs). */
function fakeNetwork(localFileBytes: number) {
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string }) => {
    requests.push(`${init?.method ?? "GET"} ${url}`);
    if (url.startsWith("file:"))
      return { blob: async () => ({ size: localFileBytes }) };
    return { ok: true };
  });
  return requests;
}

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

const toGateway = (client: FakeChatClient) =>
  client.sent.filter(
    (sent): sent is Extract<SentByClient, { params: unknown }> =>
      sent.type === "upload.request" || sent.type === "file.send",
  );

let view: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

async function mount(client: FakeChatClient) {
  let result!: ReturnType<typeof useUpload>;
  function Probe() {
    result = useUpload("c");
    return null;
  }
  await act(async () => {
    view = create(
      <ChatProvider client={client} userId="u1">
        <LocalizationProvider
          strings={{ UPLOAD_TOO_LARGE: "Fichier trop volumineux" }}
        >
          <Probe />
        </LocalizationProvider>
      </ChatProvider>,
    );
  });
  return () => result;
}

describe("bounded native uploads", () => {
  it("rejects an oversized file before reading it or requesting a signed URL", async () => {
    const requests = fakeNetwork(0);
    const client = uploadingClient();
    const upload = await mount(client);
    await act(async () => {
      await upload().uploadAndSend({
        uri: "file:///large.mp4",
        fileName: "large.mp4",
        mimeType: "video/mp4",
        fileSize: MAX_IN_MEMORY_UPLOAD_BYTES + 1,
      });
    });
    expect(upload().error).toBe("Fichier trop volumineux");
    expect(upload().retry).toBeUndefined();
    expect(requests).toEqual([]);
    expect(toGateway(client)).toEqual([]);
  });

  it("does not upload bytes if the selected file size changed", async () => {
    const requests = fakeNetwork(99);
    const client = uploadingClient();
    const upload = await mount(client);
    await act(async () => {
      await upload().uploadAndSend({
        uri: "file:///file.pdf",
        fileName: "file.pdf",
        mimeType: "application/pdf",
        fileSize: 10,
      });
    });
    expect(upload().failure).toBe("size_changed");
    expect(upload().retry).toBeUndefined();
    expect(requests).toEqual(["GET file:///file.pdf"]);
    expect(toGateway(client)).toEqual([]);
  });

  it("uploads a file whose picker reported no size and posts it through the client", async () => {
    const requests = fakeNetwork(2048);
    const client = uploadingClient();
    const upload = await mount(client);
    let sent: Message | null = null;
    await act(async () => {
      sent = await upload().uploadAndSend({
        uri: "file:///notes.pdf",
        fileName: "notes.pdf",
      });
    });
    expect(upload().error).toBeNull();
    expect(sent).toBe(posted);
    expect(requests).toEqual([
      "GET file:///notes.pdf",
      "PUT https://storage.example/put",
    ]);
    const file = {
      fileName: "notes.pdf",
      mimeType: "application/octet-stream",
      fileSize: 2048,
    };
    expect(toGateway(client)).toEqual([
      { type: "upload.request", channelId: "c", params: file },
      {
        type: "file.send",
        channelId: "c",
        params: {
          clientMsgId: expect.any(String),
          content: "notes.pdf",
          attachments: [{ storageKey: "k", ...file }],
        },
      },
    ]);
  });

  it("refuses an unknown-size file that turns out too large", async () => {
    const requests = fakeNetwork(MAX_IN_MEMORY_UPLOAD_BYTES + 1);
    const client = uploadingClient();
    const upload = await mount(client);
    await act(async () => {
      await upload().uploadAndSend({
        uri: "file:///big.mov",
        fileName: "big.mov",
      });
    });
    expect(upload().failure).toBe("too_large");
    expect(requests).toEqual(["GET file:///big.mov"]);
    expect(toGateway(client)).toEqual([]);
  });

  it("reports a refused file message as a failed upload", async () => {
    fakeNetwork(10);
    const client = uploadingClient();
    client.answerFileMessage = () => Promise.reject(new Error("401"));
    const upload = await mount(client);
    await act(async () => {
      await upload().uploadAndSend({
        uri: "file:///a.pdf",
        fileName: "a.pdf",
        fileSize: 10,
      });
    });
    expect(upload().failure).toBe("failed");
  });

  it("retries an unacknowledged post once using the same stored file and message ID", async () => {
    const requests = fakeNetwork(10);
    const client = uploadingClient();
    client.answerFileMessage = async () => {
      throw new Error("lost response");
    };
    const upload = await mount(client);
    await act(async () => {
      await upload().uploadAndSend(
        { uri: "file:///a.pdf", fileName: "a.pdf" },
        "Caption",
      );
    });
    const retry = upload().retry!;
    client.answerFileMessage = async () => posted;
    await act(async () => {
      retry();
      retry();
    });
    const sends = toGateway(client).filter((item) => item.type === "file.send");
    expect(sends).toHaveLength(2);
    expect(sends[0]?.params).toMatchObject({
      clientMsgId: expect.any(String),
      content: "Caption",
    });
    expect(sends[1]).toEqual(sends[0]);
    expect(requests).toEqual([
      "GET file:///a.pdf",
      "PUT https://storage.example/put",
    ]);
    expect(upload().error).toBeNull();
    expect(upload().retry).toBeUndefined();
  });

  it("invalidates a saved retry after dismissal or a change of identity", async () => {
    const requests = fakeNetwork(10);
    const client = uploadingClient();
    client.answerUploadUrl = async () => {
      throw new Error("offline");
    };
    const upload = await mount(client);
    const file = { uri: "file:///a.pdf", fileName: "a.pdf" };
    await act(async () => {
      await upload().uploadAndSend(file);
    });
    const dismissed = upload().retry!;
    act(() => upload().dismiss());
    expect(upload().error).toBeNull();
    await act(async () => {
      dismissed();
      await upload().uploadAndSend(file);
    });
    const stale = upload().retry!;
    await act(async () => {
      client.emit("identityReset", "switched");
      stale();
    });
    expect(requests).toEqual(["GET file:///a.pdf", "GET file:///a.pdf"]);
    expect(toGateway(client)).toHaveLength(2);
  });
});
