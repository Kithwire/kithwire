import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  copyFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// dev-credentials.mjs creates or completes .env and validates it in one run.
for (const existing of [false, true])
  test(`setup ${existing ? "completes an existing" : "prepares a fresh"} configuration before invoking Compose`, () => {
    const root = mkdtempSync(join(tmpdir(), "kithwire-setup-regression-"));
    try {
      mkdirSync(join(root, "scripts"));
      mkdirSync(join(root, "bin"));
      copyFileSync(
        new URL("../dev-all.sh", import.meta.url),
        join(root, "scripts/dev-all.sh"),
      );
      if (existing) writeFileSync(join(root, ".env"), "PORT=3100\n");
      writeFileSync(
        join(root, "bin/node"),
        '#!/bin/bash\nif [ "$2" = "--check" ]; then echo check >> order; else echo configure >> order; touch .env; fi\n',
        { mode: 0o700 },
      );
      writeFileSync(
        join(root, "bin/docker"),
        "#!/bin/bash\necho compose >> order\nexit 73\n",
        { mode: 0o700 },
      );
      writeFileSync(join(root, "bin/pnpm"), "#!/bin/bash\nexit 0\n", {
        mode: 0o700,
      });
      const result = spawnSync(
        "/bin/bash",
        ["scripts/dev-all.sh", "--web-only"],
        {
          cwd: root,
          env: { ...process.env, PATH: join(root, "bin") + ":/usr/bin:/bin" },
          encoding: "utf8",
        },
      );
      assert.equal(result.status, 73);
      assert.equal(
        readFileSync(join(root, "order"), "utf8"),
        "configure\ncompose\n",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

test("legacy configuration is rejected without writing or replacing credentials", () => {
  const root = mkdtempSync(join(tmpdir(), "kithwire-config-regression-"));
  try {
    const fixture = "JWT_SECRET=obsolete-test-fixture\n";
    writeFileSync(join(root, ".env"), fixture);
    const result = spawnSync(
      process.execPath,
      [new URL("../dev-credentials.mjs", import.meta.url).pathname, "--check"],
      {
        cwd: root,
        env: {
          ...process.env,
          SESSION_SIGNING_KEYS: "",
        },
        encoding: "utf8",
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Configure valid SESSION_SIGNING_KEYS/);
    assert.equal(readFileSync(join(root, ".env"), "utf8"), fixture);
    assert.equal(existsSync(join(root, ".kithwire-services.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function runCheck(root, env) {
  return spawnSync(
    process.execPath,
    [new URL("../dev-credentials.mjs", import.meta.url).pathname, "--check"],
    { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" },
  );
}

test("a failed check names the setting and the gateway's reason", () => {
  const root = mkdtempSync(join(tmpdir(), "kithwire-config-reason-"));
  try {
    const shortKey = runCheck(root, {
      SESSION_SIGNING_KEYS: JSON.stringify({ active: "a", keys: { a: "x" } }),
    });
    assert.notEqual(shortKey.status, 0);
    assert.match(
      shortKey.stderr,
      /SESSION_SIGNING_KEYS: keys\.a must be at least 32 bytes/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a freshly generated configuration passes its own check", () => {
  const root = mkdtempSync(join(tmpdir(), "kithwire-config-fresh-"));
  const { SESSION_SIGNING_KEYS: _keys, ...env } = process.env;
  try {
    const script = new URL("../dev-credentials.mjs", import.meta.url).pathname;
    for (const args of [[script], [script, "--check"]]) {
      const result = spawnSync(process.execPath, args, {
        cwd: root,
        env,
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
