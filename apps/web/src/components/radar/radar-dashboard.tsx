"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { type ApiSchemas, apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BookOpen,
  Building2,
  ExternalLink,
  Filter,
  Minus,
  Radar,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type RadarResponse = ApiSchemas["RadarResponse"];
type SignalType = ApiSchemas["RadarSignalSummary"]["signal_type"];

const DAY_OPTIONS = [30, 90, 180, 365] as const;
const DEFAULT_DAYS = 90;
const SNAPSHOT_PREVIEW_COUNT = 8;
const ENTITY_PREVIEW_COUNT = 6;

const EMPTY_STATE_LINK_CLASS =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const EMPTY_STATE_PRIMARY_LINK_CLASS =
  "inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const ALLOWED_SIGNALS: readonly SignalType[] = [
  "permits",
  "zoning",
  "sec_filings",
  "hiring_velocity",
  "cmbs_distress",
];

type ChartMode = "delta_pct" | "metric_value";

function parseDaysParam(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return (DAY_OPTIONS as readonly number[]).includes(parsed) ? parsed : DEFAULT_DAYS;
}

function parseSignalParam(raw: string | null): SignalType | null {
  if (!raw) return null;
  return (ALLOWED_SIGNALS as readonly string[]).includes(raw) ? (raw as SignalType) : null;
}

function parseChartModeParam(raw: string | null): ChartMode {
  return raw === "metric_value" ? "metric_value" : "delta_pct";
}

function syncRadarUrl(
  nextDays: number,
  nextMarket: string,
  nextSignal: SignalType | null,
  nextChartMode: ChartMode,
) {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams();
  if (nextDays !== DEFAULT_DAYS) params.set("days", String(nextDays));
  if (nextMarket) params.set("market", nextMarket);
  if (nextSignal) params.set("signal", nextSignal);
  if (nextSignal && nextChartMode === "metric_value") params.set("mode", "metric_value");
  const query = params.toString();
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
  window.history.replaceState(null, "", nextUrl);
}

const SIGNAL_COLORS: Record<SignalType, string> = {
  permits: "#18181b",
  zoning: "#52525b",
  sec_filings: "#0f766e",
  hiring_velocity: "#2563eb",
  cmbs_distress: "#dc2626",
};

const SIGNAL_SHORT_LABELS: Record<SignalType, string> = {
  permits: "Permits",
  zoning: "Zoning",
  sec_filings: "SEC Filings",
  hiring_velocity: "Hiring Velocity",
  cmbs_distress: "CMBS Distress",
};

function formatDelta(delta: number | null | undefined): string {
  if (delta === null || delta === undefined) return "—";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(1)}%`;
}

function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 2,
  }).format(value);
}

function formatDateLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatChartDateLabel(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function getDeltaVariant(
  signalType: string,
  delta: number | null | undefined,
): "success" | "destructive" | "secondary" {
  if (delta === null || delta === undefined || delta === 0) return "secondary";
  // Rising CMBS distress is adverse; rising activity on other tracks is highlighted as expansion
  if (signalType === "cmbs_distress") {
    return delta > 0 ? "destructive" : "success";
  }
  return delta > 0 ? "success" : "destructive";
}

interface RadarDashboardProps {
  initialData: RadarResponse;
  initialDays?: number;
  initialMarket?: string;
  initialSignal?: SignalType | null;
  initialChartMode?: ChartMode;
}

export function RadarDashboard({
  initialData,
  initialDays,
  initialMarket,
  initialSignal,
  initialChartMode,
}: RadarDashboardProps) {
  const searchParams = useSearchParams();
  const urlDays = parseDaysParam(searchParams.get("days"));
  const urlMarket = (searchParams.get("market") ?? "").trim();
  const urlSignal = parseSignalParam(searchParams.get("signal"));
  const urlChartMode = parseChartModeParam(searchParams.get("mode"));

  const [data, setData] = useState<RadarResponse>(initialData);
  const [selectedSignal, setSelectedSignal] = useState<SignalType | null>(
    initialSignal !== undefined ? initialSignal : urlSignal,
  );
  const [selectedMarket, setSelectedMarket] = useState<string>(
    initialMarket !== undefined ? initialMarket : urlMarket,
  );
  const [days, setDays] = useState<number>(initialDays ?? urlDays);
  const [chartMode, setChartMode] = useState<ChartMode>(initialChartMode ?? urlChartMode);
  const [showAllSnapshots, setShowAllSnapshots] = useState(false);
  const [showAllEntities, setShowAllEntities] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const committedDataRef = useRef<RadarResponse>(initialData);
  const latestRequestRef = useRef<{
    signalType: SignalType | null;
    market: string;
    lookbackDays: number;
  } | null>(null);

  const rollbackControlsToCommitted = useCallback(() => {
    const committed = committedDataRef.current;
    const committedSignalFilter = committed.signal_type_filter ?? null;
    setSelectedSignal(committedSignalFilter);
    setSelectedMarket(committed.market_filter ?? "");
    setDays(committed.days);
    if (committedSignalFilter === null) {
      setChartMode("delta_pct");
    }
  }, []);

  const fetchRadar = useCallback(
    async (next: { signalType: SignalType | null; market: string; lookbackDays: number }) => {
      latestRequestRef.current = next;
      const seq = ++requestSeq.current;
      setLoading(true);
      setErrorMessage(null);
      try {
        const { data: payload, error } = await apiClient.GET("/api/radar", {
          params: {
            query: {
              signal_type: next.signalType ?? undefined,
              market: next.market || undefined,
              days: next.lookbackDays,
            },
          },
        });
        if (seq !== requestSeq.current) return;
        if (error || !payload) {
          rollbackControlsToCommitted();
          setErrorMessage("Shadowbook API returned an error while refreshing radar signals.");
          return;
        }
        committedDataRef.current = payload;
        setData(payload);
        const nextSignalFilter = payload.signal_type_filter ?? null;
        setSelectedSignal(nextSignalFilter);
        setSelectedMarket(payload.market_filter ?? "");
        setDays(payload.days);
        if (nextSignalFilter === null) {
          setChartMode("delta_pct");
        }
      } catch {
        if (seq !== requestSeq.current) return;
        rollbackControlsToCommitted();
        setErrorMessage("Unable to reach the Shadowbook API. Showing last loaded radar state.");
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false);
          latestRequestRef.current = null;
        }
      }
    },
    [rollbackControlsToCommitted],
  );

  // Sync controls from the URL; on Back/Forward, load the dataset the URL points to.
  useEffect(() => {
    setDays(urlDays);
    setSelectedMarket(urlMarket);
    setSelectedSignal(urlSignal);
    setChartMode(urlSignal === null ? "delta_pct" : urlChartMode);

    const committed = committedDataRef.current;
    const matchesCommitted =
      urlDays === committed.days &&
      urlMarket === (committed.market_filter ?? "") &&
      urlSignal === (committed.signal_type_filter ?? null);
    if (matchesCommitted) return;

    const latest = latestRequestRef.current;
    const matchesLatest =
      latest !== null &&
      latest.lookbackDays === urlDays &&
      latest.market === urlMarket &&
      latest.signalType === urlSignal;
    if (matchesLatest) return;

    void fetchRadar({ signalType: urlSignal, market: urlMarket, lookbackDays: urlDays });
  }, [urlDays, urlMarket, urlSignal, urlChartMode, fetchRadar]);

  function handleSelectSignal(signal: SignalType | null) {
    const nextSignal = selectedSignal === signal ? null : signal;
    const nextChartMode = nextSignal === null ? "delta_pct" : chartMode;
    setSelectedSignal(nextSignal);
    setChartMode(nextChartMode);
    void fetchRadar({
      signalType: nextSignal,
      market: selectedMarket,
      lookbackDays: days,
    });
    syncRadarUrl(days, selectedMarket, nextSignal, nextChartMode);
  }

  function handleMarketChange(market: string) {
    setSelectedMarket(market);
    void fetchRadar({
      signalType: selectedSignal,
      market,
      lookbackDays: days,
    });
    syncRadarUrl(days, market, selectedSignal, chartMode);
  }

  function handleDaysChange(nextDays: number) {
    setDays(nextDays);
    void fetchRadar({
      signalType: selectedSignal,
      market: selectedMarket,
      lookbackDays: nextDays,
    });
    syncRadarUrl(nextDays, selectedMarket, selectedSignal, chartMode);
  }

  function handleChartModeChange(nextChartMode: ChartMode) {
    setChartMode(nextChartMode);
    syncRadarUrl(days, selectedMarket, selectedSignal, nextChartMode);
  }

  const committedSignal: SignalType | null = data.signal_type_filter ?? null;
  const committedMarket: string = data.market_filter ?? "";
  const committedDays: number = data.days;
  const effectiveChartMode = committedSignal === null ? "delta_pct" : chartMode;
  const series = data.series ?? [];

  const chartData = useMemo(() => {
    if (committedSignal !== null && effectiveChartMode === "metric_value") {
      return series.map((pt) => ({
        date: pt.date,
        [pt.signal_type]: pt.metric_value,
        label: `${pt.metric_name} (${pt.market})`,
      }));
    }

    const byDate = new Map<
      string,
      {
        date: string;
        aggregates: Map<SignalType, { sum: number; count: number }>;
      }
    >();
    for (const pt of series) {
      if (pt.delta_pct === null || pt.delta_pct === undefined) continue;
      let entry = byDate.get(pt.date);
      if (!entry) {
        entry = { date: pt.date, aggregates: new Map() };
        byDate.set(pt.date, entry);
      }
      const prev = entry.aggregates.get(pt.signal_type) ?? { sum: 0, count: 0 };
      prev.sum += pt.delta_pct;
      prev.count += 1;
      entry.aggregates.set(pt.signal_type, prev);
    }

    return Array.from(byDate.values())
      .map(({ date, aggregates }) => {
        const row: Record<string, string | number> = { date };
        for (const [sigType, { sum, count }] of aggregates.entries()) {
          row[sigType] = Number((sum / count).toFixed(2));
        }
        return row;
      })
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }, [series, committedSignal, effectiveChartMode]);

  const activeSignalKeys: SignalType[] = useMemo(() => {
    if (committedSignal !== null) return [committedSignal];
    const present = new Set(series.map((pt) => pt.signal_type));
    const ordered: SignalType[] = [
      "permits",
      "zoning",
      "sec_filings",
      "hiring_velocity",
      "cmbs_distress",
    ];
    return ordered.filter((key) => present.has(key));
  }, [series, committedSignal]);

  const signals = data.signals ?? [];
  const snapshots = data.recent_snapshots ?? [];
  const entities = data.public_entities ?? [];
  const availableMarkets = data.available_markets ?? [];
  const visibleSnapshots = showAllSnapshots
    ? snapshots
    : snapshots.slice(0, SNAPSHOT_PREVIEW_COUNT);
  const visibleEntities = showAllEntities ? entities : entities.slice(0, ENTITY_PREVIEW_COUNT);
  const chartDot = chartData.length <= 24 ? { r: 2.5 } : false;

  return (
    <div className="space-y-5">
      {/* Controls Bar */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Filter className="h-3.5 w-3.5" />
            Filters
          </span>

          <select
            aria-label="Filter by market"
            value={selectedMarket}
            onChange={(e) => handleMarketChange(e.target.value)}
            disabled={loading}
            className="h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">All Markets</option>
            {availableMarkets.map((mkt) => (
              <option key={mkt} value={mkt}>
                {mkt}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {DAY_OPTIONS.map((windowDays) => (
              <button
                key={windowDays}
                type="button"
                disabled={loading}
                aria-pressed={days === windowDays}
                onClick={() => handleDaysChange(windowDays)}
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

          {selectedSignal !== null ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-8"
              disabled={loading}
              onClick={() => handleSelectSignal(null)}
            >
              Clear track: {SIGNAL_SHORT_LABELS[selectedSignal]}
            </Button>
          ) : null}
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground tabular-nums">
            {data.total_snapshots ?? 0} snapshots in {committedDays}d window
            {committedMarket ? ` · ${committedMarket}` : ""}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-8"
            disabled={loading}
            onClick={() =>
              void fetchRadar({
                signalType: selectedSignal,
                market: selectedMarket,
                lookbackDays: days,
              })
            }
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

      {/* 5 Compounding Signal Summary Cards */}
      <section aria-label="Compounding alt-data signal tracks">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
          {signals.map((sig) => {
            const isSelected = selectedSignal === sig.signal_type;
            const deltaVariant = getDeltaVariant(sig.signal_type, sig.delta_pct);
            const metricName = sig.latest_metric_name ?? sig.label;
            return (
              <Card
                key={sig.signal_type}
                className={cn(
                  "flex cursor-pointer flex-col justify-between border-l-2 transition-colors",
                  isSelected ? "border-zinc-900 ring-1 ring-zinc-900" : "hover:border-zinc-400",
                )}
                style={{ borderLeftColor: SIGNAL_COLORS[sig.signal_type] }}
              >
                <button
                  type="button"
                  onClick={() => handleSelectSignal(sig.signal_type)}
                  disabled={loading}
                  className="flex h-full w-full cursor-pointer flex-col justify-between rounded-lg p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: SIGNAL_COLORS[sig.signal_type] }}
                        />
                        {SIGNAL_SHORT_LABELS[sig.signal_type]}
                      </span>
                      <Badge variant={deltaVariant} className="gap-0.5 tabular-nums">
                        {sig.delta_pct !== null && sig.delta_pct !== undefined ? (
                          sig.delta_pct > 0 ? (
                            <ArrowUpRight className="h-3 w-3" />
                          ) : sig.delta_pct < 0 ? (
                            <ArrowDownRight className="h-3 w-3" />
                          ) : (
                            <Minus className="h-3 w-3" />
                          )
                        ) : null}
                        {formatDelta(sig.delta_pct)}
                      </Badge>
                    </div>

                    <div>
                      <p className="text-xl font-semibold tracking-tight tabular-nums">
                        {formatNumber(sig.latest_value)}
                        {sig.metric_unit ? (
                          <span className="ml-1 text-xs font-normal text-muted-foreground">
                            {sig.metric_unit}
                          </span>
                        ) : null}
                      </p>
                      <p
                        title={metricName}
                        className="mt-0.5 line-clamp-1 text-xs font-medium text-foreground"
                      >
                        {metricName}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 space-y-1 border-t border-border pt-2.5 text-[11px] text-muted-foreground tabular-nums">
                    <div className="flex items-center justify-between">
                      <span>Baseline: {formatNumber(sig.baseline_value)}</span>
                      <span>{sig.snapshot_count} obs</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="truncate">{sig.latest_market ?? "No market data"}</span>
                      <span>{formatDateLabel(sig.latest_captured_at)}</span>
                    </div>
                  </div>
                </button>
                {isSafeHttpUrl(sig.latest_source_url) ? (
                  <div className="border-t border-border px-4 py-2">
                    <a
                      href={sig.latest_source_url.trim()}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-8 items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Latest public source
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      </section>

      {/* Recharts Trend Visualization */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base">
              {committedSignal
                ? `${SIGNAL_SHORT_LABELS[committedSignal]} Velocity Trend`
                : "Multi-Track Signal Velocity (% Delta vs Baseline)"}
            </CardTitle>
            <CardDescription>
              {committedSignal
                ? `Chronological observations for the selected public signal track (${committedDays}d${committedMarket ? ` · ${committedMarket}` : ""}).`
                : `Normalized percentage change versus baseline across all active public alt-data tracks (${committedDays}d${committedMarket ? ` · ${committedMarket}` : ""}).`}
            </CardDescription>
          </div>
          {committedSignal !== null ? (
            <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
              <button
                type="button"
                onClick={() => handleChartModeChange("delta_pct")}
                className={cn(
                  "min-h-8 cursor-pointer rounded px-2.5 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  effectiveChartMode === "delta_pct"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                % Delta
              </button>
              <button
                type="button"
                onClick={() => handleChartModeChange("metric_value")}
                className={cn(
                  "min-h-8 cursor-pointer rounded px-2.5 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  effectiveChartMode === "metric_value"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Raw Value
              </button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent>
          {chartData.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center rounded-md border border-dashed border-border bg-muted/20 p-6 text-center">
              <Radar className="h-6 w-6 text-muted-foreground" />
              {series.length > 0 ? (
                <>
                  <p className="mt-2 text-sm font-medium">Baseline Deltas Unavailable in Window</p>
                  <p className="mt-1 max-w-md text-xs text-muted-foreground">
                    Observations exist for the active filters, but none include baseline percentage
                    deltas.{" "}
                    {committedSignal !== null
                      ? 'Switch the chart mode to "Raw Value" above to inspect raw observations.'
                      : 'Select an individual signal track above and switch to "Raw Value" to inspect raw observations.'}
                  </p>
                </>
              ) : (
                <>
                  <p className="mt-2 text-sm font-medium">No Alt-Data Observations in Window</p>
                  <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                    Public alt-data snapshots populate from monitored public filings, municipal
                    permits, and CMBS feeds. Run a 60-second public screen on one of the real deal
                    presets, or widen the lookback window.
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
                </>
              )}
            </div>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 8, right: 16, left: 4, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 11, fill: "#71717a" }}
                    minTickGap={32}
                    tickFormatter={(value: string) => formatChartDateLabel(value)}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: "#71717a" }}
                    tickFormatter={(val: number) =>
                      effectiveChartMode === "delta_pct" ? `${val}%` : String(val)
                    }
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
                  {activeSignalKeys.map((sigKey) => (
                    <Line
                      key={sigKey}
                      type="monotone"
                      dataKey={sigKey}
                      name={SIGNAL_SHORT_LABELS[sigKey]}
                      stroke={SIGNAL_COLORS[sigKey]}
                      strokeWidth={2}
                      dot={chartDot}
                      activeDot={{ r: 4 }}
                      connectNulls
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Public Evidence Ledger + Tracked Public Entities */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <CollapsibleSection
          title="Public Evidence Ledger"
          description="Raw time-series observations with source citations"
          count={snapshots.length}
          defaultOpen
          className="min-w-0 lg:col-span-2"
        >
          {snapshots.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-6 text-center text-xs leading-relaxed text-muted-foreground">
              <p>
                No recent alt-data snapshots recorded for the current selection. Promote a screened
                public deal to a Digital Twin so its always-on monitors can collect public signals.
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                <Link href="/screen" className={EMPTY_STATE_LINK_CLASS}>
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Open Red-Team Screener
                </Link>
              </div>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-muted-foreground">
                      <th className="pb-2 pr-3 font-medium">Captured</th>
                      <th className="pb-2 pr-3 font-medium">Track</th>
                      <th className="pb-2 pr-3 font-medium">Metric &amp; Market</th>
                      <th className="pb-2 pr-3 text-right font-medium">Value</th>
                      <th className="pb-2 pr-3 text-right font-medium">Delta</th>
                      <th className="pb-2 text-right font-medium">Source</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {visibleSnapshots.map((snap) => (
                      <tr key={snap.id} className="align-top transition-colors hover:bg-muted/40">
                        <td className="whitespace-nowrap py-2.5 pr-3 text-muted-foreground tabular-nums">
                          {formatDateLabel(snap.captured_at)}
                        </td>
                        <td className="whitespace-nowrap py-2.5 pr-3">
                          <Badge variant="outline">
                            {SIGNAL_SHORT_LABELS[snap.signal_type as SignalType] ??
                              snap.signal_type}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-3">
                          <p className="font-medium text-foreground">{snap.metric_name}</p>
                          <p className="text-muted-foreground">
                            {snap.market}
                            {snap.entity_name ? ` · ${snap.entity_name}` : ""}
                            {snap.entity_ticker ? ` (${snap.entity_ticker})` : ""}
                          </p>
                        </td>
                        <td className="whitespace-nowrap py-2.5 pr-3 text-right font-medium tabular-nums">
                          {formatNumber(snap.metric_value)} {snap.metric_unit}
                        </td>
                        <td className="whitespace-nowrap py-2.5 pr-3 text-right tabular-nums">
                          <Badge variant={getDeltaVariant(snap.signal_type, snap.delta_pct)}>
                            {formatDelta(snap.delta_pct)}
                          </Badge>
                        </td>
                        <td className="whitespace-nowrap py-2.5 text-right">
                          {isSafeHttpUrl(snap.source_url) ? (
                            <a
                              href={snap.source_url.trim()}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              Verify
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {snapshots.length > SNAPSHOT_PREVIEW_COUNT ? (
                <div className="mt-3 flex justify-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-8"
                    onClick={() => setShowAllSnapshots((prev) => !prev)}
                  >
                    {showAllSnapshots
                      ? "Show fewer observations"
                      : `Show all ${snapshots.length} observations`}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </CollapsibleSection>

        <CollapsibleSection
          title="Tracked Public Entities"
          description="Public REITs, developers, operators, and municipal counterparties"
          icon={<Building2 className="h-4 w-4" />}
          count={entities.length}
          defaultOpen
          className="min-w-0"
        >
          {entities.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-6 text-center text-xs leading-relaxed text-muted-foreground">
              <p>
                {committedMarket
                  ? `No tracked public entities in ${committedMarket}.`
                  : "No tracked public entities in the selected market."}
              </p>
              <p className="mt-1">
                Tracked REITs, developers, and municipal counterparties appear once a public screen
                or Digital Twin monitor cites them.
              </p>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-border">
                {visibleEntities.map((entity) => (
                  <li key={entity.id} className="flex items-start justify-between gap-3 py-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-sm font-medium">{entity.name}</p>
                        {entity.ticker ? (
                          <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                            {entity.ticker}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {entity.entity_type.toUpperCase()} · {entity.market}
                      </p>
                      {isSafeHttpUrl(entity.website_url) ? (
                        <a
                          href={entity.website_url.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Public filings / portal
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null}
                    </div>
                    <Badge variant="secondary" className="shrink-0 tabular-nums">
                      {entity.snapshot_count ?? 0} obs
                    </Badge>
                  </li>
                ))}
              </ul>
              {entities.length > ENTITY_PREVIEW_COUNT ? (
                <div className="mt-3 flex justify-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-8"
                    onClick={() => setShowAllEntities((prev) => !prev)}
                  >
                    {showAllEntities ? "Show fewer" : `Show all ${entities.length}`}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </CollapsibleSection>
      </div>
    </div>
  );
}
