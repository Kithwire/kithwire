import type { ReactNode } from "react";
import "@fontsource-variable/inter";
import "@kithwire/chat-react/styles.css";
import "./globals.css";

export const metadata = {
  title: "Kithwire Chat — Web Example",
  description: "Reference implementation for @kithwire/chat-react",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
