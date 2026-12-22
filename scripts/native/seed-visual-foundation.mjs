// Non-destructive real-gateway fixture for #52. Requires seeded local users and object storage.
// Creates a NEW channel every run, appends it to the ignored sample seed, never deletes history.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import WebSocket from "ws";
import {
  createFixtureClient,
  minimalPdf,
  readSeedOutput,
  sessionOf,
  writeSeedOutput,
} from "./fixture-seed.mjs";

const root = new URL("../../", import.meta.url);
const seed = readSeedOutput();
const fixture = JSON.parse(
  readFileSync(new URL("docs/design/fixtures/conversation.json", root)),
);
const userIdOf = { Alice: "alice", Bob: "bob", Eve: seed.agent.userId };
const fixtureClient = createFixtureClient(seed);
const request = (path, body, who = "Alice") =>
  fixtureClient.request(path, body, userIdOf[who]);
const channel = await request("channels", {
  type: "group",
  metadata: { name: "Friday plans" },
  participants: Object.entries(userIdOf).map(([name, userId]) => ({
    user_id: userId,
    role: "member",
    metadata: name === "Eve" ? { agent: true } : {},
  })),
});
const attachment = (name, mime, bytes) =>
  fixtureClient.upload(channel.id, { name, mime, bytes });
const image = await attachment(
  "Trail.png",
  "image/png",
  readFileSync(new URL("docs/design/fixtures/trail.png", root)),
);
const document = await attachment(
  "Friday trail and meeting details.pdf",
  "application/pdf",
  minimalPdf({
    width: 360,
    height: 220,
    content:
      "BT /F1 16 Tf 30 150 Td (Friday trail and meeting details) Tj 0 -30 Td (Meet at 10:30 by the north entrance.) Tj ET",
  }),
);
let completedId;
for (const m of fixture) {
  const body = {
    client_msg_id: randomUUID(),
    type: "text",
    content: m.text ?? "",
  };
  if (m.type === "image" || m.type === "file")
    Object.assign(body, {
      type: "file",
      attachments: [m.type === "image" ? image : document],
    });
  if (m.type === "link")
    Object.assign(body, {
      type: "custom",
      custom_type: "link_preview",
      metadata: {
        url: "https://example.com/trail",
        title: "The lakeside trail",
        description:
          "A gentle loop with a lookout and places to stop along the way.",
      },
    });
  if (m.type === "agent")
    Object.assign(body, {
      content: "The route and meeting time are ready.",
      metadata: {
        agent: true,
        reasoning:
          "Leave enough time for a break without making the afternoon feel rushed.",
        activity: [
          { id: "route", label: "Route reviewed", status: "done" },
          { id: "time", label: "Meeting time checked", status: "done" },
        ],
      },
    });
  if (m.type === "completed" || m.type === "pending")
    Object.assign(body, {
      type: "custom",
      custom_type: "action_card",
      metadata:
        m.type === "completed"
          ? {
              title: "Meet at 10:30?",
              body: "North entrance, by the information board.",
              actions: [
                { id: "confirm", label: "Confirmed" },
                { id: "later", label: "Suggest another time" },
              ],
            }
          : {
              title: "Reserve a table for lunch?",
              body: "We can book for 12:30, or decide after the walk.",
              actions: [
                { id: "book", label: "Book a table" },
                { id: "flexible", label: "Keep it flexible" },
              ],
            },
    });
  const result = await request(
    `channels/${channel.id}/messages`,
    body,
    m.sender,
  );
  if (m.type === "completed") completedId = result.id;
}
// Complete the card through the real protocol, preserving server ownership of _actions.
const ws = new WebSocket(`${seed.gatewayUrl.replace(/^http/, "ws")}/ws`, [
  "kithwire",
  `kithwire-token.${sessionOf(seed, "bob")}`,
]);
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    ws.close();
    reject(new Error("Card acknowledgement timeout"));
  }, 10000);
  ws.on("error", reject);
  ws.on("message", (bytes) => {
    const frame = JSON.parse(String(bytes));
    if (frame.type === "connection.established")
      ws.send(
        JSON.stringify({
          type: "card.action",
          ref: "visual-foundation",
          channel_id: channel.id,
          message_id: completedId,
          action: "confirm",
          data: {},
        }),
      );
    if (frame.type === "card.ack") {
      clearTimeout(timer);
      resolve();
    } else if (frame.type === "error") {
      clearTimeout(timer);
      reject(new Error(frame.message));
    }
  });
});
ws.close();
seed.channels.push({ id: channel.id, name: "Friday plans", type: "group" });
await writeSeedOutput(seed);
console.log(
  `Created 20-message fixture in channel ${channel.id}. Run node scripts/native/prepare-samples.mjs and restart the samples to refresh their channel list.`,
);
