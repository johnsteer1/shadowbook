"use client";

import { formatTimestamp } from "@/components/twins/formatters";
import { Badge } from "@/components/ui/badge";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import type { ApiSchemas } from "@/lib/api/client";
import { ChevronRight, Clock, Radar } from "lucide-react";

/** A monitor Parallel has never heard of cannot fire, whatever status older rows were saved with. */
export function monitorStatus(monitor: ApiSchemas["MonitorSummary"]): string {
  return monitor.parallel_monitor_id ? monitor.status : "unregistered";
}

interface MonitorsPanelProps {
  monitors: ApiSchemas["MonitorSummary"][];
}

export function MonitorsPanel({ monitors }: MonitorsPanelProps) {
  const activeCount = monitors.filter((monitor) => monitorStatus(monitor) === "active").length;

  return (
    <CollapsibleSection
      title="Monitors"
      icon={<Radar className="h-4 w-4" />}
      count={monitors.length}
      defaultOpen
      meta={
        activeCount > 0 ? (
          <Badge variant="success" className="tabular-nums">
            {activeCount} active
          </Badge>
        ) : null
      }
      description="Always-on Parallel web monitors streaming public filings into the triage agent."
    >
      {monitors.length === 0 ? (
        <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
          No always-on monitors are attached to this Deal Digital Twin yet.
        </div>
      ) : (
        <div className="space-y-3">
          {monitors.map((monitor) => (
            <div
              key={monitor.id}
              className="space-y-2 rounded-md border border-border bg-muted/20 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-foreground">{monitor.name}</p>
                <div className="flex items-center gap-1.5">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {monitor.frequency}
                  </Badge>
                  <Badge
                    variant={monitorStatus(monitor) === "active" ? "success" : "secondary"}
                    className="capitalize"
                  >
                    {monitorStatus(monitor)}
                  </Badge>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-foreground/80 tabular-nums">
                  <Clock className="h-3 w-3 text-muted-foreground" />
                  {monitor.last_triggered_at
                    ? `Last signal ${formatTimestamp(monitor.last_triggered_at)}`
                    : monitor.parallel_monitor_id
                      ? "Awaiting first webhook signal"
                      : "Not registered with Parallel, so it will not run"}
                </span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {monitor.monitor_type}
                </span>
              </div>

              <details className="group">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
                  Query & Monitor ID
                </summary>
                <div className="mt-2 space-y-1.5">
                  <p className="break-words rounded bg-background px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                    {monitor.query}
                  </p>
                  {monitor.parallel_monitor_id ? (
                    <p className="font-mono text-[10px] text-muted-foreground">
                      ID: {monitor.parallel_monitor_id}
                    </p>
                  ) : null}
                </div>
              </details>
            </div>
          ))}
        </div>
      )}
    </CollapsibleSection>
  );
}
