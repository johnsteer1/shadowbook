"use client";

import { AccessGateControl } from "@/components/access-gate-control";
import { ScreenerProvider, useScreener } from "@/components/screener-provider";
import { cn } from "@/lib/utils";
import { Activity, BarChart3, Building2, Loader2, Radar, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type * as React from "react";

const NAV_ITEMS = [
  { href: "/", label: "Showcase Twins", shortLabel: "Twins", icon: Building2 },
  { href: "/screen", label: "Red-Team Screener", shortLabel: "Screener", icon: ShieldAlert },
  { href: "/radar", label: "Alt-Data Radar", shortLabel: "Radar", icon: Radar },
  { href: "/evals", label: "Evals & Economics", shortLabel: "Evals", icon: BarChart3 },
];

function AppShellInner({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { isStreaming, hasUnreadCompletion } = useScreener();

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="no-print sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-6">
            <Link
              href="/"
              className="flex shrink-0 items-center gap-2 font-semibold tracking-tight"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <Activity className="h-4 w-4" />
              </span>
              <span>Shadowbook</span>
              <span className="hidden rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-muted-foreground sm:inline-block">
                100% Public Data
              </span>
            </Link>

            <nav className="hidden items-center gap-1 md:flex" aria-label="Main navigation">
              {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
                const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
                const isScreenerLink = href === "/screen";
                return (
                  <Link
                    key={href}
                    href={href}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                      active
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    {label}
                    {isScreenerLink && isStreaming ? (
                      <span
                        className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                        title="Public screen running in background"
                      >
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        Live
                      </span>
                    ) : null}
                    {isScreenerLink && !isStreaming && hasUnreadCompletion ? (
                      <span
                        className="inline-flex h-2 w-2 rounded-full bg-emerald-600"
                        title="Public screen ready"
                        aria-label="Public screen ready"
                      />
                    ) : null}
                  </Link>
                );
              })}
            </nav>
          </div>

          <AccessGateControl />
        </div>

        {/* Mobile navigation strip (< md) */}
        <nav
          className="flex items-center gap-1 overflow-x-auto border-t border-border/70 px-3 py-1.5 md:hidden"
          aria-label="Mobile navigation"
        >
          {NAV_ITEMS.map(({ href, shortLabel, icon: Icon }) => {
            const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
            const isScreenerLink = href === "/screen";
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  active
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {shortLabel}
                {isScreenerLink && isStreaming ? (
                  <Loader2 className="h-3 w-3 animate-spin text-amber-700" />
                ) : null}
                {isScreenerLink && !isStreaming && hasUnreadCompletion ? (
                  <span className="inline-flex h-1.5 w-1.5 rounded-full bg-emerald-600" />
                ) : null}
              </Link>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <ScreenerProvider>
      <AppShellInner>{children}</AppShellInner>
    </ScreenerProvider>
  );
}
