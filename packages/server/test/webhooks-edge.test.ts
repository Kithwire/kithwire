import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build } from "tsup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

interface WebhooksModule {
  verifyWebhookSignature(check: {
    secret: string;
    header: string;
    body: string;
    now: number;
  }): Promise<boolean>;
}

// The vector in docs/webhooks.md.
const DELIVERY = {
  secret: "whsec_dGVzdC1zZWNyZXQtZm9yLWRvY3M",
  header:
    "t=1700000000,v1=546b7111333db66c14a96831a7bf9b6b265b05e4558dbe1978069f42cf16dcad",
  body: '{"id":"7b0c7a52-6d0e-4a61-9d0c-2f1f8a3b9c11","type":"message.new"}',
  now: 1_700_000_000_000,
};

// An edge runtime has Web Crypto and TextEncoder, and no Node modules, no
// `process` and no `Buffer`. The built `@kithwire/server/webhooks` runs in a
// context that holds nothing else.
describe("@kithwire/server/webhooks as built", () => {
  let directory = "";
  let webhooks: WebhooksModule | undefined;
  const required: string[] = [];

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "kithwire-server-webhooks-"));
    await build({
      config: false,
      entry: { webhooks: here("../src/webhooks.ts") },
      format: ["cjs"],
      outDir: directory,
      dts: false,
      silent: true,
    });
    const source = await readFile(join(directory, "webhooks.js"), "utf8");
    const module = { exports: {} };
    const context = createContext({
      module,
      exports: module.exports,
      require: (name: string) => {
        required.push(name);
        throw new Error(`no module ${name} on the edge`);
      },
      crypto: globalThis.crypto,
      TextEncoder,
    });
    runInContext(source, context);
    webhooks = module.exports as WebhooksModule;
  }, 60_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("verifies a delivery with Web Crypto alone", async () => {
    await expect(webhooks?.verifyWebhookSignature(DELIVERY)).resolves.toBe(
      true,
    );
    await expect(
      webhooks?.verifyWebhookSignature({ ...DELIVERY, body: "{}" }),
    ).resolves.toBe(false);
  });

  it("requires no module", () => {
    expect(required).toEqual([]);
  });
});
