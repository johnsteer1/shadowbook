"use client";

import { Badge } from "@/components/ui/badge";
import { ArrowRight, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

const STORAGE_KEY = "shadowbook_intro_dismissed_v1";

interface HomeOrientationStripProps {
  featuredTwinSlug?: string | null;
  featuredTwinName?: string | null;
}

interface OrientationStep {
  title: string;
  href: string;
  description: string;
}

/**
 * Compact, dismissible "Start Here" orientation for cold visitors.
 * Zero auth and zero tour libraries: dismissal is remembered in localStorage
 * (try/catch guarded for private browsing / blocked storage).
 */
export function HomeOrientationStrip({
  featuredTwinSlug,
  featuredTwinName,
}: HomeOrientationStripProps) {
  // Hydration-safe: render expanded on SSR + first client paint, then collapse in
  // useEffect for visitors who previously dismissed it.
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(STORAGE_KEY) === "1") {
        setDismissed(true);
      }
    } catch {
      // Storage unavailable (private browsing) — keep the expanded orientation visible.
    }
  }, []);

  function persistDismissed(next: boolean) {
    try {
      if (next) {
        window.localStorage.setItem(STORAGE_KEY, "1");
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Storage unavailable — dismissal still applies for this session.
    }
  }

  function handleDismiss() {
    setDismissed(true);
    persistDismissed(true);
  }

  function handleReopen() {
    setDismissed(false);
    persistDismissed(false);
  }

  if (dismissed) {
    return (
      <div className="no-print flex min-h-8 items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-1">
        <p className="min-w-0 truncate text-xs text-muted-foreground">
          First visit? Zero VDRs, zero logins — 100% public CRE deal data.
        </p>
        <button
          type="button"
          onClick={handleReopen}
          className="inline-flex shrink-0 cursor-pointer items-center rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        >
          Show 30-second orientation
        </button>
      </div>
    );
  }

  const steps: OrientationStep[] = [
    {
      title: "1. Inspect a Live Deal Twin",
      href: featuredTwinSlug ? `/twins/${featuredTwinSlug}` : "/screen",
      description: featuredTwinName
        ? `Open ${featuredTwinName} to see falsifiable IC hypotheses, probability history, and cited filings.`
        : "Click any deal below to see falsifiable IC hypotheses, live probability curves, and cited public filings.",
    },
    {
      title: "2. Read a 60s Red-Team Screen",
      href: "/screen",
      description:
        "See an agent red-team a public deal's underwriting in 60s. Archived screens are open to read without unlocking.",
    },
    {
      title: "3. Why This Paradigm?",
      href: "/guide",
      description:
        "Screen vs. Deal Twin, Deal Ontology, 4-part Hypothesis Test, and how this differs from ChatGPT & CoStar.",
    },
  ];

  return (
    <section
      aria-label="Start here orientation"
      className="no-print rounded-lg border border-border border-l-2 border-l-emerald-600 bg-card px-3.5 py-2.5 shadow-xs sm:px-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Badge
            variant="success"
            className="shrink-0 px-1.5 py-0 font-mono text-[10px] uppercase tracking-wider"
          >
            Start Here
          </Badge>
          <p className="min-w-0 text-[13px] font-medium leading-snug text-foreground">
            AI-native public-data red-teaming &amp; continuous thesis monitoring for CRE deals —
            zero VDRs, zero logins.
          </p>
          <span className="text-xs text-muted-foreground">
            Open to explore read-only — no account needed.
          </span>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss 30-second orientation"
          className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-3">
        {steps.map((step) => (
          <Link
            key={step.title}
            href={step.href}
            className="group flex min-w-0 flex-col gap-0.5 rounded-md border border-border bg-background px-2.5 py-1.5 transition-colors hover:border-emerald-600/50 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
          >
            <span className="flex items-center justify-between gap-2 text-[13px] font-semibold leading-snug text-foreground">
              <span className="min-w-0">{step.title}</span>
              <ArrowRight
                className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                aria-hidden="true"
              />
            </span>
            <span className="text-xs leading-snug text-muted-foreground">{step.description}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
