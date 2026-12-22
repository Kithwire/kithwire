// Shared by the local native fixture scripts: the seeded sessions, signed-in
// REST calls and uploads against a real gateway, and the seed files they write.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tsImport } from "tsx/esm/api";

const repoFile = (path) =>
  fileURLToPath(new URL(`../../${path}`, import.meta.url));

/** The private seed `pnpm seed` writes: sessions included. */
export const SEED_OUTPUT_PATH = repoFile("examples/seed-output.json");
/** Ignored copies the native samples bundle. */
export const NATIVE_SAMPLE_SEEDS = [
  repoFile("examples/ios/seed.json"),
  repoFile("packages/android/sample/src/main/assets/seed.json"),
];
/** Ignored copy the Swift gateway tests read. */
export const NATIVE_TEST_SEED = repoFile(
  "packages/ios/Tests/KithwireChatTests/Resources/seed.json",
);

export function readSeedOutput() {
  let seed;
  try {
    seed = JSON.parse(readFileSync(SEED_OUTPUT_PATH, "utf8"));
  } catch (cause) {
    throw new Error(`${SEED_OUTPUT_PATH} is unreadable. Run \`pnpm seed\`.`, {
      cause,
    });
  }
  sessionOf(seed, seed.agent?.userId);
  return seed;
}

/** The seeded session of a human or the Agent; a missing one is an error. */
export function sessionOf(seed, userId) {
  const token =
    seed.agent?.userId === userId
      ? seed.agent.token
      : seed.users?.find((user) => user.id === userId)?.token;
  if (typeof token !== "string" || token === "")
    throw new Error(`No seeded session for ${userId}. Run \`pnpm seed\`.`);
  return token;
}

/** REST calls and uploads signed in as a seeded identity. */
export function createFixtureClient(seed) {
  async function request(path, body, userId = "alice") {
    const response = await fetch(`${seed.gatewayUrl}/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionOf(seed, userId)}`,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return response.json();
  }
  /** Presign, PUT the bytes to storage, and return the attachment to send. */
  async function upload(channelId, { name, mime, bytes }, userId = "alice") {
    const meta = { file_name: name, mime_type: mime, file_size: bytes.length };
    const signed = await request(`channels/${channelId}/uploads`, meta, userId);
    const put = await fetch(signed.upload_url, {
      method: "PUT",
      headers: { "Content-Type": mime },
      body: bytes,
    });
    if (!put.ok)
      throw new Error(`Upload of ${name}: ${put.status} ${await put.text()}`);
    return { ...meta, storage_key: signed.storage_key };
  }
  return { request, upload };
}

export function writeNativeSeeds(seed, paths) {
  for (const path of paths) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(seed, null, 2)}\n`);
  }
}

/** Rewrites the private seed and the public one the apps read, together. */
export async function writeSeedOutput(seed) {
  const { writeSeedFiles } = await tsImport(
    "../../examples/scripts/src/seed-files.ts",
    import.meta.url,
  );
  const { PUBLIC_SEED_PATH } = await tsImport(
    "../../examples/shared/src/node.ts",
    import.meta.url,
  );
  writeSeedFiles(
    { privatePath: SEED_OUTPUT_PATH, publicPath: PUBLIC_SEED_PATH },
    seed,
  );
}

/** A minimal valid one-page PDF (Helvetica) with an accurate xref table. */
export function minimalPdf({ width, height, content }) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(out));
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
}
