"use client";

import {
  formatPercent,
  formatSignedDelta,
  formatTimestamp,
  parsePublicCitations,
  severityBadgeVariant,
} from "@/components/twins/formatters";
import { AgentProse } from "@/components/ui/agent-prose";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ApiSchemas } from "@/lib/api/client";
import {
  cleanCitationExcerpt,
  formatSourceDomain,
  looksLikeRawScrapeDump,
} from "@/lib/text-format";
import { cn } from "@/lib/utils";
import { ChevronRight, ExternalLink, Radio } from "lucide-react";
import { useMemo, useState } from "react";

export type SeverityFilter = "all" | "critical" | "alert" | "watch" | "info";

const SEVERITY_FILTERS: readonly SeverityFilter[] = ["all", "critical", "alert", "watch", "info"];

const DEFAULT_VISIBLE_EVENTS = 6;

interface EventTimelineProps {
  events: ApiSchemas["EventSummary"][];
  /** Controlled severity filter (URL-synced by parent workspace). */
  severityFilter?: SeverityFilter;
  onSeverityChange?: (value: SeverityFilter) => void;
}

function formatTriageStatus(raw: string): string {
  const cleaned = raw.replace(/_/g, " ").trim();
  if (!cleaned) return "";
  return cleaned
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

export function EventTimeline({ events, severityFilter, onSeverityChange }: EventTimelineProps) {
  const [internalFilter, setInternalFilter] = useState<SeverityFilter>("all");
  const [showAll, setShowAll] = useState(false);

  const activeFilter = severityFilter ?? internalFilter;

  function handleFilterChange(level: SeverityFilter) {
    setShowAll(false);
    if (onSeverityChange) {
      onSeverityChange(level);
    }
    if (severityFilter === undefined) {
      setInternalFilter(level);
    }
  }

  const severityCounts = useMemo(() => {
    const counts: Record<string, number> = { all: events.length };
    for (const event of events) {
      const key = event.severity.toLowerCase();
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [events]);

  const filteredEvents = useMemo(() => {
    if (activeFilter === "all") return events;
    return events.filter((event) => event.severity.toLowerCase() === activeFilter);
  }, [events, activeFilter]);

  const visibleEvents = showAll ? filteredEvents : filteredEvents.slice(0, DEFAULT_VISIBLE_EVENTS);
  const hiddenCount = filteredEvents.length - visibleEvents.length;

  return (
    <Card>
      <CardHeader className="space-y-3 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base">
              <Radio className="h-4 w-4 shrink-0 text-muted-foreground" />
              Live Event Timeline
            </CardTitle>
            <CardDescription className="mt-0.5 text-xs">
              Chronological feed of triaged monitor signals and deep-research public filings.
            </CardDescription>
          </div>
          <Badge variant="outline" className="shrink-0 tabular-nums">
            {events.length} signals
          </Badge>
        </div>

        {events.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {SEVERITY_FILTERS.map((level) => {
              const count = severityCounts[level] ?? 0;
              if (level !== "all" && count === 0) return null;
              const active = activeFilter === level;
              return (
                <button
                  key={level}
                  type="button"
                  onClick={() => handleFilterChange(level)}
                  aria-pressed={active}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <span>{level}</span>
                  <span className="tabular-nums opacity-80">{count}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </CardHeader>

      <CardContent>
        {events.length === 0 ? (
          <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            No public signals have been recorded yet. Trigger Deep Research above or wait for the
            always-on Parallel monitor webhook to fire.
          </div>
        ) : filteredEvents.length === 0 ? (
          <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            No events match the selected severity filter.
          </div>
        ) : (
          <ol className="relative space-y-4 border-l border-border pl-4">
            {visibleEvents.map((event) => {
              const citations = parsePublicCitations(event.citations);
              const triageLabel = formatTriageStatus(event.triage_status);
              const deltas = event.hypothesis_deltas ?? [];
              const isRawDump = event.summary ? looksLikeRawScrapeDump(event.summary) : false;
              const cleanedSummary = isRawDump ? cleanCitationExcerpt(event.summary) : "";
              return (
                <li key={event.id} className="relative min-w-0 space-y-1.5">
                  <span
                    className={cn(
                      "absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-background",
                      event.severity === "critical" || event.severity === "alert"
                        ? "bg-red-600"
                        : event.severity === "watch"
                          ? "bg-amber-500"
                          : "bg-zinc-400",
                    )}
                  />

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge
                        variant={severityBadgeVariant(event.severity)}
                        className="uppercase text-[10px]"
                      >
                        {event.severity}
                      </Badge>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {event.source}
                      </Badge>
                      {triageLabel ? (
                        <Badge variant="secondary" className="text-[10px]">
                          {triageLabel}
                        </Badge>
                      ) : null}
                    </div>
                    <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-muted-foreground tabular-nums">
                      {formatTimestamp(event.occurred_at)}
                    </span>
                  </div>

                  <p className="text-sm font-medium leading-snug text-foreground">{event.title}</p>

                  {isRawDump ? (
                    <div className="space-y-1">
                      <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {cleanedSummary}
                      </p>
                      <details className="group">
                        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 [&::-webkit-details-marker]:hidden">
                          <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
                          View full raw source excerpt
                        </summary>
                        <p className="mt-1.5 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/80 bg-muted/30 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
                          {cleanedSummary}
                        </p>
                      </details>
                    </div>
                  ) : event.summary ? (
                    <AgentProse content={event.summary} size="xs" />
                  ) : null}

                  {event.recommended_action ? (
                    <p className="rounded-md border-l-2 border-emerald-600 bg-emerald-50/60 px-2.5 py-1.5 text-xs leading-relaxed text-emerald-950">
                      <span className="font-semibold">Recommended action: </span>
                      {event.recommended_action}
                    </p>
                  ) : null}

                  {deltas.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {deltas.map((delta) => (
                        <span
                          key={`${event.id}-delta-${delta.hypothesis_id}`}
                          title={`${delta.hypothesis_title} · ${formatPercent(delta.previous_prob)} → ${formatPercent(delta.new_prob)}`}
                          aria-label={`${delta.hypothesis_title}: ${formatPercent(delta.previous_prob)} to ${formatPercent(delta.new_prob)}, ${formatSignedDelta(delta.delta)}`}
                          className="inline-flex items-center rounded-full border border-border bg-muted/50 px-2 py-0.5 font-mono text-[10px] font-medium text-foreground/80 tabular-nums"
                        >
                          {formatSignedDelta(delta.delta)} · {formatPercent(delta.new_prob)}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  {citations.length > 0 ? (
                    <details className="group pt-0.5">
                      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 [&::-webkit-details-marker]:hidden">
                        <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
                        {citations.length} public {citations.length === 1 ? "source" : "sources"}
                      </summary>
                      <div className="mt-2 space-y-1.5">
                        {citations.map((citation, idx) => {
                          const cleanedExcerpt = cleanCitationExcerpt(citation.excerpt);
                          const domain = formatSourceDomain(citation.url);
                          return (
                            <div
                              key={`${event.id}-cit-${idx}`}
                              className="rounded border border-border/80 bg-muted/30 px-2.5 py-1.5 text-xs transition-colors hover:border-zinc-400 hover:bg-muted/60"
                            >
                              <a
                                href={citation.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={citation.url}
                                className="group/citation flex min-w-0 items-start gap-1.5"
                              >
                                <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground group-hover/citation:text-foreground" />
                                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                                  <span
                                    title={domain}
                                    className="min-w-0 max-w-[160px] truncate rounded border border-border bg-background px-1.5 py-0 font-mono text-[10px] text-muted-foreground"
                                  >
                                    {domain}
                                  </span>
                                  <span
                                    className="min-w-0 truncate font-medium text-foreground"
                                    title={citation.title}
                                  >
                                    {citation.title}
                                  </span>
                                </span>
                              </a>
                              {cleanedExcerpt ? (
                                <details className="group/excerpt mt-1 pl-[18px]">
                                  <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 [&::-webkit-details-marker]:hidden">
                                    <ChevronRight className="h-2.5 w-2.5 transition-transform group-open/excerpt:rotate-90" />
                                    Excerpt
                                  </summary>
                                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                                    {cleanedExcerpt}
                                  </p>
                                </details>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}

        {filteredEvents.length > DEFAULT_VISIBLE_EVENTS ? (
          <div className="mt-3 border-t border-border pt-3">
            <button
              type="button"
              onClick={() => setShowAll((prev) => !prev)}
              className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            >
              {showAll
                ? "Show fewer"
                : `Show all ${filteredEvents.length} events (${hiddenCount} more)`}
            </button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
