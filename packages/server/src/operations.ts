import type { operations } from "./generated/admin-api";

/** An Admin API operation an API key can call, by its OpenAPI operation id. */
export type OperationId = keyof operations;

type JsonOf<Content> = Content extends {
  readonly content: { readonly "application/json": infer Body };
}
  ? Body
  : undefined;

type SuccessStatus = 200 | 201 | 204;

/** The JSON a success answers with; undefined for a 204. */
export type WireSuccess<Id extends OperationId> = {
  [Status in SuccessStatus & keyof operations[Id]["responses"]]: JsonOf<
    operations[Id]["responses"][Status]
  >;
}[SuccessStatus & keyof operations[Id]["responses"]];

/** The JSON request body; undefined when the operation takes none. */
export type WireBody<Id extends OperationId> = JsonOf<
  operations[Id]["requestBody"]
>;

/** The query parameters; `never` when the operation takes none. */
export type WireQuery<Id extends OperationId> = NonNullable<
  operations[Id]["parameters"]["query"]
>;

/** The path parameters besides the Application, which the client fills in. */
export type WirePath<Id extends OperationId> = Omit<
  operations[Id]["parameters"]["path"],
  "app"
>;

/**
 * Whether repeating the request leaves the Application as one request would
 * and is answered as one request would be, so a failed attempt may be
 * retried. The compiler requires an entry for every operation of the
 * generated contract.
 */
export const IDEMPOTENT = {
  // Reads. A Content read repeated within ten minutes records no second row.
  "application.get": true,
  "admin.getPolicy": true,
  "directory.getUser": true,
  "directory.listUsers": true,
  "directory.listSessions": true,
  "directory.getChannel": true,
  "directory.listChannels": true,
  "directory.listParticipants": true,
  "content.listMessages": true,
  "content.attachmentUrl": true,
  "content.listAuditEvents": true,
  "apiKeys.list": true,
  "webhooks.list": true,
  "webhooks.get": true,
  "webhooks.listDeliveries": true,
  "push.get": true,
  // Writes that set a value: the second request finds it already set.
  "application.update": true,
  "admin.putPolicy": true,
  "admin.upsertUser": true,
  "admin.userStatus": true,
  "admin.updateChannel": true,
  "admin.assignAdmin": true,
  "admin.removeAdmin": true,
  "apiKeys.update": true,
  // An endpoint's settings, set again; a request in flight for it is given
  // back and sent again, as after any change.
  "webhooks.update": true,
  // Settings, saved again.
  "push.save": true,
  // A POST, but an upsert keyed by Channel and User: re-adding a current
  // Participant changes nothing and never counts against the member limit.
  "admin.addMember": true,
  // Revocations and removals: what is gone stays gone, and the repeated
  // session revocation, Participant removal or Message deletion answers 204
  // again.
  "admin.revokeSession": true,
  "admin.revokeUserSessions": true,
  "admin.removeMember": true,
  "content.deleteMessage": true,
  // Each request creates something new: a session, a Channel, a key, a secret.
  "admin.issueSession": false,
  "admin.createChannel": false,
  "apiKeys.create": false,
  "apiKeys.roll": false,
  "webhooks.create": false,
  "webhooks.rollSecret": false,
  // A repeat after a redelivery that was already sent would send the event
  // once more.
  "webhooks.redeliver": false,
  // A repeat notifies the User again.
  "push.test": false,
  // A revoked key answers 404 to a second revocation, exactly as a key that
  // never existed does. A retry after an attempt that got through would turn
  // a success into KithwireNotFoundError, and reading that 404 as success would
  // hide a wrong key id. Sent once, a 404 always means "no such unrevoked key".
  "apiKeys.revoke": false,
  // Likewise a deleted endpoint, or push configuration, answers 404 to a
  // second deletion.
  "webhooks.remove": false,
  "push.remove": false,
} as const satisfies { readonly [Id in OperationId]: boolean };
