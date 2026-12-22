import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type PublicSeed, parsePublicSeed } from "./seed";

const examplesFile = (name: string) =>
  fileURLToPath(new URL(`../../${name}`, import.meta.url));

/** Private seed with session tokens: native samples and CI read it. Never bundle it. */
export const SEED_OUTPUT_PATH = examplesFile("seed-output.json");
/** The client-safe seed the web/RN apps bundle and the Node demos read. */
export const PUBLIC_SEED_PATH = examplesFile("seed-public.json");

export function readSeedFile(path = PUBLIC_SEED_PATH): PublicSeed {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    throw new Error(`${path} is missing. Run \`pnpm seed\`.`, { cause });
  }
  return parsePublicSeed(JSON.parse(text));
}
