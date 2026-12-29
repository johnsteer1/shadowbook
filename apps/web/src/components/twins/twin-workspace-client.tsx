"use client";

import { EventTimeline, type SeverityFilter } from "@/components/twins/event-timeline";
import {
  formatTimestamp,
  safeExternalUrl,
  severityBadgeVariant,
} from "@/components/twins/formatters";
import { HypothesisGaugeList } from "@/components/twins/hypothesis-gauge-list";
import { MonitorsPanel, monitorStatus } from "@/components/twins/monitors-panel";
import { ProbabilityHistoryChart } from "@/components/twins/probability-history-chart";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Input } from "@/components/ui/input";
import { type ApiSchemas, apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  FileText,
  Lock,
  MapPin,
  Search,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

interface TwinWorkspaceClientProps {
  initialTwin: ApiSchemas["TwinDetailResponse"];
  initialHypothesisId?: string | null;
  initialSeverity?: SeverityFilter;
}

interface ResearchBannerState {
  severity: string;
  summary: string;
  recommendedAction: string;
  searchResultCount: number;
  updatedHypotheses: number;
  breachedHypotheses: number;
}

function getDefaultHypothesisId(twin: ApiSchemas["TwinDetailResponse"]): string | null {
  const hypotheses = twin.hypotheses ?? [];
  const breached = hypotheses.find((h) => h.status === "breached");
  if (breached) return breached.id;
  return hypotheses[0]?.id ?? null;
}

function resolveInitialHypothesisId(
  twin: ApiSchemas["TwinDetailResponse"],
  requested: string | null | undefined,
): string | null {
  const hypotheses = twin.hypotheses ?? [];
  if (requested && hypotheses.some((hyp) => hyp.id === requested)) {
    return requested;
  }
  return getDefaultHypothesisId(twin);
}

function extractErrorMessage(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  if ("detail" in error && typeof (error as { detail?: unknown }).detail === "string") {
    return (error as { detail: string }).detail;
  }
  return null;
}

const SEVERITY_FILTER_VALUES: readonly SeverityFilter[] = [
  "all",
  "critical",
  "alert",
  "watch",
  "info",
];

function parseSeverityFilter(
  raw: string | null | undefined,
  fallback: SeverityFilter,
): SeverityFilter {
  if (raw && (SEVERITY_FILTER_VALUES as readonly string[]).includes(raw)) {
    return raw as SeverityFilter;
  }
  return fallback;
}

function syncWorkspaceUrl(nextHypothesisId: string | null, nextSeverity: SeverityFilter) {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (nextHypothesisId) {
    params.set("hyp", nextHypothesisId);
  } else {
    params.delete("hyp");
  }
  if (nextSeverity !== "all") {
    params.set("severity", nextSeverity);
  } else {
    params.delete("severity");
  }
  const query = params.toString();
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
  window.history.replaceState(null, "", nextUrl);
}

export function TwinWorkspaceClient({
  initialTwin,
  initialHypothesisId,
  initialSeverity = "all",
}: TwinWorkspaceClientProps) {
  const searchParams = useSearchParams();
  const urlHypothesisId = searchParams.get("hyp");
  const urlSeverity = searchParams.get("severity");

  const [twin, setTwin] = useState<ApiSchemas["TwinDetailResponse"]>(initialTwin);
  const [selectedHypothesisId, setSelectedHypothesisId] = useState<string | null>(() =>
    resolveInitialHypothesisId(initialTwin, urlHypothesisId ?? initialHypothesisId),
  );
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>(() =>
    parseSeverityFilter(urlSeverity, initialSeverity),
  );
  const [focusPrompt, setFocusPrompt] = useState("");
  const [researchBusy, setResearchBusy] = useState(false);
  const [researchError, setResearchError] = useState<string | null>(null);
  const [researchAuthLocked, setResearchAuthLocked] = useState(false);
  const [researchBanner, setResearchBanner] = useState<ResearchBannerState | null>(null);

  const researchInFlightRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Sync selection from the URL so Back/Forward restores hypothesis & severity filters.
  useEffect(() => {
    setSelectedHypothesisId(resolveInitialHypothesisId(twin, urlHypothesisId));
  }, [twin, urlHypothesisId]);

  useEffect(() => {
    setSeverityFilter(parseSeverityFilter(urlSeverity, "all"));
  }, [urlSeverity]);

  function handleSelectHypothesis(id: string) {
    setSelectedHypothesisId(id);
    syncWorkspaceUrl(id, severityFilter);
  }

  function handleSeverityChange(level: SeverityFilter) {
    setSeverityFilter(level);
    syncWorkspaceUrl(selectedHypothesisId, level);
  }

  const hypotheses = twin.hypotheses ?? [];
  const monitors = twin.monitors ?? [];
  const events = twin.events ?? [];
  const breachedCount = hypotheses.filter((h) => h.status === "breached").length;
  const activeMonitorsCount = monitors.filter((m) => monitorStatus(m) === "active").length;
  const publicLinks = (twin.public_source_urls ?? [])
    .map((url) => safeExternalUrl(url))
    .filter((url): url is string => url !== null);

  const kpiCards = [
    {
      label: "Active Breaches",
      value: breachedCount,
      detail: `of ${hypotheses.length} hypotheses`,
      accent: breachedCount > 0,
    },
    {
      label: "Hypotheses",
      value: hypotheses.length,
      detail: "tracked underwriting",
      accent: false,
    },
    {
      label: "Public Events",
      value: events.length,
      detail: "triaged signals",
      accent: false,
    },
    {
      label: "Active Monitors",
      value: activeMonitorsCount,
      detail: `of ${monitors.length} configured`,
      accent: false,
    },
  ];

  function handleStopResearch() {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    researchInFlightRef.current = false;
    setResearchBusy(false);
  }

  async function handleRunDeepResearch(event?: React.FormEvent) {
    if (event) {
      event.preventDefault();
    }
    if (researchInFlightRef.current) {
      return;
    }
    researchInFlightRef.current = true;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setResearchBusy(true);
    setResearchError(null);
    setResearchAuthLocked(false);
    setResearchBanner(null);

    try {
      const { data, error, response } = await apiClient.POST("/api/twins/{slug}/deep-research", {
        params: { path: { slug: twin.slug } },
        body: {
          focus_prompt: focusPrompt.trim() || null,
          search_mode: "fast",
          max_results: 6,
        },
        signal: controller.signal,
      });

      if (controller.signal.aborted) {
        return;
      }

      if (response.status === 401) {
        setResearchAuthLocked(true);
        setResearchError(
          "Paid trigger locked. Click 'Unlock Paid Triggers' in the top navigation bar, enter your access code, then run Deep Research again.",
        );
        return;
      }

      if (error || !data) {
        setResearchError(
          extractErrorMessage(error) ??
            `Deep research refresh failed (HTTP ${response.status}). Please retry.`,
        );
        return;
      }

      setTwin(data.twin);
      setFocusPrompt("");
      setResearchBanner({
        severity: data.decision.severity,
        summary: data.decision.summary,
        recommendedAction: data.decision.recommended_action,
        searchResultCount: data.search_result_count,
        updatedHypotheses: data.updated_hypotheses,
        breachedHypotheses: data.breached_hypotheses,
      });
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return;
      }
      setResearchError("Network error while running deep research. Please retry.");
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        researchInFlightRef.current = false;
        if (!controller.signal.aborted) {
          setResearchBusy(false);
        }
      }
    }
  }

  return (
    <div className="space-y-4">
      {/* Compact Workspace Header */}
      <section className="space-y-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/"
            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Deal Twins
          </Link>
          <span className="text-muted-foreground">/</span>
          <Badge variant="secondary">{twin.asset_class}</Badge>
          <Badge variant="outline" className="capitalize">
            {twin.status}
          </Badge>
          {breachedCount > 0 ? (
            <Badge variant="destructive">
              {breachedCount} Active {breachedCount === 1 ? "Breach" : "Breaches"}
            </Badge>
          ) : (
            <Badge variant="success">Monitoring</Badge>
          )}
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{twin.name}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5" />
                {twin.market}
                {twin.submarket ? ` · ${twin.submarket}` : ""}
              </span>
              {twin.public_address ? <span>· {twin.public_address}</span> : null}
              <span className="font-mono text-xs tabular-nums">
                Updated {formatTimestamp(twin.updated_at)}
              </span>
            </div>
          </div>

          <div className="no-print flex shrink-0 flex-wrap items-center gap-2">
            <Link
              href={`/briefs/${twin.slug}`}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-border bg-background px-3.5 text-sm font-medium transition-colors hover:bg-accent"
            >
              <FileText className="h-4 w-4" />
              Permalink Brief
            </Link>
          </div>
        </div>

        {/* Single Inline Deep Research Bar */}
        <form
          onSubmit={handleRunDeepResearch}
          className="no-print flex flex-col gap-2 sm:flex-row sm:items-center"
          aria-label="Run deep research"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              type="text"
              value={focusPrompt}
              onChange={(e) => setFocusPrompt(e.target.value)}
              placeholder="Optional research focus (e.g., municipal warehouse permits, SEC tenant filings, impact fees)..."
              className="h-9 pl-9"
              disabled={researchBusy}
              aria-label="Optional deep research focus"
            />
          </div>
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" className="h-9" disabled={researchBusy}>
              <Sparkles className="h-4 w-4" />
              {researchBusy ? "Running Deep Research..." : "Run Deep Research"}
            </Button>
            {researchBusy ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-9"
                onClick={handleStopResearch}
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </Button>
            ) : null}
          </div>
        </form>

        {/* Deep Research Feedback Banners (dismissible) */}
        {researchError ? (
          <div
            className={cn(
              "flex items-start justify-between gap-2 rounded-md border p-3 text-xs",
              researchAuthLocked
                ? "border-amber-200 bg-amber-50 text-amber-900"
                : "border-red-200 bg-red-50 text-red-900",
            )}
          >
            <div className="flex items-start gap-2.5">
              {researchAuthLocked ? (
                <Lock className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <span>{researchError}</span>
            </div>
            <button
              type="button"
              onClick={() => setResearchError(null)}
              aria-label="Dismiss deep research error"
              className="shrink-0 cursor-pointer rounded p-0.5 transition-colors hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {researchBanner ? (
          <div className="space-y-1.5 rounded-md border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-950">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                <span className="font-semibold">Deep Research Triage Completed</span>
                <Badge
                  variant={severityBadgeVariant(researchBanner.severity)}
                  className="uppercase text-[10px]"
                >
                  {researchBanner.severity}
                </Badge>
                <span className="text-emerald-800 tabular-nums">
                  {researchBanner.searchResultCount} public sources ·{" "}
                  {researchBanner.updatedHypotheses} hypotheses updated ·{" "}
                  {researchBanner.breachedHypotheses} breached
                </span>
              </div>
              <button
                type="button"
                onClick={() => setResearchBanner(null)}
                aria-label="Dismiss deep research summary"
                className="shrink-0 cursor-pointer rounded p-0.5 transition-colors hover:bg-emerald-900/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="text-emerald-900">{researchBanner.summary}</p>
            <p className="font-medium text-emerald-950">
              Recommended action: {researchBanner.recommendedAction}
            </p>
          </div>
        ) : null}
      </section>

      {/* 4-Metric Executive KPI Strip */}
      <section aria-label="Workspace metrics" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {kpiCards.map((kpi) => (
          <div
            key={kpi.label}
            className={cn(
              "rounded-lg border bg-card px-3 py-2.5 shadow-xs",
              kpi.accent ? "border-red-200 bg-red-50/40" : "border-border",
            )}
          >
            <p
              className={cn(
                "text-[11px] font-medium uppercase tracking-wide",
                kpi.accent ? "text-red-700" : "text-muted-foreground",
              )}
            >
              {kpi.label}
            </p>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span
                className={cn(
                  "font-mono text-2xl font-semibold leading-none tabular-nums",
                  kpi.accent ? "text-red-700" : "text-foreground",
                )}
              >
                {kpi.value}
              </span>
              <span className="truncate text-[11px] text-muted-foreground">{kpi.detail}</span>
            </div>
          </div>
        ))}
      </section>

      {/* Underwriting Thesis & Public Sources (foldable) */}
      <CollapsibleSection
        title="Underwriting Thesis & Public Sources"
        icon={<FileText className="h-4 w-4" />}
        count={`${publicLinks.length} sources`}
        defaultOpen={true}
      >
        <div className="space-y-3">
          <p className="text-sm leading-relaxed text-foreground/90">{twin.thesis_summary}</p>
          {publicLinks.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {publicLinks.map((url) => (
                <a
                  key={url}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-zinc-400 hover:bg-muted"
                >
                  <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 max-w-[260px] truncate sm:max-w-xs">{url}</span>
                </a>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No public source URLs recorded yet.</p>
          )}
        </div>
      </CollapsibleSection>

      {/* Institutional 12-Column Workspace Grid (7 / 5 split) */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="min-w-0 space-y-4 lg:col-span-7">
          <div className="space-y-1.5">
            {hypotheses.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                Each hypothesis probability updates automatically when always-on public monitors
                ingest new filings, permits, or news.
              </p>
            ) : null}
            <HypothesisGaugeList
              hypotheses={hypotheses}
              selectedHypothesisId={selectedHypothesisId}
              onSelectHypothesis={handleSelectHypothesis}
            />
          </div>
          <ProbabilityHistoryChart
            hypotheses={hypotheses}
            selectedHypothesisId={selectedHypothesisId}
            onSelectHypothesis={handleSelectHypothesis}
          />
        </div>

        <div className="min-w-0 space-y-4 lg:sticky lg:top-20 lg:col-span-5 lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto">
          <EventTimeline
            events={events}
            severityFilter={severityFilter}
            onSeverityChange={handleSeverityChange}
          />
          <MonitorsPanel monitors={monitors} />
        </div>
      </div>
    </div>
  );
}
