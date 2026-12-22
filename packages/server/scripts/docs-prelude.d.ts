// What the documentation's examples leave to the reader: a client, and the
// host application's own code. scripts/check-docs.mjs compiles every example
// against these declarations.

/** A client, as `createKithwireServer` returns it. */
declare const kithwire: import("@kithwire/server").KithwireServer;

/** The host's own authentication: who is signed in, if anyone. */
declare function currentUser(
  request: Request,
): Promise<{ id: string; displayName: string; avatarUrl: string } | null>;

/** The host's own database. */
declare const db: {
  tickets: {
    update(id: string, changes: { channelId: string }): Promise<void>;
  };
};

declare const channelId: string;
declare const userId: string;
declare const keyId: string;

/** The host's own moderation rule. */
declare function isAbusive(content: string | null): boolean;

/** The host's own store for a webhook endpoint's signing secret. */
declare function saveSecret(endpointId: string, secret: string): Promise<void>;

/** The host's own push service. */
declare function sendPush(eventId: string, userIds: string[]): Promise<void>;
