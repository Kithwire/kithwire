import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PAIRS, SDK_SOURCES, TRANSLUCENCY } from "../design/contrast-pairs.mjs";
import {
  composite,
  contrastRatio,
  evaluatePairs,
  findTranslucency,
  renderedPair,
  translucencyProblems,
} from "../design/contrast.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { palettes } = JSON.parse(
  readFileSync(join(root, "docs/design/theme-palettes.json"), "utf8"),
);

test("composites a translucent colour over its background in sRGB", () => {
  assert.equal(composite("#000000", 0.5, "#FFFFFF"), "#808080");
  assert.equal(composite("#123456", 1, "#FFFFFF"), "#123456");
  assert.equal(composite("#123456", 0, "#ABCDEF"), "#ABCDEF");
});

test("measures a translucent foreground as rendered, not as its opaque token", () => {
  const palette = { muted: "#55504B", incoming: "#EDEAE6", surface: "#FFFFFF" };
  const opaque = contrastRatio(palette.muted, palette.incoming);
  const dimmed = renderedPair(palette, {
    fg: "muted",
    bg: "incoming",
    fgAlpha: 0.5,
  });
  assert.ok(opaque >= 4.5);
  assert.ok(contrastRatio(dimmed.foreground, dimmed.background) < 4.5);
  const [row] = evaluatePairs({ light: palette }, [
    { fg: "muted", bg: "incoming", min: 4.5, fgAlpha: 0.5 },
  ]);
  assert.equal(row.pass, false);
});

test("measures an element's own opacity over what is behind it", () => {
  const palette = { a: "#000000", b: "#FFFFFF", over: "#FFFFFF" };
  const { foreground, background } = renderedPair(palette, {
    fg: "a",
    bg: "b",
    group: { alpha: 0.5, over: "over" },
  });
  assert.equal(foreground, "#808080");
  assert.equal(background, "#FFFFFF");
});

function sources(files) {
  const dir = mkdtempSync(join(tmpdir(), "kithwire-translucency-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

test("finds translucent text and control drawing in every SDK language", () => {
  const dir = sources({
    "web/a.css": ".x:disabled { opacity: 0.5; }\n.y { color: #0008; }\n",
    "rn/b.tsx": "const s = { streaming: { opacity: 0.7 } };\n",
    "ios/c.swift":
      "label.backgroundColor = c.withAlphaComponent(0.12)\nview.alpha = enabled ? 1 : 0.5\n",
    "android/d.kt": "send.alpha = if (enabled) 1f else 0.5f\nsend.alpha = 1f\n",
    "web/__tests__/ignored.test.tsx": "const s = { opacity: 0.1 };\n",
  });
  const found = findTranslucency(dir, ["web", "rn", "ios", "android"]).map(
    (f) => `${f.file}:${f.line}`,
  );
  assert.deepEqual(found.sort(), [
    "android/d.kt:1",
    "ios/c.swift:1",
    "ios/c.swift:2",
    "rn/b.tsx:1",
    "web/a.css:1",
    "web/a.css:2",
  ]);
});

test("refuses undeclared translucency, mismatched alpha and stale declarations", () => {
  const pairs = [
    { id: "p", fg: "a", bg: "b", min: 4.5, group: { alpha: 0.85, over: "b" } },
  ];
  const findings = [
    { file: "x.tsx", line: 1, text: "pressed: { opacity: 0.8 }" },
    { file: "y.css", line: 2, text: "opacity: 0.5;" },
  ];
  const problems = translucencyProblems(
    findings,
    [
      { file: "x.tsx", contains: "opacity: 0.8", pair: "p" },
      { file: "z.css", contains: "opacity: 0", reason: "gone" },
    ],
    pairs,
  );
  assert.equal(problems.length, 3);
  assert.match(
    problems[0],
    /x\.tsx:1 draws alpha 0\.8 but pair p checks 0\.85/,
  );
  assert.match(problems[1], /y\.css:2 draws translucency/);
  assert.match(problems[2], /Stale translucency declaration: z\.css/);
});

test("every declared pair of the Standard theme meets WCAG 2.2 AA as rendered", () => {
  const failing = evaluatePairs(palettes, PAIRS)
    .filter((row) => !row.pass)
    .map(
      (row) =>
        `${row.appearance} ${row.pair.id} ${row.ratio.toFixed(2)} < ${row.pair.min}`,
    );
  assert.deepEqual(failing, []);
});

test("SDK component code draws no undeclared translucency", () => {
  assert.deepEqual(
    translucencyProblems(
      findTranslucency(root, SDK_SOURCES),
      TRANSLUCENCY,
      PAIRS,
    ),
    [],
  );
});
