import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  previousChannelIds,
  type SeedOutput,
  writeSeedFiles,
} from "../seed-files";

const CHANNEL = "aaaaaaaa-0000-4000-8000-000000000001";
const seed: SeedOutput = {
  applicationId: "demo",
  users: [
    { id: "alice", displayName: "Alice", token: "alice-session" },
    { id: "bob", displayName: "Bob", token: "bob-session" },
  ],
  agent: { userId: "agent-eve", displayName: "Eve", token: "agent-session" },
  channels: [{ id: CHANNEL, name: "Demo", type: "group" }],
  gatewayUrl: "http://localhost:3100",
  tokenBackendUrl: "http://localhost:3001",
};

let directory: string;
let paths: { privatePath: string; publicPath: string };
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "kithwire-seed-files-"));
  paths = {
    privatePath: join(directory, "seed-output.json"),
    publicPath: join(directory, "seed-public.json"),
  };
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("writeSeedFiles", () => {
  it("keeps every session out of the file the apps bundle", () => {
    writeSeedFiles(paths, seed);
    const bundled = readFileSync(paths.publicPath, "utf8");
    for (const token of ["alice-session", "bob-session", "agent-session"])
      expect(bundled).not.toContain(token);
    expect(JSON.parse(bundled).channels).toEqual(seed.channels);
  });

  it("keeps the sessions native samples and CI read in an owner-only private file", () => {
    writeFileSync(paths.privatePath, "{}", { mode: 0o644 });
    writeSeedFiles(paths, seed);
    expect(JSON.parse(readFileSync(paths.privatePath, "utf8"))).toEqual(seed);
    expect(statSync(paths.privatePath).mode & 0o777).toBe(0o600);
  });
});

describe("previousChannelIds", () => {
  const target = { applicationId: "demo", gatewayUrl: "http://localhost:3100" };

  it("adopts the channels a seed for the same application and gateway created", () => {
    writeSeedFiles(paths, seed);
    expect(previousChannelIds(paths.privatePath, target)).toEqual([CHANNEL]);
    expect(
      previousChannelIds(paths.privatePath, { ...target, applicationId: "x" }),
    ).toEqual([]);
  });

  it("adopts nothing without a previous seed", () => {
    expect(previousChannelIds(paths.privatePath, target)).toEqual([]);
  });

  it("refuses a corrupt previous seed instead of silently re-creating channels", () => {
    writeFileSync(paths.privatePath, "{not json");
    expect(() => previousChannelIds(paths.privatePath, target)).toThrow(
      /delete it/,
    );
  });
});
