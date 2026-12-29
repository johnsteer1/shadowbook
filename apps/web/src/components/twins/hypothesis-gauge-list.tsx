"use client";

import { formatPercent, formatSignedDelta, formatTimestamp } from "@/components/twins/formatters";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ApiSchemas } from "@/lib/api/client";
import { stripMarkdown } from "@/lib/text-format";
import { cn } from "@/lib/utils";
import { AlertTriangle, CheckCircle2, TrendingDown, TrendingUp } from "lucide-react";

interface HypothesisGaugeListProps {
  hypotheses: ApiSchemas["HypothesisSummary"][];
  selectedHypothesisId: string | null;
  onSelectHypothesis: (id: string) => void;
}

export function HypothesisGaugeList({
  hypotheses,
  selectedHypothesisId,
  onSelectHypothesis,
}: HypothesisGaugeListProps) {
  if (hypotheses.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Underwriting Hypotheses</CardTitle>
          <CardDescription>
            No underwriting hypotheses are tracked on this Deal Digital Twin yet.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <section aria-label="Hypothesis breach gauges" className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold tracking-tight">Hypothesis Breach Gauges</h2>
          <p className="text-xs text-muted-foreground">
            Select a hypothesis to inspect its probability trajectory against its breach line.
          </p>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          {hypotheses.length} tracked
        </span>
      </div>

      <div className="space-y-3">
        {hypotheses.map((hyp) => {
          const isBreached = hyp.status === "breached";
          const isSelected = hyp.id === selectedHypothesisId;
          const currentPct = Math.max(0, Math.min(100, Math.round(hyp.current_prob * 100)));
          const thresholdPct = Math.max(0, Math.min(100, Math.round(hyp.breach_threshold * 100)));
          // Keep the marker inside the track so 0% / 100% thresholds never clip at the edges.
          const thresholdMarkerPct = Math.min(98, Math.max(2, thresholdPct));
          const history = hyp.history ?? [];
          const latestPoint = history.length > 0 ? history[history.length - 1] : null;
          const latestDelta = latestPoint ? latestPoint.delta : 0;
          const hasMeaningfulDelta = Math.abs(latestDelta) >= 0.0005;
          // Risk semantics: when breach is "above", a rising probability is BAD; when "below", falling is BAD.
          const isBadDelta = hyp.direction === "above" ? latestDelta > 0 : latestDelta < 0;
          const directionLabel =
            hyp.direction === "above"
              ? `Breach if ≥ ${thresholdPct}%`
              : `Breach if ≤ ${thresholdPct}%`;

          return (
            <button
              key={hyp.id}
              type="button"
              onClick={() => onSelectHypothesis(hyp.id)}
              aria-pressed={isSelected}
              className="block w-full cursor-pointer rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            >
              <Card
                className={cn(
                  "transition-colors hover:border-zinc-400",
                  isBreached && "border-red-200 bg-red-50/20",
                  isSelected && "ring-1 ring-zinc-900 border-zinc-900",
                )}
              >
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="uppercase tracking-wider text-[10px]">
                        {hyp.category}
                      </Badge>
                      <Badge variant={isBreached ? "destructive" : "success"}>
                        {isBreached ? (
                          <AlertTriangle className="mr-1 h-3 w-3" />
                        ) : (
                          <CheckCircle2 className="mr-1 h-3 w-3" />
                        )}
                        {isBreached ? "Breached" : "Monitoring"}
                      </Badge>
                      <span className="inline-flex items-center gap-1 rounded border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                        {hyp.direction === "above" ? (
                          <TrendingUp className="h-3 w-3" />
                        ) : (
                          <TrendingDown className="h-3 w-3" />
                        )}
                        {directionLabel}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 tabular-nums">
                      {latestPoint && hasMeaningfulDelta ? (
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 font-mono text-xs font-medium",
                            isBadDelta
                              ? "bg-red-50 text-red-700"
                              : "bg-emerald-50 text-emerald-700",
                          )}
                        >
                          {formatSignedDelta(latestDelta)}
                        </span>
                      ) : (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                          0.0%
                        </span>
                      )}
                      <span
                        className={cn(
                          "text-xl font-semibold tracking-tight",
                          isBreached ? "text-red-700" : "text-foreground",
                        )}
                      >
                        {formatPercent(hyp.current_prob)}
                      </span>
                    </div>
                  </div>

                  <CardTitle className="pt-1 text-sm font-semibold">{hyp.title}</CardTitle>
                  {hyp.description ? (
                    <CardDescription className="text-xs">
                      {stripMarkdown(hyp.description)}
                    </CardDescription>
                  ) : null}
                </CardHeader>

                <CardContent className="space-y-3">
                  {/* Probability Gauge Bar with Breach Threshold Marker */}
                  <div className="space-y-1.5">
                    <div className="relative h-3 w-full rounded-full bg-zinc-100">
                      <div
                        className={cn(
                          "h-full rounded-full transition-[width]",
                          isBreached ? "bg-red-600" : "bg-zinc-900",
                        )}
                        style={{ width: `${currentPct}%` }}
                      />
                      <div
                        className="absolute -top-1 bottom-[-4px] w-0.5 bg-red-600"
                        style={{ left: `${thresholdMarkerPct}%` }}
                        title={`Breach threshold: ${thresholdPct}%`}
                      >
                        <span className="absolute -top-1.5 left-1/2 h-2 w-2 -translate-x-1/2 rounded-full border border-white bg-red-600" />
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                      <span>0%</span>
                      <span className="font-mono text-red-700">Threshold {thresholdPct}%</span>
                      <span>100%</span>
                    </div>
                  </div>

                  {hyp.evidence_summary ? (
                    <div className="rounded-md border border-border/80 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                      <p className="line-clamp-2 leading-relaxed">
                        <span className="font-medium text-foreground">Latest evidence: </span>
                        {stripMarkdown(hyp.evidence_summary)}
                      </p>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>{history.length} probability checkpoints</span>
                    <span>Updated {formatTimestamp(hyp.updated_at)}</span>
                  </div>
                </CardContent>
              </Card>
            </button>
          );
        })}
      </div>
    </section>
  );
}
