import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createExampleApiKey,
  EXAMPLE_API_KEY_GRANTS,
  readExampleApiKey,
  writeExampleApiKey,
} from "../example-api-key";

const SECRET = `kithwire_sk_${"a".repeat(43)}`;

let directory: string;
let path: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "kithwire-example-key-"));
  path = join(directory, "backend-api-key.json");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("the stored example API key", () => {
  it("is read back for its own Application only, from a private file", () => {
    writeExampleApiKey("demo", SECRET, path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readExampleApiKey("demo", path)).toBe(SECRET);
    expect(readExampleApiKey("other", path)).toBeUndefined();
  });

  it("is absent when the file is missing, unreadable or holds no key", () => {
    expect(readExampleApiKey("demo", path)).toBeUndefined();
    writeFileSync(path, "{not json");
    expect(readExampleApiKey("demo", path)).toBeUndefined();
    writeFileSync(path, JSON.stringify({ applicationId: "demo", secret: "x" }));
    expect(readExampleApiKey("demo", path)).toBeUndefined();
  });
});

describe("creating the example API key", () => {
  it("rolls the named key with the examples' grants and returns the printed secret", () => {
    const calls: string[][] = [];
    const secret = createExampleApiKey("demo", (command, args) => {
      calls.push([command, ...args]);
      return `> @kithwire/gateway apikey:create\n{"message":"API key examples rolled"}\n${SECRET}\n`;
    });
    expect(secret).toBe(SECRET);
    expect(calls).toEqual([
      [
        "pnpm",
        "--silent",
        "apikey:create",
        "demo",
        "examples",
        "--grants",
        EXAMPLE_API_KEY_GRANTS.join(","),
        "--roll",
      ],
    ]);
  });

  it("fails when the command prints no key", () => {
    expect(() => createExampleApiKey("demo", () => "nothing\n")).toThrow(
      "printed no API key",
    );
  });
});
