import { AppShell } from "@/components/app-shell";
import type { Metadata, Viewport } from "next";
import type * as React from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Shadowbook — Real Estate Deal Intelligence & Alt-Data Agent",
  description:
    "Open-source, 100% public-data always-on real estate Deal Digital Twins, red-team screener, and alt-data radar.",
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
