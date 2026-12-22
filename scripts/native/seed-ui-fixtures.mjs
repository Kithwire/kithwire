// Local, real-gateway visual QA data. Requires the existing dev seed, services, RustFS and ffmpeg.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import {
  createFixtureClient,
  minimalPdf,
  NATIVE_SAMPLE_SEEDS,
  readSeedOutput,
  writeNativeSeeds,
} from "./fixture-seed.mjs";
const seed = readSeedOutput();
const { request, upload: uploadAsset } = createFixtureClient(seed);
const crc = (bytes) => {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let n = 0; n < 8; n++)
      value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
};
const REVIEW_BLUE = [41, 82, 209];
const WHITE = [255, 255, 255];
const PAPER = [225, 234, 248];

/** A white card with three blue text bars on a pale background. */
function reviewPixel(x, y) {
  const card = x > 40 && x < 560 && y > 40 && y < 280;
  if (!card) return PAPER;
  const inRow =
    (y > 85 && y < 110) || (y > 155 && y < 171) || (y > 205 && y < 221);
  return inRow && x > 75 && x < (y < 130 ? 310 : 510) ? REVIEW_BLUE : WHITE;
}

function png() {
  const width = 600,
    height = 320;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      raw.set(reviewPixel(x, y), y * (width * 3 + 1) + x * 3 + 1);
  const chunk = (type, data) => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(data.length);
    const bytes = Buffer.concat([Buffer.from(type), data]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc(bytes));
    return Buffer.concat([header, bytes, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const pdf = () =>
  minimalPdf({
    width: 612,
    height: 792,
    content:
      "0.16 0.32 0.82 rg 0 680 612 112 re f\nBT /F1 26 Tf 1 1 1 rg 40 724 Td (Kithwire - UI review) Tj ET\nBT /F1 16 Tf 0.1 0.1 0.1 rg 40 625 Td (Native document preview) Tj 0 -35 Td (Image, PDF, video and document attachments.) Tj ET",
  });
function docx() {
  const entries = {
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml":
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Kithwire native UI review notes</w:t></w:r></w:p></w:body></w:document>',
  };
  const local = [],
    central = [];
  let offset = 0;
  for (const [path, value] of Object.entries(entries)) {
    const name = Buffer.from(path),
      data = Buffer.from(value),
      checksum = crc(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50);
    head.writeUInt16LE(20, 4);
    head.writeUInt32LE(checksum, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(name.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(checksum, 16);
    directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    local.push(head, name, data);
    central.push(directory, name);
    offset += head.length + name.length + data.length;
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(3, 8);
  end.writeUInt16LE(3, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
const assets = mkdtempSync(join(tmpdir(), "kithwire-ui-"));
const image = png();
writeFileSync(join(assets, "review.png"), image);
writeFileSync(join(assets, "review.pdf"), pdf());
writeFileSync(join(assets, "review.docx"), docx());
execFileSync("ffmpeg", [
  "-hide_banner",
  "-loglevel",
  "error",
  "-f",
  "lavfi",
  "-i",
  "color=c=0x2952d1:s=480x270:d=2",
  "-c:v",
  "libx264",
  "-pix_fmt",
  "yuv420p",
  "-movflags",
  "+faststart",
  join(assets, "review.mp4"),
]);
const channels = [];
for (const name of ["Cards", "Files", "Agent", "Empty"]) {
  const participants = [
    { user_id: "alice", role: "member" },
    { user_id: "bob", role: "member" },
  ];
  // Native clients render activity only for a sender marked as an Agent in this channel.
  if (name === "Agent")
    participants.push({
      user_id: seed.agent.userId,
      role: "agent",
      metadata: { agent: true },
    });
  const channel = await request("channels", {
    type: "group",
    metadata: { name: `UI Review · ${name}` },
    participants,
  });
  channels.push({ id: channel.id, name: `UI Review · ${name}` });
}
async function message(channel, content, options = {}, sender = "alice") {
  return request(
    `channels/${channel.id}/messages`,
    {
      client_msg_id: randomUUID(),
      type: "text",
      content,
      ...options,
    },
    sender,
  );
}
async function upload(channel, name, mime) {
  const attachment = await uploadAsset(channel.id, {
    name,
    mime,
    bytes: readFileSync(join(assets, name)),
  });
  return message(channel, name, { type: "file", attachments: [attachment] });
}
const card = channels[0],
  files = channels[1],
  agent = channels[2];
await message(card, "Project overview", {
  type: "custom",
  custom_type: "link_preview",
  metadata: {
    title: "A clearer conversation",
    description: "Review the files and next steps in one place.",
    url: "https://example.com",
  },
});
const action = await message(card, "Ready for review", {
  type: "custom",
  custom_type: "action_card",
  metadata: {
    title: "Review the latest draft",
    body: "The updated notes are ready. Would you like to approve them or request changes?",
    actions: [
      { id: "approve", label: "Approve draft" },
      { id: "changes", label: "Request changes" },
    ],
  },
});
await message(card, "Unknown cards keep their content readable.", {
  type: "custom",
  custom_type: "future_card",
});
// `visible_to` is a rendering hint: Bob still receives this message.
await message(card, "Card rendered for Alice only", {
  type: "custom",
  custom_type: "action_card",
  metadata: {
    visible_to: ["alice"],
    title: "Review for Alice",
    actions: [{ id: "ok", label: "Confirm" }],
  },
});
const photo = await upload(files, "review.png", "image/png");
const document = await upload(files, "review.pdf", "application/pdf");
const video = await upload(files, "review.mp4", "video/mp4");
const office = await upload(
  files,
  "review.docx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
);
await message(
  agent,
  "I’ve prepared a summary of the review.",
  {
    metadata: {
      reasoning:
        "I checked the shared notes, compared the latest changes, and grouped the next steps so the team can review them together.",
      activity: [
        { id: "read", label: "Read shared notes", status: "done" },
        { id: "check", label: "Check latest changes", status: "running" },
        { id: "wait", label: "Prepare next steps", status: "pending" },
        {
          id: "optional",
          label: "Optional source unavailable",
          status: "error",
        },
      ],
    },
  },
  seed.agent.userId,
);
const output = {
  ...seed,
  channels: [
    ...seed.channels.filter((c) => !c.name.startsWith("UI Review")),
    ...channels,
  ],
  uiReview: {
    channels,
    actionId: action.id,
    photoId: photo.id,
    pdfId: document.id,
    videoId: video.id,
    officeId: office.id,
    assets,
  },
};
writeNativeSeeds(output, NATIVE_SAMPLE_SEEDS);
writeFileSync(
  join(assets, "review-seed.json"),
  JSON.stringify(output, null, 2),
);
console.log(
  `UI review channels prepared; sample credentials remain ignored. Local fixtures: ${assets}`,
);
