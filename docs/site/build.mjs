import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";
import hljs from "highlight.js";
import { pages } from "./pages.mjs";
import { home, layout, icon } from "./layout.mjs";

const site = dirname(fileURLToPath(import.meta.url));
const root = join(site, "../..");
const destination = join(site, "dist");
const specFile = "packages/gateway/openapi.json";
const spec = JSON.parse(readFileSync(join(root, specFile), "utf8"));
const md = new MarkdownIt({ html: true });
const escape = md.utils.escapeHtml;
const repo = "https://github.com/Kithwire/kithwire";
const index = [];
const targets = new Map();
const references = [];

function slug(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}_\s-]/gu, "")
    .replace(/\s/g, "-");
}

function highlightCode(content, lang) {
  const body =
    lang && hljs.getLanguage(lang)
      ? hljs.highlight(content, { language: lang }).value
      : escape(content);
  return (
    '<div class="example"><div class="toolbar"><span>' +
    escape(lang || "text") +
    '</span><button class="copy" type="button" aria-label="Copy code">' +
    icon("copy") +
    "<span>Copy</span></button></div><pre><code>" +
    body +
    "</code></pre></div>"
  );
}

// Preserve relative navigation when dist is mounted under a path, or opened from disk.
function resolveLink(href, page) {
  if (/^[a-z]+:/i.test(href)) return href;
  const [path, fragment] = href.split("#");
  const file = path
    ? posix.join(posix.dirname(page.file), decodeURIComponent(path))
    : page.file;
  const dest = pages.find((p) => p.file === file);
  const hash = fragment ? "#" + fragment : "";
  if (dest) {
    references.push({ from: page.href, to: dest.href, fragment });
    return (page === dest ? "" : dest.href) + hash;
  }
  if (file === specFile) return "openapi.json" + hash;
  const local = join(root, file);
  if (!existsSync(local))
    throw Error(page.file + " links to missing source " + file);
  return (
    repo +
    "/" +
    (statSync(local).isDirectory() ? "tree" : "blob") +
    "/master/" +
    file +
    hash
  );
}

md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
  const t = tokens[i];
  t.attrSet("href", resolveLink(t.attrGet("href"), env.page));
  return renderer.renderToken(tokens, i, options);
};

md.renderer.rules.fence = (tokens, i) => {
  const { info, content } = tokens[i];
  const lang = info.split(/\s+/)[0];
  return highlightCode(content, lang);
};

md.renderer.rules.table_open = () => '<div class="table-wrap"><table>';
md.renderer.rules.table_close = () => "</table></div>";

const sourceText = (token) =>
  token.children
    ?.filter((t) => t.type === "text" || t.type === "code_inline")
    .map((t) => t.content)
    .join("") ?? token.content;

function article(page) {
  const raw = readFileSync(join(root, page.file), "utf8")
    .replace(/^## Table of Contents\n[\s\S]*?(?=^## )/m, "")
    .replace(/^---\s*$/gm, "");
  const env = { page };
  const tokens = md.parse(raw, env);
  const headings = [];
  const anchors = new Set();
  let section = { title: page.title, part: "", body: "", href: page.href };
  index.push(section);
  for (const [i, t] of tokens.entries()) {
    if (t.type === "inline") section.body += " " + sourceText(t);
    if (t.type !== "heading_open") continue;
    const label = sourceText(tokens[i + 1]);
    const base = slug(label);
    let id = base;
    for (let n = 1; anchors.has(id); n++) id = base + "-" + n;
    anchors.add(id);
    t.attrSet("id", id);
    if (t.tag === "h1") continue;
    if (t.tag === "h2") headings.push({ id, label });
    section = {
      title: page.title,
      part: label,
      body: "",
      href: page.href + "#" + id,
    };
    index.push(section);
  }
  targets.set(page.href, anchors);
  return { body: md.renderer.render(tokens, md.options, env), headings };
}

function endpointDetails(op) {
  const schema = op.requestBody?.content["application/json"]?.schema;
  const details = [
    ["Parameters", op.parameters?.map((p) => p.name + " (" + p.in + ")")],
    [
      "JSON body",
      Object.keys(schema?.properties ?? {}).map(
        (k) => k + (schema.required?.includes(k) ? " *" : ""),
      ),
    ],
    ["Responses", Object.keys(op.responses)],
  ];
  return details
    .filter(([, items]) => items?.length)
    .map(
      ([key, items]) =>
        "<dt>" + key + "</dt><dd>" + items.map(escape).join(", ") + "</dd>",
    )
    .join("");
}

function endpointList() {
  const groups = new Map();
  const headings = [];
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      const tag = op.tags[0];
      if (!groups.has(tag)) groups.set(tag, []);
      const name = method.toUpperCase() + " " + path;
      const id = slug(op.operationId);
      const fields = endpointDetails(op);
      groups
        .get(tag)
        .push(
          '<section class="endpoint" id="' +
            id +
            '"><h3><a href="#' +
            id +
            '"><b>' +
            method.toUpperCase() +
            "</b> " +
            escape(path) +
            "</a></h3><dl>" +
            fields +
            "</dl></section>",
        );
      index.push({
        title: "HTTP API",
        part: name,
        href: "api.html#" + id,
        body: op.operationId + " " + tag,
      });
    }
  }
  let body =
    '<h1>HTTP API</h1><p>This reference describes every REST route in the gateway specification, <a href="openapi.json" download>openapi.json</a>. An asterisk marks a required JSON field.</p>';
  for (const [id, items] of groups) {
    const label = (
      id[0].toUpperCase() +
      id.slice(1).replace(/[A-Z]/g, (x) => " " + x.toLowerCase())
    ).replace("Api ", "API ");
    headings.push({ id, label });
    body += '<h2 id="' + id + '">' + label + "</h2>" + items.join("");
  }
  return { body, headings };
}

function copyAssets(srcDir, dstDir) {
  if (!existsSync(srcDir)) return 0;
  mkdirSync(dstDir, { recursive: true });
  let count = 0;
  for (const entry of readdirSync(srcDir)) {
    const src = join(srcDir, entry);
    const dst = join(dstDir, entry);
    if (statSync(src).isFile()) {
      copyFileSync(src, dst);
      count++;
    }
  }
  return count;
}

const output = pages.map((page) => {
  const content = page.file
    ? article(page)
    : page.slug === "api"
      ? endpointList()
      : { body: home({ highlightCode }), headings: [] };
  return { page, html: layout(page, content) };
});

for (const { from, to, fragment } of references) {
  if (fragment && !targets.get(to)?.has(decodeURIComponent(fragment)))
    throw Error(from + " links to missing " + to + "#" + fragment);
}

mkdirSync(destination, { recursive: true });
for (const { page, html } of output)
  writeFileSync(join(destination, page.href), html);
for (const name of ["app.js", "style.css", "favicon.svg"])
  copyFileSync(join(site, name), join(destination, name));

const assetCount = copyAssets(
  join(site, "assets"),
  join(destination, "assets"),
);

for (const font of ["inter", "jetbrains-mono"]) {
  const dir = dirname(
    fileURLToPath(
      import.meta.resolve("@fontsource-variable/" + font + "/package.json"),
    ),
  );
  copyFileSync(
    join(dir, "files/" + font + "-latin-wght-normal.woff2"),
    join(destination, font + ".woff2"),
  );
  copyFileSync(join(dir, "LICENSE"), join(destination, font + "-LICENSE.txt"));
}

copyFileSync(join(root, specFile), join(destination, "openapi.json"));
writeFileSync(join(destination, ".nojekyll"), "");
writeFileSync(
  join(destination, "search.js"),
  "window.kithwireDocs=" + JSON.stringify(index) + ";\n",
);

console.log(
  `Built ${output.length} pages, ${assetCount} assets, and ${index.length} search entries in docs/site/dist. Checked ${references.length} guide links.`,
);
