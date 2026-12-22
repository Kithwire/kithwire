"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { KithwireChannel } from "@kithwire/chat-react";
import { composedMessage } from "@kithwire/example-shared";
import { useKithwireChatContext } from "@kithwire/chat-react";

/**
 * The shortest path to a working conversation: `<KithwireChannel>` loads the
 * channel and wires history, live messages, Streams, typing, read receipts,
 * uploads and the connection banner from the provider in `providers.tsx`.
 *
 * `/chat/[channelId]` shows the same conversation composed from the hooks.
 */
export function ConnectedScreen({ channelId }: { channelId: string }) {
  const router = useRouter();
  const { currentUserId } = useKithwireChatContext();
  return (
    <div className="chat connected-chat">
      <p className="screen-note">
        This screen is one <code>&lt;KithwireChannel&gt;</code>.{" "}
        <Link href={`/chat/${channelId}`}>See it composed from hooks</Link>
      </p>
      <KithwireChannel
        channelId={channelId}
        onBack={() => router.push("/")}
        // The demo commands (/link, /action) work here too.
        onBeforeSendMessage={(params) => ({
          ...composedMessage(params.content, currentUserId),
          clientMsgId: params.clientMsgId,
        })}
      />
    </div>
  );
}
