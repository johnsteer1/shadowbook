"use client";

import {
  formatShortDate,
  formatSignedDelta,
  formatTimestamp,
  parsePublicCitations,
} from "@/components/twins/formatters";
import { AgentProse } from "@/components/ui/agent-prose";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ApiSchemas } from "@/lib/api/client";
import { cleanCitationExcerpt, formatSourceDomain } from "@/lib/text-format";
import { cn } from "@/lib/utils";
import { ExternalLink } from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

interface ProbabilityHistoryChartProps {
  hypotheses: ApiSchemas["HypothesisSummary"][];
  selectedHypothesisId: string | null;
  onSelectHypothesis: (id: string) => void;
}

interface ChartDatum {
  label: string;
  recordedAt: string;
  probabilityPct: number;
  delta: number;
  rationale: string;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: ChartDatum }>;
  direction?: string;
}

function ProbabilityTooltip({ active, payload, direction = "below" }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) {
    return null;
  }
  const point = payload[0]?.payload;
  if (!point) return null;

  const hasDelta = Math.abs(point.delta) >= 0.0005;
  const isBadDelta = direction === "above" ? point.delta > 0 : point.delta < 0;

  return (
    <div className="max-w-xs rounded-md border border-border bg-background p-3 text-xs shadow-md">
      <p className="font-mono text-[11px] text-muted-foreground">
        {formatTimestamp(point.recordedAt)}
      </p>
      <div className="mt-1 flex items-baseline gap-2 tabular-nums">
        <span className="text-base font-semibold text-foreground">{point.probabilityPct}%</span>
        <span
          className={cn(
            "font-mono text-xs font-medium",
            !hasDelta || point.delta === 0
              ? "text-muted-foreground"
              : isBadDelta
                ? "text-red-700"
                : "text-emerald-700",
          )}
        >
          ({formatSignedDelta(point.delta)})
        </span>
      </div>
      {point.rationale ? (
        <p className="mt-1.5 line-clamp-3 text-muted-foreground">{point.rationale}</p>
      ) : null}
    </div>
  );
}

export function ProbabilityHistoryChart({
  hypotheses,
  selectedHypothesisId,
  onSelectHypothesis,
}: ProbabilityHistoryChartProps) {
  const activeHypothesis =
    hypotheses.find((item) => item.id === selectedHypothesisId) ?? hypotheses[0] ?? null;

  if (!activeHypothesis) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Probability History</CardTitle>
          <CardDescription>
            Probability trajectory charts appear once underwriting hypotheses are tracked.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const history = activeHypothesis.history ?? [];
  const latestPoint = history.length > 0 ? history[history.length - 1] : null;
  const latestCitations = parsePublicCitations(latestPoint?.citations);
  const thresholdPct = Math.max(
    0,
    Math.min(100, Math.round(activeHypothesis.breach_threshold * 100)),
  );
  const currentPct = Math.max(0, Math.min(100, Math.round(activeHypothesis.current_prob * 100)));
  const isBreached = activeHypothesis.status === "breached";

  const rawBufferPts =
    activeHypothesis.direction === "above" ? thresholdPct - currentPct : currentPct - thresholdPct;
  const bufferPts = Math.abs(rawBufferPts);
  const bufferLabel = isBreached
    ? `Breached by ${bufferPts} pts`
    : `${bufferPts} pts buffer to breach`;

  const rawDateLabels = history.map((pt) => formatShortDate(pt.recorded_at));
  const hasDuplicateDates = new Set(rawDateLabels).size !== rawDateLabels.length;

  const chartData: ChartDatum[] =
    history.length > 0
      ? history.map((pt, idx) => ({
          label: hasDuplicateDates ? `${rawDateLabels[idx]} ·${idx + 1}` : rawDateLabels[idx],
          recordedAt: pt.recorded_at,
          probabilityPct: Math.round(pt.new_prob * 1000) / 10,
          delta: pt.delta,
          rationale: pt.rationale,
        }))
      : [
          {
            label: formatShortDate(activeHypothesis.updated_at),
            recordedAt: activeHypothesis.updated_at,
            probabilityPct: Math.round(activeHypothesis.current_prob * 1000) / 10,
            delta: 0,
            rationale: activeHypothesis.evidence_summary,
          },
        ];

  return (
    <Card>
      <CardHeader className="space-y-3 pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-base">Probability History & Breach Line</CardTitle>
            <CardDescription className="mt-0.5 line-clamp-1 text-xs">
              {activeHypothesis.title}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums",
                isBreached
                  ? "border-red-200 bg-red-50 text-red-700"
                  : bufferPts <= 10
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : "border-border bg-muted/50 text-muted-foreground",
              )}
            >
              {bufferLabel}
            </span>
            <Badge variant={isBreached ? "destructive" : "outline"} className="tabular-nums">
              Breach {activeHypothesis.direction === "above" ? "≥" : "≤"} {thresholdPct}%
            </Badge>
          </div>
        </div>

        {hypotheses.length > 1 ? (
          <div className="flex flex-wrap gap-1.5">
            {hypotheses.map((hyp, index) => {
              const selected = hyp.id === activeHypothesis.id;
              return (
                <button
                  key={hyp.id}
                  type="button"
                  onClick={() => onSelectHypothesis(hyp.id)}
                  title={hyp.title}
                  aria-pressed={selected}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <span className="font-mono">H{index + 1}</span>
                  <span className="max-w-[110px] truncate">{hyp.category}</span>
                  {hyp.status === "breached" ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-label="Breached" />
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </CardHeader>

      <CardContent>
        {history.length === 0 ? (
          <div className="mb-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            Showing current baseline checkpoint. Additional points will plot automatically as
            monitor webhooks and deep-research refreshes arrive.
          </div>
        ) : null}

        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 12, right: 16, left: 0, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
              <XAxis
                dataKey="label"
                minTickGap={28}
                interval="preserveStartEnd"
                tick={{ fontSize: 11, fill: "#71717a" }}
                tickLine={false}
                axisLine={{ stroke: "#e4e4e7" }}
              />
              <YAxis
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                tickFormatter={(value: number) => `${value}%`}
                tick={{ fontSize: 11, fill: "#71717a" }}
                tickLine={false}
                axisLine={{ stroke: "#e4e4e7" }}
                width={42}
              />
              <Tooltip content={<ProbabilityTooltip direction={activeHypothesis.direction} />} />
              <ReferenceLine
                y={thresholdPct}
                stroke="#dc2626"
                strokeDasharray="6 4"
                strokeWidth={1.5}
                label={{
                  value: `Breach ${thresholdPct}%`,
                  position: "insideTopRight",
                  fill: "#b91c1c",
                  fontSize: 11,
                }}
              />
              <Line
                type="monotone"
                dataKey="probabilityPct"
                stroke={isBreached ? "#dc2626" : "#18181b"}
                strokeWidth={2}
                dot={{ r: 4, fill: isBreached ? "#dc2626" : "#18181b", strokeWidth: 0 }}
                activeDot={{ r: 6 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>

        {/* Selected Hypothesis Evidence & Trajectory */}
        <section
          aria-label="Selected hypothesis evidence and trajectory"
          className="mt-4 space-y-2 border-t border-border pt-3"
        >
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Selected Hypothesis Evidence &amp; Trajectory
          </h3>
          {activeHypothesis.description ? (
            <AgentProse content={activeHypothesis.description} size="xs" maxMeasure />
          ) : null}
          {activeHypothesis.evidence_summary ? (
            <AgentProse content={activeHypothesis.evidence_summary} size="sm" maxMeasure />
          ) : (
            <p className="text-xs text-muted-foreground">
              No evidence summary recorded for this hypothesis yet.
            </p>
          )}

          {latestCitations.length > 0 ? (
            <div className="space-y-1.5 pt-1">
              <p className="text-[11px] font-medium text-muted-foreground">
                Citations from latest checkpoint
                {latestPoint ? ` · ${formatTimestamp(latestPoint.recorded_at)}` : ""}
              </p>
              <ul className="space-y-1.5">
                {latestCitations.map((citation, idx) => {
                  const excerpt = cleanCitationExcerpt(citation.excerpt);
                  const domain = formatSourceDomain(citation.url);
                  return (
                    <li key={`${citation.url}-${idx}`} className="min-w-0">
                      <a
                        href={citation.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={citation.url}
                        className="group/citation block rounded-md border border-border/80 bg-muted/30 px-2.5 py-1.5 text-xs transition-colors hover:border-zinc-400 hover:bg-muted/60"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground group-hover/citation:text-foreground" />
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
                        {excerpt ? (
                          <span className="mt-1 line-clamp-2 pl-[18px] text-[11px] leading-relaxed text-muted-foreground">
                            {excerpt}
                          </span>
                        ) : null}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </section>
      </CardContent>
    </Card>
  );
}
