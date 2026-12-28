"use client";

import {
  formatTimestamp,
  safeExternalUrl,
  severityBadgeVariant,
} from "@/components/twins/formatters";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ApiSchemas } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { ExternalLink, Radio } from "lucide-react";
import { useMemo, useState } from "react";

interface EventTimelineProps {
  events: ApiSchemas["EventSummary"][];
}

const SEVERITY_FILTERS = ["all", "critical", "alert", "watch", "info"] as const;

interface ParsedCitation {
  url: string;
  title: string;
  excerpt: string;
}

function parseEventCitations(rawList: Record<string, unknown>[] | undefined): ParsedCitation[] {
  if (!rawList || rawList.length === 0) return [];
  const parsed: ParsedCitation[] = [];
  for (const item of rawList) {
    const rawUrl = typeof item.url === "string" ? item.url : null;
    const validUrl = safeExternalUrl(rawUrl);
    if (!validUrl) continue;
    const title =
      typeof item.title === "string" && item.title.trim() ? item.title.trim() : validUrl;
    const excerpt = typeof item.excerpt === "string" ? item.excerpt.trim() : "";
    parsed.push({ url: validUrl, title, excerpt });
  }
  return parsed;
}

export function EventTimeline({ events }: EventTimelineProps) {
  const [severityFilter, setSeverityFilter] = useState<(typeof SEVERITY_FILTERS)[number]>("all");

  const filteredEvents = useMemo(() => {
    if (severityFilter === "all") return events;
    return events.filter((event) => event.severity.toLowerCase() === severityFilter);
  }, [events, severityFilter]);

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Radio className="h-4 w-4 text-muted-foreground" />
              Live Event Timeline
            </CardTitle>
            <CardDescription className="mt-0.5 text-xs">
              Chronological feed of triaged monitor signals and deep-research public filings.
            </CardDescription>
          </div>
          <Badge variant="outline" className="tabular-nums">
            {events.length} signals
          </Badge>
        </div>

        {events.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {SEVERITY_FILTERS.map((level) => {
              const count =
                level === "all"
                  ? events.length
                  : events.filter((e) => e.severity.toLowerCase() === level).length;
              if (level !== "all" && count === 0) return null;
              const active = severityFilter === level;
              return (
                <button
                  key={level}
                  type="button"
                  onClick={() => setSeverityFilter(level)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize transition-colors",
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
            {filteredEvents.map((event) => {
              const citations = parseEventCitations(event.citations);
              return (
                <li key={event.id} className="relative space-y-1.5">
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

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant={severityBadgeVariant(event.severity)}
                      className="uppercase text-[10px]"
                    >
                      {event.severity}
                    </Badge>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {event.source}
                    </Badge>
                    <Badge variant="secondary" className="text-[10px]">
                      {event.triage_status}
                    </Badge>
                    <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                      {formatTimestamp(event.occurred_at)}
                    </span>
                  </div>

                  <p className="text-sm font-medium leading-snug text-foreground">{event.title}</p>
                  {event.summary ? (
                    <p className="text-xs leading-relaxed text-muted-foreground">{event.summary}</p>
                  ) : null}

                  {citations.length > 0 ? (
                    <div className="space-y-1 pt-1">
                      {citations.map((citation, idx) => (
                        <a
                          key={`${event.id}-cit-${idx}`}
                          href={citation.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="group flex items-start gap-1.5 rounded border border-border/80 bg-muted/30 px-2.5 py-1.5 text-xs transition-colors hover:border-zinc-400 hover:bg-muted/60"
                        >
                          <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-foreground">
                              {citation.title}
                            </span>
                            {citation.excerpt ? (
                              <span className="line-clamp-2 text-[11px] text-muted-foreground">
                                {citation.excerpt}
                              </span>
                            ) : null}
                          </span>
                        </a>
                      ))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
