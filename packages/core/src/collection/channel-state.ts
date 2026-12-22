import type { Unsubscribe } from "../types/common";
import type { Message } from "../types/message";
import { createActiveStore } from "./active-store";
import { messageReducer, type MessageAction } from "./message-reducer";

/** `loading` until the first latest page lands, `error` when that request failed. */
export type ChannelMessagesStatus = "loading" | "ready" | "error";

export interface ChannelMessagesSnapshot {
  readonly channelId: string;
  /** Confirmed messages by id, then optimistic sends and Stream placeholders. */
  readonly messages: Message[];
  readonly status: ChannelMessagesStatus;
  /** The last failed history request; cleared by the next successful one. */
  readonly error: Error | null;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
}

/** The observable snapshot of one channel and the two ways to change it. */
export interface ChannelState {
  get(): ChannelMessagesSnapshot;
  update(patch: Partial<ChannelMessagesSnapshot>): void;
  dispatch(action: MessageAction): void;
  /** Starts over as a channel nothing was loaded for, with `patch` on top. */
  reset(patch?: Partial<ChannelMessagesSnapshot>): void;
  subscribe(listener: () => void): Unsubscribe;
  close(): void;
}

export function createChannelState(
  channelId: string,
  activate: () => Unsubscribe,
): ChannelState {
  const initial: ChannelMessagesSnapshot = {
    channelId,
    messages: [],
    status: "loading",
    error: null,
    hasMore: false,
    loadingMore: false,
  };
  const store = createActiveStore(initial, activate);
  const update = (patch: Partial<ChannelMessagesSnapshot>) =>
    store.set({ ...store.get(), ...patch });
  return {
    get: store.get,
    update,
    dispatch: (action) => {
      const messages = messageReducer(store.get().messages, action);
      if (messages !== store.get().messages) update({ messages });
    },
    reset: (patch) => store.set({ ...initial, ...patch }),
    subscribe: store.subscribe,
    close: store.close,
  };
}

/** One identity's hold on a channel's state. */
export interface HeldChannelState extends ChannelState {
  /** From here on the holder changes nothing, whatever still answers it. */
  release(): void;
}

/**
 * The state as one signed-in identity may change it. Requests answer late:
 * once the identity has ended and its hold is released, the page, the
 * acknowledgement or the failure that arrives for it is dropped.
 */
export function holdChannelState(state: ChannelState): HeldChannelState {
  let held = true;
  return {
    ...state,
    update: (patch) => {
      if (held) state.update(patch);
    },
    dispatch: (action) => {
      if (held) state.dispatch(action);
    },
    reset: (patch) => {
      if (held) state.reset(patch);
    },
    release: () => {
      held = false;
    },
  };
}

export function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}
