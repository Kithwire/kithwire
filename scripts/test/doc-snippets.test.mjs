import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// Every TypeScript block in these documents is, verbatim, a file or a
// `// #region` of a file in the directories next to it. `pnpm typecheck`
// compiles those files with the example apps, so a snippet that stops
// compiling against the SDKs fails CI instead of misleading a reader.
// Documents that also show `@kithwire/server` code check only their `tsx`
// blocks here: `packages/server/scripts/check-docs.mjs` compiles their `ts`.
const documents = {
  "README.md": {
    directories: [
      "examples/web/snippets/root-readme",
      "examples/react-native/src/snippets/root-readme",
    ],
  },
  "docs/getting-started.md": {
    directories: [
      "examples/web/snippets/getting-started",
      "examples/react-native/src/snippets/getting-started",
    ],
    languages: "tsx",
  },
  "packages/server/README.md": {
    directories: ["examples/web/snippets/server-readme"],
    languages: "tsx",
  },
  "docs/react-web-integration.md + docs/react-web-reference.md": {
    files: ["docs/react-web-integration.md", "docs/react-web-reference.md"],
    directories: ["examples/web/snippets/web-guide"],
  },
  "packages/react/README.md": "examples/web/snippets/react-readme",
  "packages/core/README.md": "examples/web/snippets/core-readme",
  "docs/react-native-integration.md + docs/react-native-reference.md": {
    files: [
      "docs/react-native-integration.md",
      "docs/react-native-reference.md",
    ],
    directories: ["examples/react-native/src/snippets/native-guide"],
  },
  "packages/react-native/README.md":
    "examples/react-native/src/snippets/native-readme",
};

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

/** Removes the indentation every non-blank line shares. */
function dedent(text) {
  const lines = text.split("\n");
  const indents = lines
    .filter((line) => line.trim() !== "")
    .map((line) => line.length - line.trimStart().length);
  const shared = Math.min(...indents);
  return lines.map((line) => line.slice(shared)).join("\n");
}

/** A fixture's regions, or the whole file when it marks none. */
function snippetsOf(source) {
  const regions = [
    ...source.matchAll(
      /^[ \t]*\/\/ #region [^\n]*\n([\s\S]*?)^[ \t]*\/\/ #endregion/gm,
    ),
  ].map((match) => dedent(match[1]));
  return regions.length > 0 ? regions : [source];
}

function fixturesIn(directory) {
  const names = readdirSync(new URL(directory, root)).sort();
  for (const name of names)
    assert.match(name, /\.tsx?$/, `${directory}/${name} is not typechecked`);
  return names.flatMap((name) => snippetsOf(read(`${directory}/${name}`)));
}

for (const [label, mapping] of Object.entries(documents)) {
  const {
    files = [label],
    directories,
    languages = "tsx|ts|typescript",
  } = typeof mapping === "string" ? { directories: [mapping] } : mapping;
  const directory = directories.join(", ");
  test(`every TypeScript block in ${label} is a typechecked fixture`, () => {
    const texts = files.map(read);
    const fixtures = directories.flatMap(fixturesIn);
    const blocks = texts.flatMap((text) =>
      [
        ...text.matchAll(
          new RegExp(`\`\`\`(?:${languages})\n([\\s\\S]*?)\`\`\``, "g"),
        ),
      ].map((match) => match[1]),
    );
    assert.ok(blocks.length > 0, `${label} shows no TypeScript`);
    for (const block of blocks)
      assert.ok(
        fixtures.includes(block),
        `${label} shows code that is no fixture in ${directory}:\n${block}`,
      );
    for (const fixture of fixtures)
      assert.ok(
        blocks.includes(fixture),
        `${directory} holds a fixture ${label} does not show:\n${fixture}`,
      );
    for (const [idx, text] of texts.entries())
      assert.equal(
        /```(jsx|js|javascript)\n/.test(text),
        false,
        `${files[idx]}: code in another script language would not be typechecked`,
      );
  });
}
