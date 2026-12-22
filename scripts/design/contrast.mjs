// Contrast arithmetic and the translucency lint behind check-contrast.mjs.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const HEX = /^#[0-9A-Fa-f]{6}$/;

function channels(hex, label) {
  if (typeof hex !== "string" || !HEX.test(hex))
    throw new Error(
      `${label} must be a 6-digit #RRGGBB colour, got ${JSON.stringify(hex)}`,
    );
  return hex
    .slice(1)
    .match(/../g)
    .map((value) => Number.parseInt(value, 16));
}

const toHex = (rgb) =>
  `#${rgb
    .map((value) => Math.round(value).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;

/** `foreground` drawn at `alpha` over opaque `background`, blended in sRGB as browsers and native toolkits do. */
export function composite(foreground, alpha, background) {
  const f = channels(foreground, "foreground");
  const b = channels(background, "background");
  return toHex(f.map((value, i) => value * alpha + b[i] * (1 - alpha)));
}

export function luminance(hex, label = "colour") {
  const [r, g, b] = channels(hex, label)
    .map((value) => value / 255)
    .map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

export function contrastRatio(a, b) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * The colours a pair renders as. `fgAlpha` draws the foreground translucent
 * over its background; `group` draws both at `group.alpha` over `group.over`
 * (an element's own opacity). Role names resolve through the palette.
 */
export function renderedPair(palette, pair) {
  const role = (name) => {
    const value = palette[name];
    if (value === undefined) throw new Error(`Unknown palette role ${name}`);
    return value;
  };
  let foreground = role(pair.fg);
  let background = role(pair.bg);
  if (pair.fgAlpha !== undefined)
    foreground = composite(foreground, pair.fgAlpha, background);
  if (pair.group) {
    const over = role(pair.group.over);
    foreground = composite(foreground, pair.group.alpha, over);
    background = composite(background, pair.group.alpha, over);
  }
  return { foreground, background };
}

export function evaluatePairs(palettes, pairs) {
  const rows = [];
  for (const [appearance, palette] of Object.entries(palettes))
    for (const pair of pairs) {
      const { foreground, background } = renderedPair(palette, pair);
      const ratio = contrastRatio(foreground, background);
      rows.push({
        appearance,
        pair,
        foreground,
        background,
        ratio,
        pass: ratio >= pair.min,
      });
    }
  return rows;
}

// Lines that draw something translucent, per source language. Each finding must
// be declared: either as a composited pair the checker measures, or as
// decorative with a reason (never text or a control boundary).
const PATTERNS = {
  css: [
    /opacity\s*:\s*(0?\.\d+|0)\b/,
    /#(?:[0-9a-fA-F]{4}|[0-9a-fA-F]{8})\b/,
    /\b(?:rgba|hsla)\(/,
  ],
  ts: [
    /opacity\s*:\s*(0?\.\d+|0)\b/,
    /["'`]#(?:[0-9a-fA-F]{4}|[0-9a-fA-F]{8})["'`]/,
    /\b(?:rgba|hsla)\(/,
  ],
  swift: [
    /withAlphaComponent\(/,
    /\.(?:alpha|opacity)\s*=(?!=)(?!\s*(?:1|1\.0)\b)/,
    /\balpha:\s*(0?\.\d+|0)\b/,
  ],
  kotlin: [
    /\balpha\s*=(?!=)(?!\s*(?:1f|1\.0f|255)\b)/,
    /\bsetAlpha\(/,
    /\bsetAlphaComponent\(/,
    /\bColor\.argb\(/,
  ],
};
const LANGUAGES = {
  ".css": "css",
  ".ts": "ts",
  ".tsx": "ts",
  ".swift": "swift",
  ".kt": "kotlin",
};

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "test") continue;
      yield* files(path);
    } else yield path;
  }
}

/** Every translucent draw in the given source directories (tests excluded). */
export function findTranslucency(rootDir, dirs) {
  const findings = [];
  for (const dir of dirs)
    for (const path of files(join(rootDir, dir))) {
      const language = LANGUAGES[path.slice(path.lastIndexOf("."))];
      if (!language || /\.test\.tsx?$/.test(path)) continue;
      const lines = readFileSync(path, "utf8").split("\n");
      lines.forEach((text, index) => {
        if (PATTERNS[language].some((pattern) => pattern.test(text)))
          findings.push({
            file: relative(rootDir, path),
            line: index + 1,
            text: text.trim(),
          });
      });
    }
  return findings;
}

const alphaLiteral = (text) => {
  const match = text.match(/(?<![\w.])(0?\.\d+)f?\b/);
  return match ? Number(match[1]) : undefined;
};

/**
 * Problems with the findings against their declarations: undeclared translucency,
 * a declared pair whose alpha no longer matches the source, stale declarations.
 */
export function translucencyProblems(findings, declarations, pairs) {
  const problems = [];
  const used = new Set();
  for (const finding of findings) {
    const matches = declarations.filter(
      (d) => d.file === finding.file && finding.text.includes(d.contains),
    );
    if (matches.length !== 1) {
      problems.push(
        `${finding.file}:${finding.line} draws translucency (${finding.text}); ${matches.length === 0 ? "declare it as a composited pair or as decorative in scripts/design/contrast-pairs.mjs" : "it matches several declarations"}`,
      );
      continue;
    }
    const declaration = matches[0];
    used.add(declaration);
    if (declaration.pair === undefined) continue;
    const pair = pairs.find((p) => p.id === declaration.pair);
    const declared = pair?.fgAlpha ?? pair?.group?.alpha;
    if (!pair)
      problems.push(
        `${finding.file}:${finding.line} names unknown pair ${declaration.pair}`,
      );
    else if (declared !== alphaLiteral(finding.text))
      problems.push(
        `${finding.file}:${finding.line} draws alpha ${alphaLiteral(finding.text)} but pair ${pair.id} checks ${declared}`,
      );
  }
  for (const declaration of declarations)
    if (!used.has(declaration))
      problems.push(
        `Stale translucency declaration: ${declaration.file} "${declaration.contains}"`,
      );
  return problems;
}
