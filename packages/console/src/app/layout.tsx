import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@kithwire/chat-react/styles.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { strings } from "@/strings";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: strings.product,
  robots: { index: false, follow: false },
};

// Pre-paint appearance sync: avoids light/dark FOUC on reload.
// The gateway's console-headers.ts automatically SHA-256 hashes inline scripts.
const THEME_BOOTSTRAP_SCRIPT = `(function(){try{var k="kithwire-console-theme",s=localStorage.getItem(k),p=s==="light"||s==="dark"||s==="system"?s:"system",d=p==="dark"||(p==="system"&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches),r=document.documentElement;r.classList.toggle("dark",d);r.style.colorScheme=d?"dark":"light";r.dataset.kithwireAppearance=p;}catch(e){}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
      </head>
      <body className="min-h-screen">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
