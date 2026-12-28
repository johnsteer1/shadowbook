"use client";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ChevronDown } from "lucide-react";
import type * as React from "react";
import { useId, useState } from "react";

interface CollapsibleSectionProps {
  /** Section heading displayed in the toggle header */
  title: React.ReactNode;
  /** Optional short supporting line shown under the title or inline */
  description?: React.ReactNode;
  /** Optional leading icon */
  icon?: React.ReactNode;
  /** Optional numeric or short badge count (tabular-nums) */
  count?: number | string;
  /** Optional right-aligned summary chips/badges shown next to the chevron */
  meta?: React.ReactNode;
  /** Uncontrolled initial open state (defaults to false for secondary disclosures) */
  defaultOpen?: boolean;
  /** Controlled open state */
  open?: boolean;
  /** Controlled change handler */
  onOpenChange?: (open: boolean) => void;
  /** Extra classes on the outer card container */
  className?: string;
  /** Extra classes on the content wrapper */
  contentClassName?: string;
  /** Extra classes on the header button */
  headerClassName?: string;
  /** Optional accessible label override */
  ariaLabel?: string;
  /** Semantic heading level wrapping the toggle button (defaults to h2) */
  headingLevel?: "h2" | "h3";
  children: React.ReactNode;
}

/**
 * Unified progressive-disclosure surface used across Shadowbook.
 * Uses explicit button + aria-expanded/aria-controls for crisp keyboard focus,
 * smooth compositor-only chevron rotation, and consistent Zinc institutional chrome.
 */
export function CollapsibleSection({
  title,
  description,
  icon,
  count,
  meta,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  className,
  contentClassName,
  headerClassName,
  ariaLabel,
  headingLevel = "h2",
  children,
}: CollapsibleSectionProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;
  const contentId = useId();
  const Heading = headingLevel;

  function handleToggle() {
    const next = !isOpen;
    if (!isControlled) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
  }

  return (
    <section
      className={cn(
        "rounded-lg border border-border bg-card text-card-foreground shadow-xs",
        className,
      )}
    >
      <Heading className="m-0">
        <button
          type="button"
          onClick={handleToggle}
          aria-expanded={isOpen}
          aria-controls={contentId}
          aria-label={ariaLabel}
          className={cn(
            "flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 sm:px-5",
            isOpen && "rounded-b-none",
            headerClassName,
          )}
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {icon ? <span className="shrink-0 text-zinc-700">{icon}</span> : null}
              <span className="text-sm font-semibold tracking-tight text-foreground">{title}</span>
              {count !== undefined ? (
                <Badge
                  variant="secondary"
                  className="px-1.5 py-0 font-mono text-[11px] tabular-nums"
                >
                  {count}
                </Badge>
              ) : null}
            </div>
            {description ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {meta ? <div className="flex items-center gap-1.5">{meta}</div> : null}
            <ChevronDown
              className={cn(
                "h-4 w-4 text-muted-foreground transition-transform duration-150",
                isOpen && "rotate-180",
              )}
              aria-hidden="true"
            />
          </div>
        </button>
      </Heading>

      {isOpen ? (
        <div id={contentId} className={cn("border-t border-border p-4 sm:p-5", contentClassName)}>
          {children}
        </div>
      ) : null}
    </section>
  );
}
