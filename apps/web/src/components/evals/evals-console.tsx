"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { type ApiSchemas, apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Cpu,
  DollarSign,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type EvalsSummaryResponse = ApiSchemas["EvalsSummaryResponse"];

const DAY_WINDOWS = [7, 30, 90] as const;
const DEFAULT_DAYS = 30;
const NOTES_PREVIEW_COUNT = 5;
const RUNS_PREVIEW_COUNT = 10;

const EMPTY_STATE_LINK_CLASS =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const EMPTY_STATE_PRIMARY_LINK_CLASS =
  "inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function parseDaysParam(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return (DAY_WINDOWS as readonly number[]).includes(parsed) ? parsed : DEFAULT_DAYS;
}

function syncEvalsUrl(nextDays: number) {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (nextDays === DEFAULT_DAYS) {
    params.delete("days");
  } else {
    params.set("days", String(nextDays));
  }
  const query = params.toString();
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
  window.history.replaceState(null, "", nextUrl);
}

function formatUsd(amount: number | undefined, decimals = 2): string {
  const safe = amount ?? 0;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(safe);
}

function formatCompactInt(value: number | undefined): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value ?? 0);
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

function runStatusVariant(status: string): "success" | "destructive" | "warning" | "secondary" {
  const normalized = status.toLowerCase();
  if (normalized === "completed" || normalized === "succeeded") return "success";
  if (normalized === "failed" || normalized === "error") return "destructive";
  if (normalized === "running") return "warning";
  return "secondary";
}

function ratingVariant(rating: string): "success" | "destructive" | "warning" | "secondary" {
  const normalized = rating.toLowerCase();
  if (normalized === "critical_catch" || normalized === "useful") return "success";
  if (normalized === "inaccurate") return "destructive";
  if (normalized === "noise") return "warning";
  return "secondary";
}

interface EvalsConsoleProps {
  initialData: EvalsSummaryResponse;
  initialDays?: number;
}

export function EvalsConsole({ initialData, initialDays }: EvalsConsoleProps) {
  const searchParams = useSearchParams();
  const urlDays = parseDaysParam(searchParams.get("days"));

  const [data, setData] = useState<EvalsSummaryResponse>(initialData);
  const [days, setDays] = useState<number>(initialDays ?? urlDays);
  const [showAllNotes, setShowAllNotes] = useState(false);
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const committedDataRef = useRef<EvalsSummaryResponse>(initialData);
  const latestRequestRef = useRef<number | null>(null);

  const refreshEvals = useCallback(async (nextDays: number) => {
    latestRequestRef.current = nextDays;
    const seq = ++requestSeq.current;
    setLoading(true);
    setErrorMessage(null);
    try {
      const { data: payload, error } = await apiClient.GET("/api/evals/summary", {
        params: { query: { days: nextDays } },
      });
      if (seq !== requestSeq.current) return;
      if (error || !payload) {
        setDays(committedDataRef.current.days);
        setErrorMessage("Shadowbook API returned an error while loading unit economics.");
        return;
      }
      committedDataRef.current = payload;
      setData(payload);
      setDays(payload.days);
    } catch {
      if (seq !== requestSeq.current) return;
      setDays(committedDataRef.current.days);
      setErrorMessage("Unable to reach Shadowbook API. Displaying last loaded snapshot.");
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        latestRequestRef.current = null;
      }
    }
  }, []);

  // Sync lookback window from the URL; on Back/Forward, load the window the URL points to.
  useEffect(() => {
    setDays(urlDays);
    if (urlDays === committedDataRef.current.days) return;
    if (latestRequestRef.current === urlDays) return;
    void refreshEvals(urlDays);
  }, [urlDays, refreshEvals]);

  function handleWindowChange(nextDays: number) {
    setDays(nextDays);
    void refreshEvals(nextDays);
    syncEvalsUrl(nextDays);
  }

  const { spend, agents, calibration } = data;
  const committedDays = data.days;
  const capPct = Math.min(100, Math.max(0, spend.parallel_cap_utilization_pct ?? 0));
  const capBarColor = capPct >= 90 ? "bg-red-600" : capPct >= 75 ? "bg-amber-500" : "bg-zinc-900";

  const counts = calibration.counts_by_rating ?? {
    useful: 0,
    critical_catch: 0,
    noise: 0,
    inaccurate: 0,
    other: 0,
  };
  const totalFeedback = calibration.total_feedback ?? 0;
  const ratingRows = [
    {
      key: "critical_catch",
      label: "Critical Catch",
      count: counts.critical_catch ?? 0,
      bar: "bg-emerald-700",
    },
    { key: "useful", label: "Useful Signal", count: counts.useful ?? 0, bar: "bg-zinc-900" },
    { key: "noise", label: "Noise", count: counts.noise ?? 0, bar: "bg-amber-500" },
    { key: "inaccurate", label: "Inaccurate", count: counts.inaccurate ?? 0, bar: "bg-red-600" },
  ];

  const dailySpend = spend.daily_spend ?? [];
  const recentRuns = agents.recent_runs ?? [];
  const recentFeedback = calibration.recent_feedback ?? [];
  const visibleFeedback = showAllNotes
    ? recentFeedback
    : recentFeedback.slice(0, NOTES_PREVIEW_COUNT);
  const visibleRuns = showAllRuns ? recentRuns : recentRuns.slice(0, RUNS_PREVIEW_COUNT);

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">Lookback Window</span>
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {DAY_WINDOWS.map((windowDays) => (
              <button
                key={windowDays}
                type="button"
                disabled={loading}
                aria-pressed={days === windowDays}
                onClick={() => handleWindowChange(windowDays)}
                className={cn(
                  "min-h-8 cursor-pointer rounded px-2.5 py-1 text-xs font-medium transition-colors tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  days === windowDays
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {windowDays}d
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground tabular-nums">
            Snapshot: {formatTimestamp(data.generated_at)}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-8"
            disabled={loading}
            onClick={() => void refreshEvals(days)}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
            {loading ? "Refreshing..." : "Refresh"}
          </Button>
        </div>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 text-sm text-amber-900"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {/* KPI Row */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs uppercase tracking-wider">
              <span>Total Spend ({committedDays}d)</span>
              <DollarSign className="h-4 w-4 text-muted-foreground" />
            </CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatUsd(spend.total_spend_usd, 2)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-xs text-muted-foreground tabular-nums">
            <div className="flex justify-between">
              <span>Parallel API</span>
              <span className="font-medium text-foreground">
                {formatUsd(spend.parallel_spend_usd, 2)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>OpenRouter LLM</span>
              <span className="font-medium text-foreground">
                {formatUsd(spend.openrouter_spend_usd, 2)}
              </span>
            </div>
            <div className="flex justify-between border-t border-border pt-1.5">
              <span>{formatCompactInt(spend.total_calls)} calls</span>
              <span>{(spend.error_rate_pct ?? 0).toFixed(1)}% error rate</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs uppercase tracking-wider">
              <span>24h Parallel Spend Cap</span>
              <ShieldCheck className="h-4 w-4 text-muted-foreground" />
            </CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatUsd(spend.parallel_spend_24h_usd, 2)}
              <span className="ml-1.5 text-sm font-normal text-muted-foreground">
                / {formatUsd(spend.parallel_daily_spend_cap_usd, 2)}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-xs text-muted-foreground tabular-nums">
            <div
              className="h-2 w-full overflow-hidden rounded-full bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
              role="progressbar"
              tabIndex={0}
              aria-valuenow={Math.round(capPct)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuetext={`${capPct.toFixed(1)}% of ${formatUsd(spend.parallel_daily_spend_cap_usd, 2)} daily cap utilized`}
              aria-label="24-hour Parallel API spend cap utilization"
            >
              <div
                className={cn("h-full rounded-full transition-[width]", capBarColor)}
                style={{ width: `${capPct}%` }}
              />
            </div>
            <div className="flex justify-between">
              <span>{(spend.parallel_cap_utilization_pct ?? 0).toFixed(1)}% utilized</span>
              <span>Avg {Math.round(spend.avg_latency_ms ?? 0)} ms</span>
            </div>
            <div className="flex justify-between border-t border-border pt-1.5">
              <span>Daily Cap</span>
              <span className="font-medium text-foreground">
                {formatUsd(spend.parallel_daily_spend_cap_usd, 2)}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs uppercase tracking-wider">
              <span>Avg Cost / Agent Run</span>
              <Cpu className="h-4 w-4 text-muted-foreground" />
            </CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatUsd(agents.avg_cost_per_run_usd, 4)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-xs text-muted-foreground tabular-nums">
            <div className="flex justify-between">
              <span>Total Runs</span>
              <span className="font-medium text-foreground">
                {formatCompactInt(agents.total_runs)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Success Rate</span>
              <span className="font-medium text-foreground">
                {(agents.success_rate_pct ?? 0).toFixed(1)}%
              </span>
            </div>
            <div className="flex justify-between border-t border-border pt-1.5">
              <span>Avg Tokens</span>
              <span>{formatCompactInt(agents.avg_total_tokens)} tok</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs uppercase tracking-wider">
              <span>Signal Precision</span>
              <CheckCircle2 className="h-4 w-4 text-muted-foreground" />
            </CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {calibration.precision_pct !== null && calibration.precision_pct !== undefined
                ? `${calibration.precision_pct.toFixed(1)}%`
                : "N/A"}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-xs text-muted-foreground tabular-nums">
            <div className="flex justify-between">
              <span>Signal-to-Noise</span>
              <span className="font-medium text-foreground">
                {calibration.signal_to_noise_ratio !== null &&
                calibration.signal_to_noise_ratio !== undefined
                  ? `${calibration.signal_to_noise_ratio.toFixed(2)}x`
                  : "—"}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Ratings Logged</span>
              <span className="font-medium text-foreground">{totalFeedback}</span>
            </div>
            <div className="flex justify-between border-t border-border pt-1.5">
              <span>Critical Catches</span>
              <span>{counts.critical_catch ?? 0}</span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Daily Spend Chart + Calibration Breakdown */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <BarChart3 className="h-4 w-4 text-muted-foreground" />
              Daily API Spend (Parallel vs OpenRouter)
            </CardTitle>
            <CardDescription>
              Stacked daily Parallel API and OpenRouter LLM unit economics.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {dailySpend.length === 0 ? (
              <div className="flex h-64 flex-col items-center justify-center rounded-md border border-dashed border-border bg-muted/20 p-6 text-center">
                <Activity className="h-6 w-6 text-muted-foreground" />
                <p className="mt-2 text-sm font-medium">No API Spend Recorded Yet</p>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                  Spend bars populate automatically once Parallel search/monitor calls or OpenRouter
                  agent runs execute within the selected {committedDays}-day window. Run a public
                  screen on one of the five real deal presets to record your first run.
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <Link href="/screen" className={EMPTY_STATE_PRIMARY_LINK_CLASS}>
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Screen a Public Deal Preset
                  </Link>
                  <Link href="/guide" className={EMPTY_STATE_LINK_CLASS}>
                    <BookOpen className="h-3.5 w-3.5" />
                    Read the Guide
                  </Link>
                </div>
              </div>
            ) : (
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dailySpend} margin={{ top: 8, right: 16, left: 4, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 11, fill: "#71717a" }}
                      minTickGap={24}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: "#71717a" }}
                      tickFormatter={(val: number) => `$${val.toFixed(2)}`}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#ffffff",
                        border: "1px solid #e4e4e7",
                        borderRadius: "6px",
                        fontSize: "12px",
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: "12px" }} />
                    <Bar
                      dataKey="parallel_usd"
                      name="Parallel API"
                      stackId="spend"
                      fill="#18181b"
                    />
                    <Bar
                      dataKey="openrouter_usd"
                      name="OpenRouter LLM"
                      stackId="spend"
                      fill="#71717a"
                    />
                    <Bar dataKey="other_usd" name="Other" stackId="spend" fill="#a1a1aa" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Human Calibration Breakdown</CardTitle>
            <CardDescription>
              Investment team alert quality ratings across web and messaging channels.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="space-y-3">
              {ratingRows.map((row) => {
                const pct = totalFeedback > 0 ? Math.round((row.count / totalFeedback) * 100) : 0;
                return (
                  <div key={row.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs tabular-nums">
                      <span className="font-medium text-foreground">{row.label}</span>
                      <span className="text-muted-foreground">
                        {row.count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn("h-full rounded-full", row.bar)}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="border-t border-border pt-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Recent Calibration Notes
                </p>
                <Badge
                  variant="secondary"
                  className="px-1.5 py-0 font-mono text-[11px] tabular-nums"
                >
                  {recentFeedback.length}
                </Badge>
              </div>
              {recentFeedback.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No analyst calibration feedback logged in the past {committedDays} days.
                </p>
              ) : (
                <>
                  <ul className="space-y-2.5">
                    {visibleFeedback.map((item) => (
                      <li
                        key={item.id}
                        className="rounded-md border border-border bg-muted/20 p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Badge variant={ratingVariant(item.rating)}>{item.rating}</Badge>
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {formatTimestamp(item.created_at)}
                          </span>
                        </div>
                        {item.comment ? (
                          <p className="mt-1.5 text-foreground">{item.comment}</p>
                        ) : null}
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          {item.actor_label ?? "Reviewer"} · {item.channel}
                        </p>
                      </li>
                    ))}
                  </ul>
                  {recentFeedback.length > NOTES_PREVIEW_COUNT ? (
                    <div className="mt-3 flex justify-center">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-8"
                        onClick={() => setShowAllNotes((prev) => !prev)}
                      >
                        {showAllNotes ? "Show fewer" : `Show all ${recentFeedback.length} notes`}
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Recent Agent Runs Ledger */}
      <CollapsibleSection
        title="Recent Agent Runs Ledger"
        description="Execution latency, token spend, and run status"
        count={recentRuns.length}
        defaultOpen
      >
        {recentRuns.length === 0 ? (
          <div className="rounded-md border border-dashed border-border p-6 text-center text-xs leading-relaxed text-muted-foreground">
            <p>
              No agent runs recorded within the past {committedDays} days. Run a 60-second public
              red-team screen to capture your first cited, cost-tracked run.
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <Link href="/screen" className={EMPTY_STATE_LINK_CLASS}>
                <ShieldAlert className="h-3.5 w-3.5" />
                Open Red-Team Screener
              </Link>
              <Link href="/guide" className={EMPTY_STATE_LINK_CLASS}>
                <BookOpen className="h-3.5 w-3.5" />
                Read the Guide
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="pb-2 pr-3 font-medium">Started</th>
                    <th className="pb-2 pr-3 font-medium">Agent &amp; Model</th>
                    <th className="pb-2 pr-3 font-medium">Status</th>
                    <th className="pb-2 pr-3 font-medium">Input Summary</th>
                    <th className="pb-2 pr-3 text-right font-medium">Tokens (In / Out)</th>
                    <th className="pb-2 pr-3 text-right font-medium">Latency</th>
                    <th className="pb-2 text-right font-medium">Est. Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {visibleRuns.map((run) => (
                    <tr key={run.id} className="align-top transition-colors hover:bg-muted/40">
                      <td className="whitespace-nowrap py-2.5 pr-3 text-muted-foreground tabular-nums">
                        {formatTimestamp(run.started_at)}
                      </td>
                      <td className="py-2.5 pr-3">
                        <p className="font-medium text-foreground">{run.agent_name}</p>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          {run.model_name}
                        </p>
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3">
                        <Badge variant={runStatusVariant(run.status)}>{run.status}</Badge>
                      </td>
                      <td className="max-w-xs py-2.5 pr-3">
                        <p className="line-clamp-2 text-foreground">{run.input_summary || "—"}</p>
                        {run.error_message ? (
                          <p className="mt-0.5 text-[11px] text-destructive">{run.error_message}</p>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3 text-right tabular-nums">
                        {formatCompactInt(run.input_tokens)} / {formatCompactInt(run.output_tokens)}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3 text-right tabular-nums">
                        {formatCompactInt(run.latency_ms)} ms
                      </td>
                      <td className="whitespace-nowrap py-2.5 text-right font-medium tabular-nums">
                        {formatUsd(run.estimated_cost_usd, 4)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {recentRuns.length > RUNS_PREVIEW_COUNT ? (
              <div className="mt-3 flex justify-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="min-h-8"
                  onClick={() => setShowAllRuns((prev) => !prev)}
                >
                  {showAllRuns ? "Show fewer" : `Show all ${recentRuns.length} runs`}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </CollapsibleSection>
    </div>
  );
}
