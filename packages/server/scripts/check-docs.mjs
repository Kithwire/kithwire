// Typechecks the TypeScript examples of this package's documentation against
// its source, so a renamed method or a changed type fails `pnpm typecheck`
// instead of misleading a reader. Every ```ts block of the files below is
// compiled as its own module; scripts/docs-prelude.d.ts declares what the
// examples leave to the reader (a client named `kithwire`, the host's own
// authentication and database). ```tsx blocks are client SDK code and are
// not checked here.
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(PACKAGE, "../..");
const PRELUDE = resolve(PACKAGE, "scripts/docs-prelude.d.ts");

// `only` limits a shared guide to the examples that use this package.
const DOCUMENTS = [
  { file: "packages/server/README.md" },
  { file: "docs/server-sdk.md" },
  { file: "docs/getting-started.md", only: /from "@kithwire\/server"/ },
];

const FENCE = /^```(\S*)\s*$/;

/** The ```ts blocks of a Markdown text, each with the line its code starts on. */
function typescriptBlocks(markdown) {
  const blocks = [];
  let open;
  markdown.split("\n").forEach((line, index) => {
    const fence = FENCE.exec(line);
    if (open === undefined) {
      if (fence) open = { language: fence[1], line: index + 2, lines: [] };
    } else if (fence) {
      if (open.language === "ts")
        blocks.push({ line: open.line, code: open.lines.join("\n") });
      open = undefined;
    } else open.lines.push(line);
  });
  return blocks;
}

// One virtual module per example, named after where the example is.
const examples = new Map();
for (const { file, only } of DOCUMENTS) {
  const blocks = typescriptBlocks(readFileSync(resolve(ROOT, file), "utf8"));
  const checked = blocks.filter(({ code }) => only?.test(code) ?? true);
  if (checked.length === 0) {
    console.error(`${file}: no TypeScript example to check`);
    process.exit(1);
  }
  for (const { line, code } of checked)
    examples.set(
      resolve(PACKAGE, `.docs/${file.replace(/\W/g, "-")}-${line}.ts`),
      {
        file,
        line,
        // The export makes the example a module: its names are its own, and it
        // may await at the top level.
        text: `${code}\nexport {};\n`,
      },
    );
}

const options = {
  strict: true,
  noUncheckedIndexedAccess: true,
  noEmit: true,
  skipLibCheck: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  types: ["node"],
  // The examples import the package by name and get its source.
  paths: {
    "@kithwire/server": [resolve(PACKAGE, "src/index.ts")],
    "@kithwire/server/webhooks": [resolve(PACKAGE, "src/webhooks.ts")],
  },
};

const host = ts.createCompilerHost(options);
const { fileExists, readFile, getSourceFile } = host;
host.getCurrentDirectory = () => PACKAGE;
host.fileExists = (path) => examples.has(path) || fileExists(path);
host.readFile = (path) => examples.get(path)?.text ?? readFile(path);
host.getSourceFile = (path, languageVersion, ...rest) => {
  const example = examples.get(path);
  return example
    ? ts.createSourceFile(path, example.text, languageVersion, true)
    : getSourceFile(path, languageVersion, ...rest);
};

const program = ts.createProgram([PRELUDE, ...examples.keys()], options, host);
const failures = ts.getPreEmitDiagnostics(program).map((diagnostic) => {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  const example = examples.get(diagnostic.file?.fileName);
  if (example === undefined || diagnostic.start === undefined) {
    const where = diagnostic.file
      ? `${relative(ROOT, diagnostic.file.fileName)}: `
      : "";
    return `${where}${message}`;
  }
  const { line } = diagnostic.file.getLineAndCharacterOfPosition(
    diagnostic.start,
  );
  return `${example.file}:${example.line + line}: ${message}`;
});

if (failures.length > 0) {
  console.error(failures.join("\n"));
  console.error(
    `\n${failures.length} error(s) in the documentation's TypeScript examples.`,
  );
  process.exit(1);
}
console.log(
  `${examples.size} TypeScript examples in ${DOCUMENTS.length} documents typecheck.`,
);
