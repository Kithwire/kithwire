import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseEnv } from "node:util";
import {
  replaceContainerPins,
  verifyContainerPins,
  verifyRegistryContainerPins,
} from "../rustfs-container-pins.mjs";

const versions = parseEnv(
  readFileSync(new URL("../rustfs-versions.env", import.meta.url), "utf8"),
);
const nodeVersion = readFileSync(
  new URL("../../.nvmrc", import.meta.url),
  "utf8",
).trim();
const fixtureToken = "fixture-anonymous-pull-token";

function registryFixture({ tokenResponse, manifestResponse } = {}) {
  const requests = [];
  const fetchRequest = async (input, options) => {
    const url = new URL(input);
    requests.push({ url, options });
    assert.equal(url.protocol, "https:");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    if (url.hostname === "auth.docker.io") {
      assert.equal(url.pathname, "/token");
      assert.equal(url.searchParams.get("service"), "registry.docker.io");
      assert.match(
        url.searchParams.get("scope"),
        /^repository:(library\/node|rustfs\/rustfs):pull$/,
      );
      return (
        tokenResponse?.(url, options) ?? Response.json({ token: fixtureToken })
      );
    }
    assert.equal(url.hostname, "registry-1.docker.io");
    assert.equal(options.method, "HEAD");
    assert.equal(options.headers.Authorization, `Bearer ${fixtureToken}`);
    assert.match(options.headers.Accept, /oci\.image\.index/);
    assert.match(options.headers.Accept, /manifest\.list/);
    const digest = url.pathname.startsWith("/v2/library/node/")
      ? versions.NODE_IMAGE_DIGEST
      : versions.RUSTFS_IMAGE_DIGEST;
    return (
      manifestResponse?.(url, options) ??
      new Response(null, { headers: { "Docker-Content-Digest": digest } })
    );
  };
  return { requests, fetchRequest };
}

test("official registry checks the exact Node and RustFS tags with anonymous pull scopes", async () => {
  const fixture = registryFixture();
  await verifyRegistryContainerPins(versions, nodeVersion, fixture);
  assert.deepEqual(
    fixture.requests
      .filter(({ url }) => url.hostname === "registry-1.docker.io")
      .map(({ url }) => url.pathname)
      .sort(),
    [
      `/v2/library/node/manifests/${nodeVersion}-alpine`,
      `/v2/rustfs/rustfs/manifests/${versions.RUSTFS_VERSION}`,
    ],
  );
});

test("a version bump retaining an old digest cannot pass the registry check", async () => {
  const dockerfile = readFileSync(
    new URL("../Rustfs.Dockerfile", import.meta.url),
    "utf8",
  );
  for (const [changedVersions, changedNode, changedRepository] of [
    [versions, "24.99.0", "library/node"],
    [{ ...versions, RUSTFS_VERSION: "1.99.0" }, nodeVersion, "rustfs/rustfs"],
  ]) {
    const generated = replaceContainerPins(
      dockerfile,
      changedVersions,
      changedNode,
    );
    verifyContainerPins(generated, changedVersions, changedNode);
    const fixture = registryFixture({
      manifestResponse(url) {
        if (url.pathname.startsWith(`/v2/${changedRepository}/`))
          return new Response(null, {
            headers: { "Docker-Content-Digest": `sha256:${"c".repeat(64)}` },
          });
      },
    });
    await assert.rejects(
      verifyRegistryContainerPins(changedVersions, changedNode, fixture),
      new RegExp(
        `${changedRepository}:.*pinned digest .*does not match tag digest`,
      ),
    );
  }
});

test("missing or malformed manifest digests fail explicitly", async () => {
  for (const digest of [null, "", "sha256:bad", `sha256:${"A".repeat(64)}`]) {
    const fixture = registryFixture({
      manifestResponse() {
        return new Response(null, {
          headers: digest === null ? {} : { "Docker-Content-Digest": digest },
        });
      },
    });
    await assert.rejects(
      verifyRegistryContainerPins(versions, nodeVersion, fixture),
      /Registry verification failed.*missing or malformed digest/,
    );
  }
});

test("unavailable tags, authorization failures and registry rate limits are errors", async () => {
  for (const status of [401, 404, 429, 503]) {
    const fixture = registryFixture({
      manifestResponse: () => new Response(null, { status }),
    });
    await assert.rejects(
      verifyRegistryContainerPins(versions, nodeVersion, fixture),
      new RegExp(`Docker Hub manifest lookup returned HTTP ${status}`),
    );
  }
  const fixture = registryFixture({
    tokenResponse: () => new Response(null, { status: 503 }),
  });
  await assert.rejects(
    verifyRegistryContainerPins(versions, nodeVersion, fixture),
    /Docker Hub token service returned HTTP 503/,
  );
});

test("malformed token responses never leak response bodies or tokens", async () => {
  for (const tokenResponse of [
    () => new Response(`invalid-json-${fixtureToken}`),
    () => Response.json({}),
    () => Response.json({ token: `${fixtureToken}\r\ninvalid` }),
    () => Response.json({ token: `${fixtureToken} with-space` }),
    () => Response.json({ token: "a".repeat(8_193) }),
  ]) {
    await assert.rejects(
      verifyRegistryContainerPins(
        versions,
        nodeVersion,
        registryFixture({ tokenResponse }),
      ),
      (error) => {
        assert.match(error.message, /token service returned/);
        assert.equal(error.message.includes(fixtureToken), false);
        return true;
      },
    );
  }
});

test("network failures and deadline expiry never count as verified pins", async () => {
  await assert.rejects(
    verifyRegistryContainerPins(versions, nodeVersion, {
      fetchRequest: async () => {
        throw new TypeError("fetch failed");
      },
    }),
    /Registry verification failed.*token service request failed \(TypeError\)/,
  );
  const keepAlive = setInterval(() => {}, 1_000);
  try {
    await assert.rejects(
      verifyRegistryContainerPins(versions, nodeVersion, {
        timeoutMs: 5,
        fetchRequest: async (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          }),
      }),
      /Registry verification failed.*TimeoutError/,
    );
  } finally {
    clearInterval(keepAlive);
  }
});

test("a NUL-containing token is rejected before native Headers can expose it", async () => {
  const malformed = `${fixtureToken}\u0000suffix`;
  assert.throws(
    () => new Headers({ Authorization: `Bearer ${malformed}` }),
    TypeError,
  );
  const fixture = registryFixture({
    tokenResponse: () => Response.json({ token: malformed }),
  });
  await assert.rejects(
    verifyRegistryContainerPins(versions, nodeVersion, fixture),
    (error) => {
      assert.match(error.message, /returned no valid pull token/);
      assert.equal(error.message.includes(fixtureToken), false);
      return true;
    },
  );
  assert.equal(
    fixture.requests.some(({ url }) => url.hostname === "registry-1.docker.io"),
    false,
  );
});

test("unexpected native fetch error text cannot disclose a bearer token", async () => {
  const malformed = `${fixtureToken}\u0000suffix`;
  const fixture = registryFixture({
    manifestResponse() {
      return new Headers({ Authorization: `Bearer ${malformed}` });
    },
  });
  await assert.rejects(
    verifyRegistryContainerPins(versions, nodeVersion, fixture),
    (error) => {
      assert.match(
        error.message,
        /manifest lookup request failed \(TypeError\)/,
      );
      assert.equal(error.message.includes(fixtureToken), false);
      return true;
    },
  );
});

test("malformed canonical pins are rejected before any network request", async () => {
  let called = false;
  await assert.rejects(
    verifyRegistryContainerPins(
      { ...versions, NODE_IMAGE_DIGEST: "sha256:bad" },
      nodeVersion,
      {
        fetchRequest: async () => {
          called = true;
        },
      },
    ),
    /NODE_IMAGE_DIGEST must pin a container manifest digest/,
  );
  assert.equal(called, false);
});

test("registry CLI failures preserve generated defaults and exit unsuccessfully", () => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "kithwire-rustfs-registry-")),
  );
  try {
    const scripts = join(root, "scripts");
    mkdirSync(scripts);
    const pinScript = join(scripts, "rustfs-container-pins.mjs");
    writeFileSync(
      pinScript,
      readFileSync(new URL("../rustfs-container-pins.mjs", import.meta.url)),
    );
    writeFileSync(
      join(scripts, "rustfs-versions.env"),
      readFileSync(new URL("../rustfs-versions.env", import.meta.url)),
    );
    writeFileSync(join(root, ".nvmrc"), "24.99.0\n");
    const dockerfilePath = join(scripts, "Rustfs.Dockerfile");
    const original = readFileSync(
      new URL("../Rustfs.Dockerfile", import.meta.url),
      "utf8",
    );
    writeFileSync(dockerfilePath, original);
    const preload = join(root, "registry-fixture.mjs");
    writeFileSync(
      preload,
      `globalThis.fetch = async (url) =>
      String(url).startsWith("https://auth.docker.io/")
        ? Response.json({ token: "${fixtureToken}" })
        : new Response(null, {
            headers: { "Docker-Content-Digest": "sha256:${"c".repeat(64)}" },
          });\n`,
    );
    const run = (...args) =>
      spawnSync(process.execPath, ["--import", preload, pinScript, ...args], {
        encoding: "utf8",
      });
    for (const args of [["--write"], ["--write", "--verify-registry"]]) {
      const write = run(...args);
      assert.equal(write.status, 1, write.stderr);
      assert.match(write.stderr, /pinned digest .*does not match tag digest/);
      assert.equal(readFileSync(dockerfilePath, "utf8"), original);
    }
    writeFileSync(
      dockerfilePath,
      replaceContainerPins(original, versions, "24.99.0"),
    );
    const offlineCheck = run("--check");
    assert.equal(offlineCheck.status, 0, offlineCheck.stderr);
    const onlineCheck = run("--check", "--verify-registry");
    assert.equal(onlineCheck.status, 1, onlineCheck.stderr);
    assert.match(
      onlineCheck.stderr,
      /pinned digest .*does not match tag digest/,
    );

    writeFileSync(
      preload,
      `globalThis.fetch = async () => {
      throw new TypeError("fixture registry outage");
    };\n`,
    );
    const outageCheck = run("--check");
    assert.equal(outageCheck.status, 0, outageCheck.stderr);
    const beforeWrite = readFileSync(dockerfilePath, "utf8");
    const outageWrite = run("--write");
    assert.equal(outageWrite.status, 1, outageWrite.stderr);
    assert.match(
      outageWrite.stderr,
      /token service request failed \(TypeError\)/,
    );
    assert.equal(readFileSync(dockerfilePath, "utf8"), beforeWrite);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
