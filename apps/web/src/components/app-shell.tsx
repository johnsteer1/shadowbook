"use client";

import { AccessGateControl } from "@/components/access-gate-control";
import { DeepResearchProvider, useDeepResearchStatus } from "@/components/deep-research-provider";
import { ScreenerProvider, useScreenerStatus } from "@/components/screener-provider";
import { cn } from "@/lib/utils";
import {
  Activity,
  BarChart3,
  BookOpen,
  Building2,
  Loader2,
  Radar,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type * as React from "react";

const NAV_ITEMS = [
  { href: "/", label: "Deal Twins", shortLabel: "Twins", icon: Building2 },
  { href: "/screen", label: "Red-Team Screener", shortLabel: "Screener", icon: ShieldAlert },
  { href: "/radar", label: "Alt-Data Radar", shortLabel: "Radar", icon: Radar },
  { href: "/guide", label: "Guide", shortLabel: "Guide", icon: BookOpen },
  { href: "/evals", label: "Evals & Economics", shortLabel: "Evals", icon: BarChart3 },
];

const CONTAINER_CLASS = "mx-auto w-full max-w-[1600px] px-4 sm:px-6 lg:px-8";

function AppShellInner({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { isStreaming, hasUnreadCompletion } = useScreenerStatus();
  const { activeSlugs: activeResearchSlugs, unreadSlugs: unreadResearchSlugs } =
    useDeepResearchStatus();
  const hasActiveResearch = activeResearchSlugs.length > 0;
  const hasUnreadResearch = unreadResearchSlugs.length > 0;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-md focus:border focus:border-border focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Skip to main content
      </a>

      <header className="no-print sticky top-0 z-40 border-b border-border bg-background">
        <div className={cn(CONTAINER_CLASS, "flex h-14 items-center justify-between gap-2")}>
          <div className="flex min-w-0 items-center gap-6">
            <Link
              href="/"
              className="flex shrink-0 items-center gap-2 font-semibold tracking-tight"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <Activity className="h-4 w-4" />
              </span>
              <span>Shadowbook</span>
              <span className="hidden rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-muted-foreground xl:inline-block">
                100% Public Data
              </span>
            </Link>

            <nav className="hidden items-center gap-1 lg:flex" aria-label="Main navigation">
              {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
                const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
                const isScreenerLink = href === "/screen";
                const isTwinsLink = href === "/";
                return (
                  <Link
                    key={href}
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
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
                    {isTwinsLink && hasActiveResearch ? (
                      <span
                        className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                        title="Deep research running in background"
                      >
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        Live
                      </span>
                    ) : null}
                    {isTwinsLink && !hasActiveResearch && hasUnreadResearch ? (
                      <span
                        className="inline-flex h-2 w-2 rounded-full bg-emerald-600"
                        title="Deep research result ready"
                        aria-label="Deep research result ready"
                      />
                    ) : null}
                  </Link>
                );
              })}
            </nav>
          </div>

          <AccessGateControl />
        </div>

        {/* Mobile & tablet portrait navigation strip (< lg) */}
        <nav
          className={cn(
            CONTAINER_CLASS,
            "flex items-center justify-between gap-0.5 border-t border-border/70 py-1.5 sm:gap-1 lg:hidden",
          )}
          aria-label="Mobile navigation"
        >
          {NAV_ITEMS.map(({ href, shortLabel, icon: Icon }) => {
            const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
            const isScreenerLink = href === "/screen";
            const isTwinsLink = href === "/";
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[11px] font-medium leading-none transition-colors sm:gap-1.5 sm:px-2.5 sm:py-1 sm:text-xs",
                  active
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{shortLabel}</span>
                {isScreenerLink && isStreaming ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-amber-700" />
                ) : null}
                {isScreenerLink && !isStreaming && hasUnreadCompletion ? (
                  <span className="inline-flex h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" />
                ) : null}
                {isTwinsLink && hasActiveResearch ? (
                  <>
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-amber-700" />
                    <span className="sr-only"> (deep research running)</span>
                  </>
                ) : null}
                {isTwinsLink && !hasActiveResearch && hasUnreadResearch ? (
                  <>
                    <span className="inline-flex h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" />
                    <span className="sr-only"> (deep research ready)</span>
                  </>
                ) : null}
              </Link>
            );
          })}
        </nav>
      </header>

      <main id="main-content" tabIndex={-1} className={cn(CONTAINER_CLASS, "py-5 sm:py-6")}>
        {children}
      </main>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <ScreenerProvider>
      <DeepResearchProvider>
        <AppShellInner>{children}</AppShellInner>
      </DeepResearchProvider>
    </ScreenerProvider>
  );
}
