import type { ChatClient } from "../client/types";
import { toError } from "./channel-state";
import type {
  Message,
  PendingMessage,
  SendMessageParams,
} from "../types/message";

/** What a host hears about the sends of one channel screen. */
export interface ChannelSendCallbacks {
  /**
   * Changes a message before it is sent, e.g. to add `metadata`. Text sends
   * only; a file is posted as it was chosen.
   */
  onBeforeSendMessage?: (
    params: SendMessageParams,
  ) => SendMessageParams | Promise<SendMessageParams>;
  /** The gateway stored a text message: a first send or a retry. */
  onMessageSent?: (message: Message) => void;
  /**
   * A text send was refused or gave up, or `onBeforeSendMessage` threw: a
   * first send or a retry. The row offers another retry.
   */
  onSendFailed?: (error: Error) => void;
}

/** The commands of one channel's message list that a sender drives. */
export interface ChannelSendTarget {
  sendMessage(params: SendMessageParams): PendingMessage;
  resend(clientMsgId: string): PendingMessage | undefined;
}

export interface ChannelSender {
  /** Sends through `onBeforeSendMessage`, reporting the outcome. */
  send(params: SendMessageParams): void;
  /** Sends a failed message again, reporting the outcome like a send. */
  resend(clientMsgId: string): void;
  /**
   * Ends the sender's scope (the screen unmounted, or now shows another
   * channel or identity): a change still on its way sends nothing, and no
   * outcome is reported any more.
   */
  close(): void;
  /**
   * Opens the scope again and returns `close`: for a framework that mounts,
   * unmounts and mounts one screen again (React Strict Mode). A sender is
   * open when it is created.
   */
  activate(): () => void;
}

/**
 * Sends of one channel screen for the identity signed in when each send is
 * made. `send` captures the client's identity and the target channel when it
 * is called; when `onBeforeSendMessage` answers after that identity ended or
 * after `close()`, the message is dropped: it is never sent as whoever is
 * signed in by then, nor to the channel shown by then. Callbacks are read
 * when they are needed, so the latest ones apply.
 */
export function createChannelSender(
  client: Pick<ChatClient, "identityEpoch">,
  target: ChannelSendTarget,
  callbacks: () => ChannelSendCallbacks,
): ChannelSender {
  // Each activation is a generation; closing ends it. A send belongs to the
  // generation and identity it was made in, and reaches the target only
  // while both last: a saved `send` called after the screen changed, or a
  // prepare that answers after a close (even once a later activation
  // reopened the sender), sends nothing.
  let generation = 0;
  let open = true;
  const close = () => {
    open = false;
    generation += 1;
  };
  const scope = () => {
    const epoch = client.identityEpoch;
    const made = generation;
    return () => open && generation === made && client.identityEpoch === epoch;
  };
  const report = (
    pending: PendingMessage | undefined,
    current: () => boolean,
  ) => {
    pending?.promise.then(
      (message) => {
        if (current()) callbacks().onMessageSent?.(message);
      },
      (cause: unknown) => {
        if (current()) callbacks().onSendFailed?.(toError(cause));
      },
    );
  };
  return {
    send(params) {
      const current = scope();
      if (!current()) return;
      const prepare = callbacks().onBeforeSendMessage;
      if (!prepare) return report(target.sendMessage(params), current);
      Promise.resolve(params)
        .then(prepare)
        .then(
          (final) => {
            if (current()) report(target.sendMessage(final), current);
          },
          (cause: unknown) => {
            if (current()) callbacks().onSendFailed?.(toError(cause));
          },
        );
    },
    resend(clientMsgId) {
      const current = scope();
      if (current()) report(target.resend(clientMsgId), current);
    },
    close,
    activate() {
      if (!open) {
        open = true;
        generation += 1;
      }
      return close;
    },
  };
}
