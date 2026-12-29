"use client";

import {
  type DeepResearchDepth,
  type DeepResearchStatus,
  type TwinDeepResearchRun,
  isDeepResearchActive,
  useTwinDeepResearch,
} from "@/components/deep-research-provider";
import { EventTimeline, type SeverityFilter } from "@/components/twins/event-timeline";
import {
  formatPercent,
  formatSignedDelta,
  formatTimestamp,
  safeExternalUrl,
  severityBadgeVariant,
} from "@/components/twins/formatters";
import { HypothesisGaugeList } from "@/components/twins/hypothesis-gauge-list";
import { MonitorsPanel, monitorStatus } from "@/components/twins/monitors-panel";
import { ProbabilityHistoryChart } from "@/components/twins/probability-history-chart";
import { AgentProse } from "@/components/ui/agent-prose";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Input } from "@/components/ui/input";
import type { ApiSchemas } from "@/lib/api/client";
import { formatSourceDomain, stripMarkdown } from "@/lib/text-format";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  Lock,
  MapPin,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";

interface TwinWorkspaceClientProps {
  initialTwin: ApiSchemas["TwinDetailResponse"];
  initialHypothesisId?: string | null;
  initialSeverity?: SeverityFilter;
}

type WorkspaceTab = "hypotheses" | "events" | "monitors";

const WORKSPACE_TABS: readonly WorkspaceTab[] = ["hypotheses", "events", "monitors"];

const WORKSPACE_TAB_LABELS: Record<WorkspaceTab, string> = {
  hypotheses: "Hypotheses",
  events: "Events",
  monitors: "Monitors",
};

const RESEARCH_STEPS = [
  { key: "search", label: "Search" },
  { key: "sources", label: "Sources" },
  { key: "triage", label: "Triage" },
] as const;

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

function parseWorkspaceTab(raw: string | null | undefined): WorkspaceTab {
  if (raw && (WORKSPACE_TABS as readonly string[]).includes(raw)) {
    return raw as WorkspaceTab;
  }
  return "hypotheses";
}

function syncWorkspaceUrl(
  nextHypothesisId: string | null,
  nextSeverity: SeverityFilter,
  nextTab: WorkspaceTab,
) {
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
  if (nextTab !== "hypotheses") {
    params.set("tab", nextTab);
  } else {
    params.delete("tab");
  }
  const query = params.toString();
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
  window.history.replaceState(null, "", nextUrl);
}

function researchStepIndex(status: DeepResearchStatus): number {
  switch (status) {
    case "sources_found":
      return 1;
    case "triaging":
      return 2;
    default:
      return 0;
  }
}

interface HypothesisImpact {
  hypothesisId: string;
  hypothesisTitle: string;
  previousProb: number | null;
  newProb: number;
  delta: number | null;
}

function buildHypothesisImpacts(
  run: TwinDeepResearchRun,
  hypotheses: ApiSchemas["HypothesisSummary"][],
): HypothesisImpact[] {
  const result = run.result;
  if (!result) return [];
  const deltas = result.event.hypothesis_deltas ?? [];
  if (deltas.length > 0) {
    return deltas.map((delta) => ({
      hypothesisId: delta.hypothesis_id,
      hypothesisTitle: delta.hypothesis_title,
      previousProb: delta.previous_prob,
      newProb: delta.new_prob,
      delta: delta.delta,
    }));
  }
  const updates = result.decision.hypothesis_updates ?? [];
  const previousById = new Map(
    (run.previousResult?.twin.hypotheses ?? []).map((hyp) => [hyp.id, hyp.current_prob]),
  );
  return updates.map((update) => {
    const previousProb = previousById.get(update.hypothesis_id) ?? null;
    const known = hypotheses.find((hyp) => hyp.id === update.hypothesis_id);
    return {
      hypothesisId: update.hypothesis_id,
      hypothesisTitle: known?.title ?? "Hypothesis",
      previousProb,
      newProb: update.new_prob,
      delta: previousProb === null ? null : update.new_prob - previousProb,
    };
  });
}

/** Local 1s ticker so only the progress card re-renders — never the whole workspace or shell. */
function LiveElapsedTimer({ startedAt }: { startedAt: string | null }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const intervalId = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(intervalId);
  }, []);

  const startMs = startedAt ? new Date(startedAt).getTime() : now;
  const elapsedSeconds = Number.isNaN(startMs)
    ? 0
    : Math.max(0, Math.floor((now - startMs) / 1000));
  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = elapsedSeconds % 60;

  return (
    <span className="font-mono tabular-nums">
      {minutes}:{String(seconds).padStart(2, "0")}
    </span>
  );
}

function LiveDeepResearchProgressCard({
  run,
  onStop,
}: {
  run: TwinDeepResearchRun;
  onStop: () => void;
}) {
  const stepIndex = researchStepIndex(run.status);
  const domains = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ domain: string; url: string; title: string }> = [];
    for (const source of run.discoveredSources) {
      const domain = formatSourceDomain(source.url);
      if (seen.has(domain)) continue;
      seen.add(domain);
      list.push({ domain, url: source.url, title: source.title });
    }
    return list;
  }, [run.discoveredSources]);

  return (
    // biome-ignore lint/a11y/useSemanticElements: status live region wraps rich progress card content
    <div
      role="status"
      aria-live="polite"
      aria-label="Live deep research progress"
      className="block space-y-2.5 rounded-lg border border-amber-200 bg-amber-50/50 p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-700" />
          <span className="text-sm font-semibold text-foreground">
            Live Deep Research in Progress
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-background px-2 py-0.5 text-[11px] font-medium text-amber-900">
            <Clock className="h-3 w-3" />
            <LiveElapsedTimer startedAt={run.startedAt} />
          </span>
        </div>
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={onStop}>
          <Square className="h-3.5 w-3.5" />
          Stop
        </Button>
      </div>

      <ol className="grid grid-cols-3 gap-2" aria-label="Deep research progress">
        {RESEARCH_STEPS.map((step, index) => {
          const complete = index < stepIndex;
          const current = index === stepIndex;
          return (
            <li key={step.key} className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border font-mono text-[10px] font-semibold tabular-nums",
                  complete
                    ? "border-emerald-600 bg-emerald-600 text-white"
                    : current
                      ? "border-amber-600 bg-background text-amber-700"
                      : "border-border bg-background text-muted-foreground",
                )}
              >
                {complete ? <CheckCircle2 className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <span
                className={cn(
                  "truncate text-xs font-medium",
                  complete
                    ? "text-emerald-800"
                    : current
                      ? "text-foreground"
                      : "text-muted-foreground",
                )}
              >
                {step.label}
              </span>
              {index < RESEARCH_STEPS.length - 1 ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "hidden h-px flex-1 sm:block",
                    complete ? "bg-emerald-500" : "bg-border",
                  )}
                />
              ) : null}
            </li>
          );
        })}
      </ol>

      <p className="text-xs leading-relaxed text-foreground/90">
        {run.phaseMessage || "Working on public-data deep research..."}
      </p>

      {domains.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">
            Sources ({run.sourceCount || run.discoveredSources.length}):
          </span>
          {domains.slice(0, 8).map((item) => (
            <span
              key={item.url}
              title={item.title || item.url}
              className="inline-flex max-w-[200px] items-center rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
            >
              <span className="truncate">{item.domain}</span>
            </span>
          ))}
          {domains.length > 8 ? (
            <span className="text-[10px] text-muted-foreground">+{domains.length - 8} more</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function DeepResearchSummaryCard({
  run,
  hypotheses,
  onSelectHypothesis,
  onDismiss,
}: {
  run: TwinDeepResearchRun;
  hypotheses: ApiSchemas["HypothesisSummary"][];
  onSelectHypothesis: (id: string) => void;
  onDismiss: () => void;
}) {
  const result = run.result;
  if (!result) return null;
  const { decision } = result;
  const impacts = buildHypothesisImpacts(run, hypotheses);

  return (
    // biome-ignore lint/a11y/useSemanticElements: status live region wraps rich summary card content
    <div
      role="status"
      aria-live="polite"
      aria-label="Deep research run summary"
      className="block space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
          <span className="text-sm font-semibold text-foreground">Deep Research Run Summary</span>
          <Badge
            variant={severityBadgeVariant(decision.severity)}
            className="uppercase text-[10px]"
          >
            {decision.severity}
          </Badge>
          {run.completedAt ? (
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {formatTimestamp(run.completedAt)}
            </span>
          ) : null}
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {result.search_result_count} sources · {result.updated_hypotheses} updated ·{" "}
            {result.breached_hypotheses} breached
          </span>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss deep research summary"
          className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-emerald-900/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <AgentProse content={decision.summary} size="sm" maxMeasure />

      <div className="rounded-md border-l-2 border-emerald-600 bg-background/80 px-3 py-2">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-800">
          Recommended action
        </p>
        <p className="mt-0.5 max-w-[72ch] text-xs leading-relaxed text-foreground">
          {decision.recommended_action}
        </p>
      </div>

      {impacts.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">Hypothesis impact:</span>
          {impacts.map((impact) => {
            const selectable = hypotheses.some((hyp) => hyp.id === impact.hypothesisId);
            const probabilityText =
              impact.previousProb !== null
                ? `${formatPercent(impact.previousProb)} → ${formatPercent(impact.newProb)}`
                : formatPercent(impact.newProb);
            return (
              <button
                key={impact.hypothesisId}
                type="button"
                onClick={() => onSelectHypothesis(impact.hypothesisId)}
                disabled={!selectable}
                title={`${impact.hypothesisTitle} · ${probabilityText}${
                  impact.delta !== null ? ` (${formatSignedDelta(impact.delta)})` : ""
                }`}
                className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:border-zinc-400 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span className="max-w-[150px] truncate text-foreground">
                  {impact.hypothesisTitle}
                </span>
                <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                  {probabilityText}
                </span>
                {impact.delta !== null ? (
                  <span className="shrink-0 font-mono text-[10px] font-semibold text-foreground tabular-nums">
                    ({formatSignedDelta(impact.delta)})
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function TwinWorkspaceClient({
  initialTwin,
  initialHypothesisId,
  initialSeverity = "all",
}: TwinWorkspaceClientProps) {
  const searchParams = useSearchParams();
  const urlHypothesisId = searchParams.get("hyp");
  const urlSeverity = searchParams.get("severity");
  const urlTab = searchParams.get("tab");

  const [twin, setTwin] = useState<ApiSchemas["TwinDetailResponse"]>(initialTwin);
  const [selectedHypothesisId, setSelectedHypothesisId] = useState<string | null>(() =>
    resolveInitialHypothesisId(initialTwin, urlHypothesisId ?? initialHypothesisId),
  );
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>(() =>
    parseSeverityFilter(urlSeverity, initialSeverity),
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() => parseWorkspaceTab(urlTab));
  const [focusPrompt, setFocusPrompt] = useState("");
  const [depth, setDepth] = useState<DeepResearchDepth>("fast");
  const [thesisOpen, setThesisOpen] = useState(false);

  const { run, startRun, stopRun, retryRun, dismissResult, markRead } = useTwinDeepResearch(
    twin.slug,
  );
  const isResearchActive = isDeepResearchActive(run.status);

  const appliedRunIdRef = useRef<string | null>(null);

  // Apply a completed deep-research payload onto the workspace twin without jumping hypotheses.
  // Never replace fresher server data (e.g. a newer monitor update) with an older retained snapshot.
  useEffect(() => {
    const result = run.result;
    if (!result) return;
    if (result.twin_slug !== twin.slug) return;
    if (appliedRunIdRef.current === result.agent_run_id) return;
    appliedRunIdRef.current = result.agent_run_id;
    setTwin((currentTwin) => {
      const incomingUpdatedAt = Date.parse(result.twin.updated_at);
      const currentUpdatedAt = Date.parse(currentTwin.updated_at);
      if (
        Number.isFinite(incomingUpdatedAt) &&
        Number.isFinite(currentUpdatedAt) &&
        incomingUpdatedAt < currentUpdatedAt
      ) {
        return currentTwin;
      }
      return result.twin;
    });
  }, [run.result, twin.slug]);

  // Keep selection stable across twin refreshes: only change if the URL requests a valid
  // hypothesis or the currently selected one no longer exists.
  useEffect(() => {
    setSelectedHypothesisId((previous) => {
      const hypotheses = twin.hypotheses ?? [];
      if (urlHypothesisId && hypotheses.some((hyp) => hyp.id === urlHypothesisId)) {
        return urlHypothesisId;
      }
      if (previous && hypotheses.some((hyp) => hyp.id === previous)) {
        return previous;
      }
      return getDefaultHypothesisId(twin);
    });
  }, [twin, urlHypothesisId]);

  useEffect(() => {
    setSeverityFilter(parseSeverityFilter(urlSeverity, "all"));
  }, [urlSeverity]);

  useEffect(() => {
    setActiveTab(parseWorkspaceTab(urlTab));
  }, [urlTab]);

  // Visiting this twin clears any unread deep-research completion badge for it.
  useEffect(() => {
    if (!isResearchActive) {
      markRead();
    }
  }, [isResearchActive, markRead]);

  function handleSelectHypothesis(id: string) {
    setSelectedHypothesisId(id);
    syncWorkspaceUrl(id, severityFilter, activeTab);
  }

  // Selecting a hypothesis from the deep-research run summary must also bring the
  // Hypotheses tab (and its chart) into view on mobile.
  function handleSelectHypothesisFromResearch(id: string) {
    setSelectedHypothesisId(id);
    setActiveTab("hypotheses");
    syncWorkspaceUrl(id, severityFilter, "hypotheses");
  }

  function handleSeverityChange(level: SeverityFilter) {
    setSeverityFilter(level);
    syncWorkspaceUrl(selectedHypothesisId, level, activeTab);
  }

  function handleTabChange(tab: WorkspaceTab) {
    setActiveTab(tab);
    syncWorkspaceUrl(selectedHypothesisId, severityFilter, tab);
  }

  function handleRunDeepResearch(event?: FormEvent) {
    if (event) {
      event.preventDefault();
    }
    if (isResearchActive) {
      return;
    }
    const prompt = focusPrompt.trim();
    setFocusPrompt("");
    void startRun({ prompt, depth });
  }

  const hypotheses = twin.hypotheses ?? [];
  const monitors = twin.monitors ?? [];
  const events = twin.events ?? [];
  const breachedCount = hypotheses.filter((h) => h.status === "breached").length;
  const activeMonitorsCount = monitors.filter((m) => monitorStatus(m) === "active").length;
  const publicLinks = (twin.public_source_urls ?? [])
    .map((url) => safeExternalUrl(url))
    .filter((url): url is string => url !== null);
  const thesisPreview = stripMarkdown(twin.thesis_summary ?? "");

  const tabCounts: Record<WorkspaceTab, number> = {
    hypotheses: hypotheses.length,
    events: events.length,
    monitors: monitors.length,
  };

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

  return (
    <div className="space-y-4">
      {/* Compact Workspace Header + Integrated Deep Research Command Strip */}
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

        {/* Integrated Deep Research Command Strip */}
        <form
          onSubmit={handleRunDeepResearch}
          className="no-print flex flex-col gap-2 sm:flex-row sm:items-center"
          aria-label="Run deep research"
        >
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              type="text"
              value={focusPrompt}
              onChange={(e) => setFocusPrompt(e.target.value)}
              placeholder="Optional focus (e.g., municipal permits, SEC tenant filings, impact fees)..."
              className="h-9 pl-9"
              aria-label="Optional deep research focus"
            />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <fieldset
              aria-label="Research depth"
              className="inline-flex h-9 shrink-0 items-center rounded-md border border-border bg-muted/40 p-0.5"
            >
              <button
                type="button"
                onClick={() => setDepth("fast")}
                aria-pressed={depth === "fast"}
                disabled={isResearchActive}
                className={cn(
                  "inline-flex cursor-pointer items-center rounded px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                  depth === "fast"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Fast
              </button>
              <button
                type="button"
                onClick={() => setDepth("advanced")}
                aria-pressed={depth === "advanced"}
                disabled={isResearchActive}
                className={cn(
                  "inline-flex cursor-pointer items-center rounded px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                  depth === "advanced"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Deep
              </button>
            </fieldset>

            {isResearchActive ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-9 min-w-[168px]"
                onClick={stopRun}
              >
                <Square className="h-3.5 w-3.5" />
                Stop Research
              </Button>
            ) : (
              <Button type="submit" size="sm" className="h-9 min-w-[168px]">
                <Sparkles className="h-4 w-4" />
                Run Deep Research
              </Button>
            )}
          </div>
        </form>
      </section>

      {/* Deep Research Run State Surfaces */}
      {isResearchActive ? (
        <LiveDeepResearchProgressCard run={run} onStop={stopRun} />
      ) : run.status === "completed" && run.result ? (
        <DeepResearchSummaryCard
          run={run}
          hypotheses={hypotheses}
          onSelectHypothesis={handleSelectHypothesisFromResearch}
          onDismiss={dismissResult}
        />
      ) : run.status === "cancelled" ? (
        // biome-ignore lint/a11y/useSemanticElements: status live region wraps retry/dismiss controls
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Square className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="text-muted-foreground">
              {run.phaseMessage || "Deep research cancelled."}
              {run.previousResult ? " Previous results remain on this workspace." : ""}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" size="sm" variant="outline" className="h-8" onClick={retryRun}>
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-8" onClick={dismissResult}>
              Dismiss
            </Button>
          </div>
        </div>
      ) : run.status === "auth_locked" ? (
        // biome-ignore lint/a11y/useSemanticElements: status live region wraps retry/dismiss controls
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-950"
        >
          <div className="flex min-w-0 items-start gap-2">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold">Deep Research is locked</p>
              <p className="leading-relaxed">
                {run.errorMessage ||
                  "Paid trigger locked. Click 'Unlock Paid Triggers' in the top navigation bar, enter your access code, then retry."}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" size="sm" variant="outline" className="h-8" onClick={retryRun}>
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-8" onClick={dismissResult}>
              Dismiss
            </Button>
          </div>
        </div>
      ) : run.status === "error" ? (
        <section
          role="alert"
          className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-950"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold">Deep research failed</p>
              <p className="leading-relaxed">
                {run.errorMessage || "Deep research failed. Please retry."}
              </p>
              {run.errorCode ? (
                <p className="font-mono text-[10px] text-red-800">cause: {run.errorCode}</p>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" size="sm" variant="outline" className="h-8" onClick={retryRun}>
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-8" onClick={dismissResult}>
              Dismiss
            </Button>
          </div>
        </section>
      ) : null}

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

      {/* Underwriting Thesis & Public Sources (collapsed by default with 1-line preview) */}
      <CollapsibleSection
        title="Underwriting Thesis & Public Sources"
        icon={<FileText className="h-4 w-4" />}
        count={`${publicLinks.length} sources`}
        open={thesisOpen}
        onOpenChange={setThesisOpen}
        description={
          thesisOpen ? undefined : (
            <span className="block truncate">
              {thesisPreview || "No underwriting thesis summary recorded yet."}
            </span>
          )
        }
      >
        <div className="space-y-3">
          <AgentProse content={twin.thesis_summary} maxMeasure />
          {publicLinks.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {publicLinks.map((url) => (
                <a
                  key={url}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={url}
                  className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-zinc-400 hover:bg-muted"
                >
                  <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 max-w-[220px] truncate">{formatSourceDomain(url)}</span>
                </a>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No public source URLs recorded yet.</p>
          )}
        </div>
      </CollapsibleSection>

      {/* Mobile (< lg) URL-synced workspace tabs */}
      <div className="no-print lg:hidden" role="tablist" aria-label="Workspace sections">
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-muted/40 p-1">
          {WORKSPACE_TABS.map((tab) => {
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleTabChange(tab)}
                className={cn(
                  "inline-flex cursor-pointer items-center justify-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                  active
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span>{WORKSPACE_TAB_LABELS[tab]}</span>
                <span className="font-mono text-[10px] tabular-nums opacity-80">
                  ({tabCounts[tab]})
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Institutional 12-Column Workspace Grid (7 / 5 split, natural flow — zero scroll traps) */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div
          className={cn(
            "min-w-0 space-y-4 lg:col-span-7",
            activeTab !== "hypotheses" && "hidden lg:block",
          )}
        >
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

        <div className="min-w-0 space-y-4 lg:col-span-5">
          <div className={cn(activeTab !== "events" && "hidden lg:block")}>
            <EventTimeline
              events={events}
              severityFilter={severityFilter}
              onSeverityChange={handleSeverityChange}
            />
          </div>
          <div className={cn(activeTab !== "monitors" && "hidden lg:block")}>
            <MonitorsPanel monitors={monitors} />
          </div>
        </div>
      </div>
    </div>
  );
}
