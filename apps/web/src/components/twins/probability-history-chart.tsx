"use client";

import { formatShortDate, formatSignedDelta, formatTimestamp } from "@/components/twins/formatters";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ApiSchemas } from "@/lib/api/client";
import { cn } from "@/lib/utils";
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
}

function ProbabilityTooltip({ active, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) {
    return null;
  }
  const point = payload[0]?.payload;
  if (!point) return null;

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
            point.delta < 0
              ? "text-red-700"
              : point.delta > 0
                ? "text-emerald-700"
                : "text-muted-foreground",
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
  const thresholdPct = Math.round(activeHypothesis.breach_threshold * 100);
  const isBreached = activeHypothesis.status === "breached";

  const chartData: ChartDatum[] =
    history.length > 0
      ? history.map((pt, idx) => ({
          label: `${formatShortDate(pt.recorded_at)} #${idx + 1}`,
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
      <CardHeader className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base">Probability History & Breach Line</CardTitle>
            <CardDescription className="mt-0.5 text-xs">{activeHypothesis.title}</CardDescription>
          </div>
          <Badge variant={isBreached ? "destructive" : "outline"} className="tabular-nums">
            Breach {activeHypothesis.direction === "above" ? "≥" : "≤"} {thresholdPct}%
          </Badge>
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
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  H{index + 1}: {hyp.category}
                  {hyp.status === "breached" ? " • Breached" : ""}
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
              <Tooltip content={<ProbabilityTooltip />} />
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
      </CardContent>
    </Card>
  );
}
