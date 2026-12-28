"use client";

import { formatTimestamp } from "@/components/twins/formatters";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ApiSchemas } from "@/lib/api/client";
import { Clock, Radar } from "lucide-react";

interface MonitorsPanelProps {
  monitors: ApiSchemas["MonitorSummary"][];
}

export function MonitorsPanel({ monitors }: MonitorsPanelProps) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Radar className="h-4 w-4 text-muted-foreground" />
            Active Monitors
          </CardTitle>
          <CardDescription className="mt-0.5 text-xs">
            Always-on Parallel web monitors streaming public filings into the triage agent.
          </CardDescription>
        </div>
        <Badge variant="outline" className="tabular-nums">
          {monitors.length} configured
        </Badge>
      </CardHeader>

      <CardContent>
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
                    <Badge variant={monitor.status === "active" ? "success" : "secondary"}>
                      {monitor.status}
                    </Badge>
                  </div>
                </div>

                <p className="rounded bg-background px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                  {monitor.query}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {monitor.last_triggered_at
                      ? `Last signal ${formatTimestamp(monitor.last_triggered_at)}`
                      : "Awaiting first webhook signal"}
                  </span>
                  {monitor.parallel_monitor_id ? (
                    <span className="font-mono text-[10px]">ID: {monitor.parallel_monitor_id}</span>
                  ) : (
                    <span className="font-mono text-[10px]">{monitor.monitor_type}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
