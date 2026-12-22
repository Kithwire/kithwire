import { groups, pages } from "./pages.mjs";

const lines = {
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  next: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  prev: '<path d="M20 12H4m7 7-7-7 7-7"/>',
  external: '<path d="M6 18 18 6M7 6h11v11"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  moon: '<path d="M20.7 14A9 9 0 0 1 10 3.3 9 9 0 1 0 20.7 14Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m10 8h-2M12 22v-2M2 12h2M5 5l1.5 1.5M19 5l-1.5 1.5M5 19l1.5-1.5M19 19l-1.5-1.5"/>',
  close: '<path d="M5 5l14 14M5 19 19 5"/>',
  react:
    '<g stroke-width="1.3"><ellipse cx="12" cy="12" rx="11" ry="4.25"/><ellipse cx="12" cy="12" rx="11" ry="4.25" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="11" ry="4.25" transform="rotate(120 12 12)"/><circle cx="12" cy="12" r="1.35" fill="currentColor"/></g>',
  "react-native":
    '<rect x="5" y="2" width="14" height="20" rx="3"/><path d="M10 5h4M11 19h2"/><path d="M10 10 8 12l2 2m4-4 2 2-2 2"/>',
  ios: '<rect x="2" y="2" width="20" height="20" rx="5.5"/><path d="M7 17 14 6M10 6l7 11M5 14h14" stroke-width="2"/>',
  android:
    '<path d="M2 17a10 10 0 0 1 20 0ZM7 8 4.5 4M17 8l2.5-4"/><circle cx="8" cy="13" r=".6"/><circle cx="16" cy="13" r=".6"/>',
  layers: '<path d="m12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5"/>',
  code: '<path d="m7 7-5 5 5 5M17 7l5 5-5 5M14 4l-4 16"/>',
  theme:
    '<path d="M5 3h14a2 2 0 0 1 2 2v5H3V5a2 2 0 0 1 2-2ZM3 10v3h7v6a2 2 0 0 0 4 0v-6h7v-3M7 3v4M11 3v2"/>',
  spark:
    '<path d="M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7L12 3Z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z"/>',
  shield:
    '<path d="M12 3 4 6v6c0 5 3.4 8.5 8 10 4.6-1.5 8-5 8-10V6l-8-3Z"/><path d="m9 12 2 2 4-4"/>',
  server:
    '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><circle cx="7" cy="7" r=".6"/><circle cx="7" cy="17" r=".6"/>',
  webhook:
    '<circle cx="12" cy="5" r="2.5"/><circle cx="6" cy="17" r="2.5"/><circle cx="18" cy="17" r="2.5"/><path d="M10.7 7.2 7.2 14.8M13.3 7.2l3.5 7.6M8.5 17h7"/>',
  terminal:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m8 9 3 3-3 3m5 0h4"/>',
};

export function icon(id) {
  return (
    '<svg aria-hidden="true" class="icon ' +
    id +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">' +
    lines[id] +
    "</svg>"
  );
}

const escape = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const logo =
  '<svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#6955E5"/><g fill="#FFFFFF"><circle cx="9" cy="8.5" r="3.5"/><path d="M6 26v-5a8 8 0 0 1 8-8c4 0 6-3 6-7h6c0 5-2 8-5 10 3 2 5 5 5 10h-6c0-4-2-7-6-7a2 2 0 0 0-2 2v5Z"/></g></svg>';

function themeShot(lightSrc, darkSrc, alt) {
  return (
    `<img class="shot-light" src="${lightSrc}" alt="${escape(alt)}" loading="lazy">` +
    `<img class="shot-dark" src="${darkSrc}" alt="${escape(alt)}" loading="lazy">`
  );
}

const codeTabs = [
  {
    id: "backend",
    label: "Backend (Node)",
    lang: "ts",
    note: "Create users and channels from your server, then issue a short-lived session to each client.",
    code: `import { createKithwireServer } from "@kithwire/server";

const kithwire = createKithwireServer({
  baseUrl: process.env.KITHWIRE_GATEWAY_URL!,
  apiKey: process.env.KITHWIRE_API_KEY!,
  applicationId: "acme",
});

await kithwire.users.upsert(user.id, { nickname: user.name });
const channel = await kithwire.channels.create({
  type: "support",
  participants: [
    { userId: user.id, role: "customer" },
    { userId: "agent-eve", role: "agent" },
  ],
});
const { token } = await kithwire.users.sessions.issue(user.id);`,
  },
  {
    id: "react",
    label: "React",
    lang: "tsx",
    note: "Render a complete channel with history, file uploads, typing, agent Streams, and Action Cards.",
    code: `import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react";
import "@kithwire/chat-react/styles.css";

const client = createKithwireClient({
  url: "https://chat.example.com",
  getToken: () => fetch("/api/chat-session", { method: "POST" }).then(r => r.json()).then(d => d.token),
});

export function SupportChat({ userId, channelId }: { userId: string; channelId: string }) {
  return (
    <KithwireChatProvider client={client} userId={userId}>
      <div style={{ height: 640 }}>
        <KithwireChannel channelId={channelId} />
      </div>
    </KithwireChatProvider>
  );
}`,
  },
  {
    id: "rn",
    label: "React Native",
    lang: "tsx",
    note: "Write one TypeScript chat screen for iOS and Android. MMKV keeps the send queue on the device.",
    code: `import { MMKV } from "react-native-mmkv";
import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
  MMKVCacheAdapter,
} from "@kithwire/chat-react-native";

const client = createKithwireClient({
  url: "https://chat.example.com",
  storage: new MMKVCacheAdapter(new MMKV()),
  getToken: fetchSessionToken,
});

export function ChatScreen({ userId, channelId }: { userId: string; channelId: string }) {
  return (
    <KithwireChatProvider client={client} userId={userId}>
      <KithwireChannel channelId={channelId} />
    </KithwireChatProvider>
  );
}`,
  },
  {
    id: "ios",
    label: "iOS (Swift)",
    lang: "swift",
    note: "Add pure Swift targets for UIKit and SwiftUI with Swift Package Manager. No bridge is necessary.",
    code: `import KithwireChat
import KithwireChatUI

let storage = try FileCacheStorage(directory: userCacheDir)
let client = KithwireChatClient(
    baseURL: URL(string: "https://chat.example.com")!,
    storage: storage
) { try await sessionService.freshToken() }

try await client.connect(userId: currentUserId)
let screen = KithwireChannelViewController(client: client, channelId: channelId)
navigationController?.pushViewController(screen, animated: true)`,
  },
  {
    id: "android",
    label: "Android (Kotlin)",
    lang: "kotlin",
    note: "Build with Views or Jetpack Compose on API 24+. The client uses Kotlin coroutines and StateFlow.",
    code: `KithwireChat.init(applicationContext, object : KithwireChatAdapter {
    override val baseUrl = "https://chat.example.com"
    override val userId = signedInUserId
    override suspend fun tokenProvider() = sessionService.freshToken()
})

lifecycleScope.launch {
    KithwireChat.client.connect(signedInUserId)
    supportFragmentManager.beginTransaction()
        .replace(containerId, KithwireChannelFragment.Builder(channelId).build())
        .commit()
}`,
  },
];

const capabilities = [
  [
    "server",
    "Single-node Postgres gateway",
    "One Node.js process serves WebSocket, Client REST, the Admin API, and the Console. Postgres handles persistence and real-time delivery, so you have no Redis or separate broker to operate.",
    "operations.html",
    "Self-hosting",
  ],
  [
    "layers",
    "4 native & web UIKit SDKs",
    "React, React Native, Swift, and Kotlin each get a drop-in channel view and headless primitives. All four SDKs pass the same protocol fixtures.",
    "react.html",
    "Client SDKs",
  ],
  [
    "spark",
    "First-class AI agents",
    "An agent joins a channel as a participant and streams text, reasoning, and tool steps while it works. Action Cards ask people for decisions, and the gateway records each answer.",
    "agents.html",
    "Agent guide",
  ],
  [
    "shield",
    "Audited Console & RBAC",
    "Manage per-application operator roles, scoped kithwire_sk_ keys, and webhooks at /console. Every conversation read is logged before content is returned.",
    "console.html",
    "Admin Console",
  ],
  [
    "webhook",
    "Signed webhooks & S3 media",
    "Every webhook has an HMAC-SHA256 signature, and failed deliveries retry with exponential backoff. Clients upload directly to S3 or RustFS and download from presigned URLs that expire after 5 minutes.",
    "webhooks.html",
    "Webhooks",
  ],
  [
    "code",
    "Backend-owned access model",
    "Your server authenticates users, owns channel membership, and issues scoped session tokens. Clients never hold an API key, and they cannot list unauthorized channels.",
    "server.html",
    "Server SDK",
  ],
];

export function home({ highlightCode }) {
  const sdkCards = pages
    .filter((p) => p.detail)
    .map(
      (p) =>
        `<a class="sdk" href="${p.href}"><div class="badge">${icon(p.slug)}</div><div><strong>${p.title}</strong><span>${p.detail}</span></div>${icon("next")}</a>`,
    )
    .join("");

  const showcaseTabs = `
  <section class="showcase" data-tabs aria-label="Product screenshots">
    <div class="showcase-head">
      <div>
        <span class="kicker">What ships</span>
        <h2>Complete chat UI, native SDKs, and Admin Console</h2>
      </div>
      <div class="tablist" role="tablist" aria-label="Product surfaces">
        <button type="button" role="tab" id="tab-web" aria-controls="panel-web" aria-selected="true">Web &amp; AI Agents</button>
        <button type="button" role="tab" id="tab-mobile" aria-controls="panel-mobile" aria-selected="false" tabindex="-1">iOS, Android &amp; RN</button>
        <button type="button" role="tab" id="tab-console" aria-controls="panel-console" aria-selected="false" tabindex="-1">Admin Console</button>
      </div>
    </div>

    <div class="tabpanel" role="tabpanel" id="panel-web" aria-labelledby="tab-web">
      <figure class="shot-window">
        <div class="window-chrome" aria-hidden="true"><i></i><i></i><i></i><span>@kithwire/chat-react · Order #4821 · Support</span></div>
        ${themeShot("assets/web-light.png", "assets/web-dark.png", "Kithwire channel in React Web: a PDF attachment, reasoning and tool steps from the Eve AI Agent, a refund Action Card, and a read receipt")}
      </figure>
      <p class="shot-caption"><strong>React Web UIKit:</strong> One <code>&lt;KithwireChannel&gt;</code> renders S3 attachments, agent reasoning and tool steps, Action Cards, and read receipts. It follows light and dark themes automatically.</p>
    </div>

    <div class="tabpanel" role="tabpanel" id="panel-mobile" aria-labelledby="tab-mobile" hidden>
      <div class="phone-stage">
        <figure class="phone-card">
          <div class="phone-bezel">${themeShot("assets/ios-light.png", "assets/ios-dark.png", "Kithwire conversation in the native iOS SDK, with reasoning steps from an agent and an Action Card")}</div>
          <figcaption><strong>iOS (Swift)</strong><span>UIKit &amp; SwiftUI · SPM</span></figcaption>
        </figure>
        <figure class="phone-card">
          <div class="phone-bezel">${themeShot("assets/android-light.png", "assets/android-dark.png", "Kithwire conversation in the native Android SDK, with an interactive Action Card and delivery receipts")}</div>
          <figcaption><strong>Android (Kotlin)</strong><span>Views &amp; Jetpack Compose</span></figcaption>
        </figure>
        <figure class="phone-card">
          <div class="phone-bezel">${themeShot("assets/rn-light.png", "assets/rn-dark.png", "Kithwire conversation in the React Native SDK, with the same design tokens and Action Cards")}</div>
          <figcaption><strong>React Native</strong><span>Shared TypeScript UIKit</span></figcaption>
        </figure>
      </div>
      <p class="shot-caption"><strong>Native &amp; cross-platform parity:</strong> Every client follows one wire protocol and shares the <a href="themes.html">Standard theme</a>, offline send queue, and Action Card states.</p>
    </div>

    <div class="tabpanel" role="tabpanel" id="panel-console" aria-labelledby="tab-console" hidden>
      <figure class="shot-window">
        <div class="window-chrome" aria-hidden="true"><i></i><i></i><i></i><span>Kithwire Console · /console</span></div>
        ${themeShot("assets/console-light.png", "assets/console-dark.png", "Application overview in the Kithwire Admin Console: active users, channels, API keys, webhooks, and recent audit events")}
      </figure>
      <p class="shot-caption"><strong>Admin Console:</strong> Manage Applications, scoped API keys, signed webhooks, and RBAC operators at <code>/console</code>. The Console uses only the public Admin API, and the audit log records conversation reads.</p>
    </div>
  </section>`;

  const codePreview = `
  <section class="code-showcase" data-tabs aria-label="Integration examples">
    <div class="showcase-head">
      <div>
        <span class="kicker">Minimal surface</span>
        <h2>Connect your backend and render a channel</h2>
      </div>
      <div class="tablist" role="tablist" aria-label="SDK language">
        ${codeTabs
          .map(
            (t, idx) =>
              `<button type="button" role="tab" id="code-tab-${t.id}" aria-controls="code-panel-${t.id}" aria-selected="${idx === 0 ? "true" : "false"}"${idx === 0 ? "" : ' tabindex="-1"'}>${t.label}</button>`,
          )
          .join("")}
      </div>
    </div>
    ${codeTabs
      .map(
        (t, idx) =>
          `<div class="tabpanel" role="tabpanel" id="code-panel-${t.id}" aria-labelledby="code-tab-${t.id}"${idx === 0 ? "" : " hidden"}><p class="code-note">${t.note}</p>${highlightCode(t.code, t.lang)}</div>`,
      )
      .join("")}
  </section>`;

  const capCards = capabilities
    .map(
      ([ic, title, desc, href, cta]) =>
        `<a class="cap-card" href="${href}"><div class="cap-icon">${icon(ic)}</div><h3>${title}</h3><p>${desc}</p><span class="cap-link">${cta} ${icon("next")}</span></a>`,
    )
    .join("");

  const operateLinks = [
    [
      "quickstart",
      "terminal",
      "Local Quickstart",
      "Run Postgres, RustFS, the gateway, and the sample web client in five minutes.",
    ],
    [
      "server",
      "code",
      "Server SDK & Auth",
      "Create users and channels, and issue short-lived sessions from your backend.",
    ],
    [
      "agents",
      "spark",
      "AI Agents & Streams",
      "Stream reasoning and tool steps into a channel, and ask for decisions with Action Cards.",
    ],
    [
      "operations",
      "layers",
      "Self-hosting & Production",
      "Set up TLS, database roles, backups, and Prometheus metrics, and size your deployment.",
    ],
    [
      "api",
      "server",
      "HTTP API Reference",
      "Look up every Client REST and Admin API route, or download the OpenAPI specification.",
    ],
    [
      "protocol",
      "webhook",
      "Wire Protocol",
      "Read the contract for WebSocket frames, acknowledgements, idempotency, and replay after a reconnect.",
    ],
  ];

  return `
  <section class="hero">
    <span class="kicker">Self-hosted real-time messaging</span>
    <h1>Real-time messaging infrastructure you own.</h1>
    <p class="lead">A single WebSocket and REST gateway backed by Postgres and S3. Drop a complete chat UI into Web, React Native, iOS, and Android apps, stream live AI agent output, and manage every application from an audited Admin Console.</p>
    <div class="cta-row">
      <a class="primary" href="quickstart.html">Quickstart ${icon("next")}</a>
      <a class="secondary" href="api.html">HTTP API</a>
      <a class="secondary" href="operations.html">Self-hosting</a>
    </div>
    <dl class="facts" aria-label="Architecture highlights">
      <div><dt>Gateway</dt><dd>Single Node process · Postgres-backed · zero Redis</dd></div>
      <div><dt>Measured scale</dt><dd>1,000 msg/s · 50k active sockets on 2 vCPU / 2 GB</dd></div>
      <div><dt>Client SDKs</dt><dd>React · React Native · Swift (iOS) · Kotlin (Android)</dd></div>
      <div><dt>Governance</dt><dd>Scoped API keys · RBAC Console · fail-closed audit log</dd></div>
    </dl>
  </section>

  ${showcaseTabs}

  <section class="section-block">
    <span class="kicker">Architecture</span>
    <h2>Built for production messaging and agent workflows</h2>
    <div class="cap-grid">${capCards}</div>
  </section>

  ${codePreview}

  <section class="section-block">
    <span class="kicker">Client SDKs</span>
    <h2>Choose your platform</h2>
    <div class="grid">${sdkCards}</div>
  </section>

  <section class="section-block">
    <span class="kicker">Explore</span>
    <h2>Guides &amp; Reference</h2>
    <div class="guides guides-two">${operateLinks
      .map(
        ([slug, ic, label, desc]) =>
          `<a href="${slug}.html">${icon(ic)}<div><strong>${label}</strong><span>${desc}</span></div>${icon("next")}</a>`,
      )
      .join("")}</div>
  </section>`;
}

function pagination(page) {
  const n = pages.indexOf(page);
  const link = (p, prev) =>
    p
      ? `<a href="${p.href}"><small>${prev ? "Previous" : "Next"}</small><span>${prev ? icon("prev") : ""}${p.title}${prev ? "" : icon("next")}</span></a>`
      : "";
  return (
    '<nav class="paging" aria-label="More guides">' +
    link(pages[n - 1], true) +
    link(pages[n + 1], false) +
    "</nav>"
  );
}

export function layout(page, { body, headings }) {
  const nav = Object.entries(groups)
    .map(
      ([group, links]) =>
        `<div><strong>${group}</strong>${links.map(([slug, title]) => `<a href="${slug}.html" ${page.slug === slug ? 'aria-current="page"' : ""}>${title}</a>`).join("")}</div>`,
    )
    .join("");
  const toc = headings
    .map((h) => `<a href="#${h.id}">${escape(h.label)}</a>`)
    .join("");
  const overview = page.slug === "index";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${page.title} · Kithwire Docs</title>
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <link rel="icon" type="image/svg+xml" href="favicon.svg">
 <link rel="stylesheet" href="style.css"><script>try{document.documentElement.dataset.theme=localStorage.getItem("kw-docs-theme")||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light")}catch{}</script>
 <script defer src="search.js"></script><script defer src="app.js"></script></head><body>
 <a class="skip" href="#main-content">Skip to content</a>
 <header><div class="bar"><button class="mobile" aria-label="Open navigation" aria-controls="nav" aria-expanded="false">${icon("menu")}</button>
 <a href="index.html" class="brand">${logo}Kithwire <span>Docs</span></a>
 <button class="search" aria-label="Search docs">${icon("search")}<span>Search documentation</span><kbd>⌘ K</kbd></button>
 <a href="https://github.com/Kithwire/kithwire" class="repo">GitHub ${icon("external")}</a><button class="mode" aria-label="Switch theme">${icon("sun")}${icon("moon")}</button></div></header>
 <div class="shell ${overview ? "overview" : ""}"><nav class="rail" id="nav" aria-label="Documentation">${nav}</nav>
 <main id="main-content">${overview ? body : `<div class="kicker">${page.group}</div><article>${body}</article>${pagination(page)}`}</main>
 ${toc ? `<aside><strong>On this page</strong>${toc}</aside>` : ""}</div>
 <dialog aria-label="Search documentation"><div class="input">${icon("search")}<input aria-label="Search guides and API" placeholder="Search guides and API…" type="search" autocomplete="off"><button aria-label="Close search">${icon("close")}</button></div><div class="results"></div></dialog>
 </body></html>`;
}
