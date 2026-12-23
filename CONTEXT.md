# Kithwire

Kithwire is a generic framework for real-time messaging. It manages channels, messages, participants, and files, and product teams add business meaning on top.

## Language

### Core

**Channel**:
A container for a conversation, with a free-form `type` and a set of Participants. Users list only their authorized memberships through `GET /chat/v1/channels` unless the Application policy denies `channel.list`. Operators list all Application Channels through the Console.
_Avoid_: Thread, room, conversation

**Participant**:
The membership of a User in a Channel, with a free-form `role` and metadata. Kithwire never interprets the role.
_Avoid_: Member, user (when you mean membership)

**Message**:
A durable entry in the history of a Channel. Each Message has a server id and a `clientMsgId` that the client generates.
_Avoid_: Post, chat, event

**Custom Card**:
A Message of type `custom`. Its `customType` selects a renderer that the product supplies through the Card Registry.
_Avoid_: Widget, block, rich message

### Agents

**Agent**:
A Participant that software controls, such as an Eve session. The gateway treats an Agent as a normal Participant. The Agent flag exists only for rendering.
_Avoid_: Bot, assistant, AI user

**Stream**:
The ephemeral output of an Agent turn before a Message exists. Kithwire never saves a Stream. The final Message has the same `clientMsgId` and replaces it.
_Avoid_: Draft, turn, partial, delta

**Kind**:
The category of content in a Stream: `text`, `reasoning`, or `activity`.
_Avoid_: Part, type, channel

**Card Action**:
The response of a Participant to a Custom Card. The gateway routes the response and records it on the card under the reserved `metadata._actions` key.
_Avoid_: Callback, button click, interaction

**Agent Input**:
A Custom Card that an Agent sends when it cannot continue without a human answer, such as an approval or a choice.
_Avoid_: Approval, prompt, HITL

### Operations

**Operator**:
A person who manages a Kithwire deployment through the Console, with a role for each Application. An Operator is never a User or a Participant.
_Avoid_: Admin (that is a Channel admin), staff, superuser

**Console**:
The management UI of a Kithwire deployment. It is one client of the Admin API.
_Avoid_: Dashboard, admin panel

**Admin API**:
The public, versioned API that manages the Applications, Users, Channels, and Messages of a deployment. The Console does all its work through this API.
_Avoid_: Platform API, internal API

**Deployment owner**:
An Operator who holds every permission on every Application. Only a Deployment owner can create Applications and manage other Operators. A deployment always keeps at least one enabled owner.
_Avoid_: Root, superadmin

**Console session**:
The signed-in state of an Operator in the Console. It is never valid for chat.
_Avoid_: Operator token, admin session

**Webhook endpoint**:
A URL on a product backend that receives the events of one Application. Kithwire sends each event with HTTP POST and signs the request with the secret of that endpoint.
_Avoid_: Push URL, callback URL, hook

**Webhook event**:
A record of one change in an Application, such as a new Message, a Card Action, or a new member. Its id stays the same across endpoints and retries.
_Avoid_: Notification (that is the Postgres NOTIFY), push

**Webhook delivery**:
The work to send one Webhook event to one Webhook endpoint. Kithwire retries until the endpoint accepts the event. A delivery becomes dead-lettered when its retries run out or when it waits past the retention period.
_Avoid_: Push, callback

**Subscription boundary**:
The time from which a Webhook endpoint receives events. It starts when you last enabled the endpoint and subscribed it to the event type. For content, it starts when you last turned on `include_content`. Kithwire compares this time with the time of the event, never with the time of the send.
_Avoid_: Dispatch time, configuration at send

**Handoff**:
The last check before a Webhook delivery leaves the gateway. The claim must still be valid, and the endpoint must be enabled and unchanged. A change that you save before the Handoff stops the request. A later change does not.
_Avoid_: Claim time (the claim comes earlier)

**Offline push**:
An alert on the devices of a member who was offline when a Message arrived. Kithwire sends it through the Firebase project of the Application. A product can also send it from its own server, because `message.new` lists the offline members.
_Avoid_: Webhook delivery (that goes to a server), Notification alone (that is the Postgres NOTIFY)

**Push device**:
One installed app that a User registered for Offline push. Its Firebase registration token identifies it, and it belongs to the User who registered it last.
_Avoid_: Subscriber, endpoint, client

**Content read**:
Any read of Message bodies or an attachment through the Admin API, by an Operator or an API key. It needs the `messages.read` permission. The server, never the client, records who read which Channel.
_Avoid_: Impersonation, access

## Identity terms

- **Application:** The product boundary for users, channels, sessions, policies, and API keys.
- **API key:** A named, revocable credential that lets a backend act on one Application with chosen grants. When you roll a key, Kithwire replaces the secret and keeps the name, grants, and history. _Avoid_: service, token, client secret.
- **Session:** A Kithwire HS256 credential with a revocable database row. By default, a Session expires after seven days.
- **Channel admin:** A boolean grant that does not depend on roles. An API key or an Operator gives it through the Admin API (`admins.assign`). The creator of a client channel also receives it.
- **Rate limit multiplier:** A whole number (1–100, default 1) on a User. It multiplies every per-User rate limit and never a per-Channel limit, so a backend can let one Agent serve many Channels. Kithwire never infers it from metadata or role. To change it, you need both `users.rate_limits` and `users.write`. _Avoid_: agent limit, priority.
