import {
  ConnectionIndex,
  type ConnectionEntry as Entry,
} from "./connection-index";
import type { Revocation } from "./pending-revocations";
import { identityKey } from "../auth/policy";
import {
  type Connection,
  connectionKey,
  type UserIdentity,
} from "./connection";

// What a read of a user's memberships found: channel id → activation, and
// the membership number current before the read.
export interface MembershipRead {
  readonly readAt: number;
  readonly activations: ReadonlyMap<string, number>;
}

// Puts the entry in the channel by the membership activated as
// `activation`; whether it joins: it was not in the channel, or it was by an
// earlier activation whose departure was never applied here, so what was
// sent since needs catching up too.
const joinEntry = (entry: Entry, channelId: string, activation: number) => {
  const known = entry.channels.get(channelId);
  if (known !== undefined && activation <= known) return false;
  entry.channels.set(channelId, activation);
  return true;
};

// Whether a departure from the membership activated as `activation` (any,
// when unknown) applies to the entry: not when it was registered by a later
// activation.
const leavesEntry = (
  entry: Entry,
  channelId: string,
  activation: number | undefined,
) => {
  const known = entry.channels.get(channelId);
  return (
    known !== undefined && (activation === undefined || known <= activation)
  );
};

// Whether a membership change numbered `asOf` is newer than what the entry's
// last read had (a change without a number always is). One that is counts
// as a decision reaching the socket.
const reaches = (entry: Entry, asOf: number | undefined) => {
  if (asOf !== undefined && asOf <= entry.readAt) return false;
  entry.decisions += 1;
  return true;
};

// The maps behind `Connections`, with no Effect in them: every method is one
// synchronous step, so each is atomic. A channel's member set holds the users
// with a connection in the channel, so a broadcast reaches exactly the
// members that are online. Users are identity keys.
export class ConnectionRegistry {
  // connection id → entry
  private readonly entries = new Map<string, Entry>();
  // identity key → that user's entries
  private readonly userEntries = new ConnectionIndex();
  private readonly sessionEntries = new ConnectionIndex();
  // channel id → member identity keys
  private readonly channelMembers = new Map<string, Set<string>>();

  contains(connection: Connection): boolean {
    return this.entries.get(connection.id)?.connection === connection;
  }

  add(
    connection: Connection,
    channelIds: ReadonlyArray<string>,
    read?: MembershipRead,
  ): void {
    const key = connectionKey(connection);
    const entry: Entry = {
      connection,
      channels: new Map(
        channelIds.map((id) => [id, read?.activations.get(id) ?? 0]),
      ),
      readAt: read?.readAt ?? 0,
      decisions: 0,
    };
    this.entries.set(connection.id, entry);
    this.userEntries.add(key, entry);
    this.sessionEntries.add(connection.principal.sessionId, entry);
    for (const channelId of channelIds) this.membersOf(channelId).add(key);
  }

  remove(connection: Connection): void {
    const entry = this.entries.get(connection.id);
    if (!entry) return;
    const key = connectionKey(connection);
    this.entries.delete(connection.id);
    this.sessionEntries.remove(connection.principal.sessionId, entry);
    this.userEntries.remove(key, entry);
    for (const channelId of entry.channels.keys())
      this.leaveIfNoneRemain(channelId, key);
  }

  // How many membership decisions have reached the connection.
  decisionsOf(connection: Connection): number {
    return this.entries.get(connection.id)?.decisions ?? 0;
  }

  // Makes the connection's channels exactly what a read of its user's
  // memberships found, and that read its newest, unless a membership
  // decision reached it since `decisions` were counted before the read
  // (undefined: declined). Returns the channels it left.
  reconcile(
    connection: Connection,
    read: MembershipRead,
    decisions: number,
  ): string[] | undefined {
    const entry = this.entries.get(connection.id);
    if (!entry) return [];
    if (entry.decisions !== decisions) return undefined;
    const key = connectionKey(connection);
    const left = [...entry.channels.keys()].filter(
      (id) => !read.activations.has(id),
    );
    for (const id of left) entry.channels.delete(id);
    for (const [id, activation] of read.activations) {
      entry.channels.set(id, activation);
      this.membersOf(id).add(key);
    }
    entry.readAt = read.readAt;
    for (const id of left) this.leaveIfNoneRemain(id, key);
    return left;
  }

  // The user's connections that join the channel by the membership activated
  // as `activation`: those not in it yet, and those registered by an earlier
  // activation that has since ended unseen. A change numbered `asOf` leaves
  // alone the sockets whose last read had it already.
  addChannelMember(
    channelId: string,
    user: UserIdentity,
    activation = 0,
    asOf?: number,
  ): Connection[] {
    const key = identityKey(user.applicationId, user.userId);
    const joined: Connection[] = [];
    for (const entry of this.userEntries.get(key) ?? [])
      if (reaches(entry, asOf) && joinEntry(entry, channelId, activation))
        joined.push(entry.connection);
    if (joined.length > 0) this.membersOf(channelId).add(key);
    return joined;
  }

  // The departure of the membership activated as `activation` (any, when
  // unknown) takes the channel from the user's connections it reaches.
  removeChannelMember(
    channelId: string,
    user: UserIdentity,
    activation?: number,
    asOf?: number,
  ): Connection[] {
    const key = identityKey(user.applicationId, user.userId);
    const removed: Connection[] = [];
    for (const entry of this.userEntries.get(key) ?? [])
      if (reaches(entry, asOf) && leavesEntry(entry, channelId, activation)) {
        entry.channels.delete(channelId);
        removed.push(entry.connection);
      }
    this.leaveIfNoneRemain(channelId, key);
    return removed;
  }

  isUserOnline(user: UserIdentity): boolean {
    return this.userEntries.has(identityKey(user.applicationId, user.userId));
  }

  // Read as a list, so a connection that opens or closes while the frame is
  // being sent does not change who it goes to.
  channelRecipients(channelId: string, exceptUserId?: string): Connection[] {
    const recipients: Connection[] = [];
    for (const { connection, channels } of this.entriesIn(channelId))
      if (channels.has(channelId) && connection.userId !== exceptUserId)
        recipients.push(connection);
    return recipients;
  }

  hasChannelRecipients(channelId: string, applicationId: string): boolean {
    for (const entry of this.entriesIn(channelId))
      if (
        entry.connection.principal.applicationId === applicationId &&
        entry.channels.has(channelId)
      )
        return true;
    return false;
  }

  isParticipant(connection: Connection, channelId: string): boolean {
    return this.entries.get(connection.id)?.channels.has(channelId) ?? false;
  }

  channelsOf(connection: Connection): ReadonlySet<string> {
    return new Set(this.entries.get(connection.id)?.channels.keys());
  }

  allConnections(): Connection[] {
    return [...this.entries.values()].map((entry) => entry.connection);
  }

  affected({ sid, app, user_id }: Revocation): Connection[] {
    const entries = new Set<Entry>(sid ? this.sessionEntries.get(sid) : []);
    if (app && user_id)
      for (const entry of this.userEntries.get(identityKey(app, user_id)) ?? [])
        entries.add(entry);
    return [...entries].map((entry) => entry.connection);
  }

  channelIds(): Iterable<string> {
    return this.channelMembers.keys();
  }

  hasChannel(channelId: string): boolean {
    return this.channelMembers.has(channelId);
  }

  size(): number {
    return this.entries.size;
  }

  private *entriesIn(channelId: string): Generator<Entry> {
    for (const key of this.channelMembers.get(channelId) ?? [])
      yield* this.userEntries.get(key) ?? [];
  }

  private membersOf(channelId: string): Set<string> {
    let members = this.channelMembers.get(channelId);
    if (!members) {
      members = new Set();
      this.channelMembers.set(channelId, members);
    }
    return members;
  }

  // The user stays in the channel's members while a connection of theirs is
  // in it; a channel with no member left is forgotten.
  private leaveIfNoneRemain(channelId: string, key: string): void {
    const members = this.channelMembers.get(channelId);
    if (!members) return;
    for (const entry of this.userEntries.get(key) ?? [])
      if (entry.channels.has(channelId)) return;
    members.delete(key);
    if (members.size === 0) this.channelMembers.delete(channelId);
  }
}
