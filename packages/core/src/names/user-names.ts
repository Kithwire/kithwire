import type { ChatClient } from "../client/types";
import { createActiveStore } from "../collection/active-store";
import type { Unsubscribe } from "../types/common";
import type { Participant } from "../types/channel";
import type { Message } from "../types/message";

/**
 * A host's own directory: the name to show for a user, or nothing when it
 * does not know one. Its answer wins over anything Kithwire learned.
 */
export type UserNameResolver = (userId: string) => string | null | undefined;

const NO_NAMES: LearnedNames = new Map();

const usable = (name: unknown): string | undefined =>
  typeof name === "string" && name.trim() !== "" ? name.trim() : undefined;

/**
 * The name a message carries for its own sender. The gateway attaches the
 * sender's profile to messages it delivers over the socket (`message.new`,
 * `sync.response`), and fills in the user id for a user without a nickname:
 * an id is not a name, so that case answers nothing. Messages loaded over
 * REST carry no profile.
 */
export function carriedSenderName(
  message: Pick<Message, "senderId" | "sender">,
): string | undefined {
  const sender = message.sender;
  if (!sender || sender.userId !== message.senderId) return undefined;
  const name = usable(sender.nickname);
  return name === message.senderId ? undefined : name;
}

/**
 * User id → what the newest profile the client was sent says about the
 * user's name: the name, or `null` when that profile has none (the user
 * cleared it). A user without an entry is one no profile was seen for.
 */
export type LearnedNames = ReadonlyMap<string, string | null>;

/**
 * The name to show for `userId`: the host's, else the one learned from the
 * newest profile, else `carried` (the name an item such as a message carries
 * for its own user) when no profile was learned, else nothing. A learned
 * profile without a name wins over `carried`: the name was cleared since.
 * Never the id: a caller without a name shows its localized fallback.
 */
export function userDisplayName(
  userId: string,
  learned: LearnedNames,
  resolve?: UserNameResolver,
  carried?: string,
): string | undefined {
  const host = usable(resolve?.(userId));
  if (host !== undefined) return host;
  const known = learned.get(userId);
  if (known !== undefined) return known ?? undefined;
  return carried;
}

/** The names of the users whose profiles this client has been sent. */
export interface UserNames {
  subscribe(listener: () => void): Unsubscribe;
  /** What was learned per user; a new map whenever an entry changes. */
  getSnapshot(): LearnedNames;
  dispose(): void;
}

type NameSource = Pick<
  ChatClient,
  "onMessage" | "onMessagesRefreshed" | "onIdentityReset" | "onChannelLoaded"
>;

/**
 * What a profile says about its user's name: a name, `null` when the profile
 * is there without a usable nickname (blank, or the user id the gateway
 * fills in), `undefined` when there is no profile to learn from.
 */
type Told = string | null | undefined;

const told = (userId: string, nickname: unknown): Exclude<Told, undefined> => {
  const name = usable(nickname);
  return name === undefined || name === userId ? null : name;
};

const messageTells = (message: Message): Told =>
  message.sender && message.sender.userId === message.senderId
    ? told(message.senderId, message.sender.nickname)
    : undefined;

const participantTells = (participant: Participant): Told =>
  participant.nickname === undefined
    ? undefined
    : told(participant.userId, participant.nickname);

/**
 * Learns display names from the profiles the gateway sends: the sender
 * profile on delivered messages and the participants of loaded channels,
 * for the places that have only a user id (who is typing, who answered a
 * card, a message loaded without a profile). The newest profile wins: one
 * that no longer has a usable nickname records the name as cleared (`null`),
 * which also overrides the name an older message still carries, while a
 * message or participant without any profile changes nothing. Live
 * while observed, like the other collections; the names of one signed-in
 * identity are not kept for the next, which may be signed in to another
 * Application.
 */
export function createUserNames(client: NameSource): UserNames {
  const store = createActiveStore<LearnedNames>(NO_NAMES, () => {
    const learn = (profiles: Iterable<readonly [string, Told]>) => {
      let next: Map<string, string | null> | undefined;
      for (const [userId, name] of profiles) {
        if (name === undefined) continue;
        if ((next ?? store.get()).get(userId) === name) continue;
        next ??= new Map(store.get());
        next.set(userId, name);
      }
      if (next) store.set(next);
    };
    const fromMessages = (messages: readonly Message[]) =>
      learn(messages.map((m) => [m.senderId, messageTells(m)] as const));
    const subscriptions = [
      client.onMessage((message) => fromMessages([message])),
      client.onMessagesRefreshed((refresh) => fromMessages(refresh.messages)),
      client.onChannelLoaded((channel) =>
        learn(
          channel.participants.map(
            (p) => [p.userId, participantTells(p)] as const,
          ),
        ),
      ),
      client.onIdentityReset(() => store.set(NO_NAMES)),
    ];
    return () => {
      for (const unsubscribe of subscriptions) unsubscribe();
      // Unobserved, it would miss the end of the identity.
      store.set(NO_NAMES);
    };
  });
  return {
    subscribe: store.subscribe,
    getSnapshot: store.get,
    dispose: store.close,
  };
}

/**
 * Someone else's `name` as shown beside the signed-in user's own label
 * (`selfLabel`, "You"): a name that reads as that label, ignoring case and
 * surrounding space, is shown as `distinct(name)`, so another participant
 * nicknamed "You" is never taken for the user.
 */
export function otherUserName(
  name: string,
  selfLabel: string,
  distinct: (name: string) => string,
): string {
  const same =
    name.trim().toLocaleLowerCase() === selfLabel.trim().toLocaleLowerCase();
  return same ? distinct(name) : name;
}
