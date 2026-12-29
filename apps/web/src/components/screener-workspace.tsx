"use client";

import {
  DEAL_TYPE_LABELS,
  DEAL_TYPE_OPTIONS,
  DEFAULT_ROLE,
  type DealRole,
  type DealStrategy,
  type DealType,
  MIN_DEAL_PROMPT_WORDS,
  MIN_THESIS_ANGLE_CHARS,
  PRESET_EXAMPLES,
  type PresetExample,
  ROLE_LABELS,
  ROLE_OPTIONS,
  type RecentScreenItem,
  STRATEGY_LABELS,
  STRATEGY_OPTIONS,
  type ScreenerFieldErrors,
  type ScreenerReport,
  type StreamPhase,
  formatScreenerTimestamp,
  getScreenerFieldErrors,
  sanitizeExternalUrl,
  useScreener,
} from "@/components/screener-provider";
import {
  type PromoteTwinInitialValues,
  PromoteTwinModal,
} from "@/components/twins/promote-twin-modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  BookOpen,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Globe,
  History,
  Loader2,
  Lock,
  Radar,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Target,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type InitialRecentScreensResult =
  | { ok: true; items: RecentScreenItem[] }
  | { ok: false; errorMessage: string };

const ASSET_CLASSES = [
  "Multifamily",
  "Industrial",
  "Data Center",
  "Office",
  "Retail",
  "Mixed-Use",
  "Hospitality",
] as const;

const PHASE_STEPS: { key: StreamPhase; label: string }[] = [
  { key: "initializing", label: "Initialize" },
  { key: "searching", label: "Public Search" },
  { key: "synthesizing", label: "Synthesize" },
  { key: "complete", label: "Complete" },
];

const SEVERITY_RANK: Record<"high" | "medium" | "low", number> = {
  high: 0,
  medium: 1,
  low: 2,
};

const PRESET_PILL_CLASS =
  "cursor-pointer rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs font-medium text-foreground transition-colors hover:border-zinc-400 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50";

const FIELD_INPUT_CLASS =
  "flex w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-[invalid=true]:border-red-400 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-200";

const FIELD_SELECT_CLASS =
  "flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

const FIELD_ERROR_CLASS = "text-[11px] font-medium leading-snug text-red-700";

const FIELD_LABEL_CLASS = "block text-xs font-medium text-foreground";

type ScreenerFieldKey = keyof ScreenerFieldErrors;

function focusFieldById(key: ScreenerFieldKey) {
  if (typeof document === "undefined") return;
  const fieldId =
    key === "dealPrompt"
      ? "deal-prompt"
      : key === "market"
        ? "market-input"
        : key === "thesisAngle"
          ? "thesis-angle"
          : "public-urls";
  document.getElementById(fieldId)?.focus();
}

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function verdictBadgeVariant(
  verdict: ScreenerReport["verdict"],
): "success" | "warning" | "destructive" {
  if (verdict === "proceed") return "success";
  if (verdict === "caution") return "warning";
  return "destructive";
}

function verdictAccentBorder(verdict: ScreenerReport["verdict"]): string {
  if (verdict === "proceed") return "border-l-4 border-l-emerald-600";
  if (verdict === "caution") return "border-l-4 border-l-amber-500";
  return "border-l-4 border-l-red-600";
}

function severityBadgeVariant(severity: "high" | "medium" | "low") {
  if (severity === "high") return "destructive" as const;
  if (severity === "medium") return "warning" as const;
  return "secondary" as const;
}

function severityCardClasses(severity: "high" | "medium" | "low"): string {
  if (severity === "high") {
    return "border-l-2 border-l-red-500 bg-red-50/35 border-red-200/70";
  }
  if (severity === "medium") {
    return "border-l-2 border-l-amber-500 bg-amber-50/30 border-amber-200/70";
  }
  return "border-l-2 border-l-zinc-300 bg-muted/25 border-border";
}

function phaseIndex(phase: StreamPhase): number {
  if (phase === "initializing") return 0;
  if (phase === "searching") return 1;
  if (phase === "synthesizing") return 2;
  if (phase === "complete") return 3;
  return -1;
}

function splitThesisSummary(summary: string): { lead: string; bullets: string[] } {
  const cleaned = summary.trim();
  if (!cleaned) return { lead: "", bullets: [] };
  let sentences = cleaned
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((s) => s.trim())
    .filter(Boolean);
  // Drop redundant leading "Verdict: CAUTION (Conviction 54/100)." already shown in the KPI strip
  if (sentences.length > 1 && /^Verdict:\s/i.test(sentences[0])) {
    sentences = sentences.slice(1);
  }
  if (sentences.length <= 1) {
    return { lead: sentences[0] ?? cleaned, bullets: [] };
  }
  return { lead: sentences[0], bullets: sentences.slice(1) };
}

function syncRunUrlParam(runId: string | null) {
  if (typeof window === "undefined") return;
  const nextUrl = runId ? `/screen?run=${encodeURIComponent(runId)}` : "/screen";
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (currentUrl !== nextUrl) {
    window.history.replaceState(null, "", nextUrl);
  }
}

const formatTimestamp = formatScreenerTimestamp;

type RunTelemetry = NonNullable<ReturnType<typeof useScreener>["telemetry"]>;

function telemetryFromRecentItem(item: RecentScreenItem): RunTelemetry {
  return {
    agentRunId: item.id,
    latencyMs: item.latency_ms,
    estimatedCostUsd: item.estimated_cost_usd,
    inputTokens: item.input_tokens,
    outputTokens: item.output_tokens,
  };
}

export function ScreenerWorkspace({
  initialRecent,
  initialRunId = null,
}: {
  initialRecent: InitialRecentScreensResult;
  initialRunId?: string | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    dealPrompt,
    setDealPrompt,
    dealType,
    setDealType,
    strategy,
    setStrategy,
    assetClass,
    setAssetClass,
    market,
    setMarket,
    thesisAngle,
    setThesisAngle,
    role,
    setRole,
    scaleAndBasis,
    setScaleAndBasis,
    counterparty,
    setCounterparty,
    publicUrlsText,
    setPublicUrlsText,
    isStreaming,
    phase,
    phaseMessage,
    authRequired,
    streamError,
    citations,
    report,
    telemetry,
    viewingRecentId,
    recentRefreshVersion,
    applyPreset,
    inspectRecent,
    cancelScreen,
    startScreen,
  } = useScreener();

  const [promoteOpen, setPromoteOpen] = useState(false);
  const [dismissedPhaseNotice, setDismissedPhaseNotice] = useState<string | null>(null);
  const [touchedFields, setTouchedFields] = useState<Partial<Record<ScreenerFieldKey, boolean>>>(
    {},
  );
  const [submitAttempted, setSubmitAttempted] = useState(false);

  // Read `run` reactively from the URL once mounted so Back/Forward navigation re-resolves the
  // displayed archived run. SSR + first hydration render use the server-provided initialRunId.
  const [hasMounted, setHasMounted] = useState(false);
  useEffect(() => {
    setHasMounted(true);
  }, []);
  const rawRunParam = searchParams.get("run");
  const trimmedRunParam = rawRunParam ? rawRunParam.trim() : "";
  const urlRunId = hasMounted ? trimmedRunParam || null : initialRunId;

  // Top deal composer: collapsed to a one-row command bar when inspecting an archived run,
  // expanded when there is nothing to inspect or when a live/new screen is in play.
  const [composerOpen, setComposerOpen] = useState<boolean>(() => {
    const completedCount = initialRecent.ok
      ? initialRecent.items.filter((item) => Boolean(item.report)).length
      : 0;
    if (completedCount === 0) return true;
    if (!viewingRecentId && (dealPrompt.trim().length > 0 || isStreaming || phase !== "idle")) {
      return true;
    }
    return false;
  });

  // Optional Role / Basis / Counterparty / Public URLs disclosure — collapsed unless populated.
  const [optionalOpen, setOptionalOpen] = useState<boolean>(
    (role !== DEFAULT_ROLE ? 1 : 0) +
      (scaleAndBasis.trim().length > 0 ? 1 : 0) +
      (counterparty.trim().length > 0 ? 1 : 0) +
      (publicUrlsText.trim().length > 0 ? 1 : 0) >
      0,
  );

  // Recent public screens state (distinguishing API error from empty data)
  const [recentItems, setRecentItems] = useState<RecentScreenItem[]>(
    initialRecent.ok ? initialRecent.items : [],
  );
  const [recentError, setRecentError] = useState<string | null>(
    initialRecent.ok ? null : initialRecent.errorMessage,
  );
  const [loadingRecent, setLoadingRecent] = useState(false);
  // Mobile/tablet disclosure for the recent rail (desktop always shows the sticky rail list)
  const [mobileRecentOpen, setMobileRecentOpen] = useState(false);

  const refreshRecentScreens = useCallback(async () => {
    setLoadingRecent(true);
    setRecentError(null);
    try {
      const { data, error } = await apiClient.GET("/api/screen/recent", {
        params: { query: { limit: 25 } },
      });
      if (error || !data) {
        setRecentError("Unable to load recent public screens from the API.");
        return;
      }
      setRecentItems(data.items);
    } catch {
      setRecentError("Network error while loading recent public screens.");
    } finally {
      setLoadingRecent(false);
    }
  }, []);

  const lastSeenRefreshVersion = useRef(recentRefreshVersion);
  useEffect(() => {
    if (recentRefreshVersion > lastSeenRefreshVersion.current) {
      lastSeenRefreshVersion.current = recentRefreshVersion;
      void refreshRecentScreens();
    }
  }, [recentRefreshVersion, refreshRecentScreens]);

  // Render-synchronous display resolution (zero SSR empty-state flash):
  // 1) A live run (streaming, or a finished live run still in context) always wins — an archived
  //    ?run= never hydrates over an active/finished live run.
  // 2) Otherwise resolve ?run=<id> directly against recentItems during render.
  // 3) Otherwise default to the latest completed archived run.
  const latestCompletedItem = recentItems.find((item) => Boolean(item.report)) ?? null;
  const matchedUrlItem = urlRunId
    ? (recentItems.find((item) => item.id === urlRunId && Boolean(item.report)) ?? null)
    : null;
  const matchedViewingItem = viewingRecentId
    ? (recentItems.find((item) => item.id === viewingRecentId && Boolean(item.report)) ?? null)
    : null;
  const liveRunActive = isStreaming || (!viewingRecentId && (Boolean(report) || phase !== "idle"));

  const resolvedDisplay = useMemo(() => {
    let nextReport: ScreenerReport | null = null;
    let nextCitations: typeof citations = [];
    let nextTelemetry: RunTelemetry | null = null;
    let nextRecentId: string | null = null;
    let nextArchivedRunNotFound = false;

    if (liveRunActive) {
      nextReport = report;
      nextCitations = citations;
      nextTelemetry = telemetry;
      nextRecentId = viewingRecentId;
    } else if (urlRunId) {
      if (matchedUrlItem?.report) {
        nextReport = matchedUrlItem.report;
        nextCitations = matchedUrlItem.report.public_citations ?? [];
        nextTelemetry = telemetryFromRecentItem(matchedUrlItem);
        nextRecentId = matchedUrlItem.id;
      } else if (recentError && recentItems.length === 0) {
        nextReport = report;
        nextCitations = citations;
        nextTelemetry = telemetry;
        nextRecentId = viewingRecentId;
      } else {
        nextArchivedRunNotFound = true;
      }
    } else {
      const defaultItem = matchedViewingItem ?? latestCompletedItem;
      if (defaultItem?.report) {
        nextReport = defaultItem.report;
        nextCitations = defaultItem.report.public_citations ?? [];
        nextTelemetry = telemetryFromRecentItem(defaultItem);
        nextRecentId = defaultItem.id;
      }
    }

    return {
      displayReport: nextReport,
      displayCitations: nextCitations,
      displayTelemetry: nextTelemetry,
      displayRecentId: nextRecentId,
      archivedRunNotFound: nextArchivedRunNotFound,
    };
  }, [
    citations,
    latestCompletedItem,
    liveRunActive,
    matchedUrlItem,
    matchedViewingItem,
    recentError,
    recentItems.length,
    report,
    telemetry,
    urlRunId,
    viewingRecentId,
  ]);

  const {
    displayReport,
    displayCitations,
    displayTelemetry,
    displayRecentId,
    archivedRunNotFound,
  } = resolvedDisplay;

  // Keep context (`viewingRecentId` + report/citations/telemetry) in sync with the URL and the
  // default selection. Never overwrites an active or finished live run.
  useEffect(() => {
    if (liveRunActive) return;
    if (urlRunId) {
      if (matchedUrlItem && viewingRecentId !== matchedUrlItem.id) {
        inspectRecent(matchedUrlItem);
      }
      return;
    }
    const target = matchedViewingItem ?? latestCompletedItem;
    if (target && viewingRecentId !== target.id) {
      inspectRecent(target);
    }
  }, [
    liveRunActive,
    urlRunId,
    matchedUrlItem,
    matchedViewingItem,
    latestCompletedItem,
    viewingRecentId,
    inspectRecent,
  ]);

  // Keep the URL pointed at the displayed run when no ?run= is present (e.g. returning to plain
  // /screen via the header nav while an archived run or finished live run is in context).
  useEffect(() => {
    if (urlRunId) return;
    if (!liveRunActive && viewingRecentId) {
      syncRunUrlParam(viewingRecentId);
      return;
    }
    const liveRunId = telemetry?.agentRunId;
    if (
      liveRunActive &&
      phase === "complete" &&
      liveRunId &&
      recentItems.some((item) => item.id === liveRunId)
    ) {
      syncRunUrlParam(liveRunId);
    }
  }, [liveRunActive, urlRunId, viewingRecentId, phase, telemetry?.agentRunId, recentItems]);

  // If a live screen just finished and now exists in recentItems, sync ?run= so refresh keeps it
  useEffect(() => {
    if (isStreaming || phase !== "complete" || viewingRecentId || !telemetry?.agentRunId) return;
    const existsInRecent = recentItems.some((item) => item.id === telemetry.agentRunId);
    if (existsInRecent) {
      syncRunUrlParam(telemetry.agentRunId);
    }
  }, [isStreaming, phase, recentItems, telemetry?.agentRunId, viewingRecentId]);

  const promoteInitialValues = useMemo<PromoteTwinInitialValues | undefined>(() => {
    if (!displayReport) return undefined;
    const urls = (displayReport.public_citations ?? [])
      .map((c) => sanitizeExternalUrl(c.url))
      .filter((u): u is string => u !== null);

    return {
      name: displayReport.deal_name,
      assetClass: displayReport.asset_class,
      market: displayReport.market,
      submarket: displayReport.submarket ?? undefined,
      thesisSummary: displayReport.thesis_summary,
      sourceUrls: urls,
      dealType: displayReport.deal_type ?? dealType,
      strategy: displayReport.strategy ?? strategy,
      role: displayReport.role ?? role,
      scaleAndBasis: scaleAndBasis.trim() || undefined,
      counterparty: counterparty.trim() || undefined,
      hypotheses: (displayReport.proposed_hypotheses ?? []).map((hyp) => ({
        title: hyp.title,
        category: hyp.category,
        initial_prob: hyp.initial_prob,
        breach_threshold: hyp.breach_threshold,
        direction: hyp.direction,
        rationale: hyp.rationale,
      })),
      monitors: (displayReport.suggested_monitors ?? []).map((mon) => ({
        name: mon.name,
        query: mon.query,
        frequency: mon.frequency,
      })),
    };
  }, [displayReport, dealType, strategy, role, scaleAndBasis, counterparty]);

  const sortedRedFlags = useMemo(() => {
    if (!displayReport?.red_flags) return [];
    return [...displayReport.red_flags].sort(
      (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
    );
  }, [displayReport?.red_flags]);

  const flagCounts = useMemo(() => {
    let high = 0;
    let medium = 0;
    let low = 0;
    for (const flag of sortedRedFlags) {
      if (flag.severity === "high") high += 1;
      else if (flag.severity === "medium") medium += 1;
      else low += 1;
    }
    return { total: sortedRedFlags.length, high, medium, low };
  }, [sortedRedFlags]);

  const avgHypProb = useMemo(() => {
    const hyps = displayReport?.proposed_hypotheses ?? [];
    if (hyps.length === 0) return null;
    const sum = hyps.reduce((acc, h) => acc + h.initial_prob, 0);
    return Math.round((sum / hyps.length) * 100);
  }, [displayReport?.proposed_hypotheses]);

  const nearBreachCount = useMemo(() => {
    const hyps = displayReport?.proposed_hypotheses ?? [];
    return hyps.filter((hyp) => {
      const probPct = Math.round(hyp.initial_prob * 100);
      const thresholdPct = Math.round(hyp.breach_threshold * 100);
      const bufferPp = hyp.direction === "below" ? probPct - thresholdPct : thresholdPct - probPct;
      return bufferPp > 0 && bufferPp <= 10;
    }).length;
  }, [displayReport?.proposed_hypotheses]);

  const monitorFrequencySummary = useMemo(() => {
    const freqs = Array.from(
      new Set((displayReport?.suggested_monitors ?? []).map((m) => m.frequency)),
    );
    return freqs.length > 0 ? freqs.join(" · ") : "";
  }, [displayReport?.suggested_monitors]);

  const uniqueCitationHosts = useMemo(() => {
    const hosts = new Set<string>();
    for (const citation of displayCitations) {
      const safeUrl = sanitizeExternalUrl(citation.url);
      if (safeUrl) hosts.add(extractHostname(safeUrl));
    }
    return hosts.size;
  }, [displayCitations]);

  const thesisParts = useMemo(
    () => splitThesisSummary(displayReport?.thesis_summary ?? ""),
    [displayReport?.thesis_summary],
  );

  const optionalFieldCount =
    (role !== DEFAULT_ROLE ? 1 : 0) +
    (scaleAndBasis.trim().length > 0 ? 1 : 0) +
    (counterparty.trim().length > 0 ? 1 : 0) +
    (publicUrlsText.trim().length > 0 ? 1 : 0);

  const fieldErrors = useMemo(
    () => getScreenerFieldErrors({ dealPrompt, market, thesisAngle, publicUrlsText }),
    [dealPrompt, market, thesisAngle, publicUrlsText],
  );
  const blockingFieldCount = Object.keys(fieldErrors).length;

  function visibleError(key: ScreenerFieldKey): string | undefined {
    if (!submitAttempted && !touchedFields[key]) return undefined;
    return fieldErrors[key];
  }

  function markTouched(key: ScreenerFieldKey) {
    setTouchedFields((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }

  const recentListOpen = !displayReport || mobileRecentOpen;

  function handlePresetClick(preset: PresetExample) {
    applyPreset(preset);
    setComposerOpen(true);
    setTouchedFields({});
    setSubmitAttempted(false);
  }

  function handleInspectRecent(item: RecentScreenItem) {
    inspectRecent(item);
    syncRunUrlParam(item.id);
    setComposerOpen(false);
    setMobileRecentOpen(false);
  }

  function handleCancelStream() {
    cancelScreen();
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitAttempted(true);

    const errorKeys = Object.keys(fieldErrors) as ScreenerFieldKey[];
    if (errorKeys.length > 0) {
      if (fieldErrors.publicUrls) {
        setOptionalOpen(true);
      }
      const firstKey = errorKeys[0];
      if (firstKey === "publicUrls") {
        window.setTimeout(() => focusFieldById("publicUrls"), 0);
      } else {
        focusFieldById(firstKey);
      }
      return;
    }

    if (dealPrompt.trim().length >= 5) {
      syncRunUrlParam(null);
    }
    await startScreen();
  }

  const activeStepIdx = phaseIndex(phase);
  const showProgressStepper = isStreaming || phase === "error";

  return (
    <div className="space-y-4">
      {/* ================================================================
          TIER A — TOP COLLAPSIBLE DEAL COMPOSER (full workspace width)
         ================================================================ */}
      {composerOpen ? (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-zinc-700" />
              <span className="text-sm font-semibold tracking-tight text-foreground">
                Public Deal Parameters
              </span>
              <Badge variant="outline" className="font-mono text-[10px] uppercase">
                Public Only
              </Badge>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setComposerOpen(false)}
              className="h-7 shrink-0 cursor-pointer px-2 text-xs"
            >
              <ChevronUp className="h-3.5 w-3.5" />
              Collapse
            </Button>
          </div>

          <div className="space-y-3 p-3.5 sm:p-4">
            {/* Public workspace notice — zero confidential inputs */}
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-md border-l-2 border-l-zinc-400 bg-muted/40 px-3 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
              <p className="min-w-0">
                100% public workspace — screens and twins are publicly readable. Use public deals or
                hypothetical scenarios only; never enter confidential terms.
              </p>
              <Link
                href="/guide"
                className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground underline decoration-zinc-300 underline-offset-2 transition-colors hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <BookOpen className="h-3 w-3" />
                Read the Guide
              </Link>
            </div>

            {/* Five real, publicly documented deal presets */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-0.5 inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                <Sparkles className="h-3 w-3" />
                Public deal presets
              </span>
              {PRESET_EXAMPLES.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => handlePresetClick(preset)}
                  disabled={isStreaming}
                  className={PRESET_PILL_CLASS}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} noValidate className="space-y-3">
              {/* Deal / Target — a specific deal, never a bare market or ticker */}
              <div className="space-y-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <label htmlFor="deal-prompt" className={FIELD_LABEL_CLASS}>
                    Deal / Target <span className="text-muted-foreground">*</span>
                  </label>
                  <span className="text-[11px] text-muted-foreground">
                    Specific deal — asset, location, structure &amp; counterparty (not a bare market
                    or ticker)
                  </span>
                </div>
                <textarea
                  id="deal-prompt"
                  rows={2}
                  required
                  aria-required="true"
                  aria-invalid={visibleError("dealPrompt") ? true : undefined}
                  aria-describedby={visibleError("dealPrompt") ? "deal-prompt-error" : undefined}
                  value={dealPrompt}
                  onChange={(e) => setDealPrompt(e.target.value)}
                  onBlur={() => markTouched("dealPrompt")}
                  disabled={isStreaming}
                  placeholder="e.g., Terreno Realty $194.3M acquisition of three Doral & Kearny distribution buildings (36% leased at closing)"
                  className={FIELD_INPUT_CLASS}
                />
                {visibleError("dealPrompt") ? (
                  <p id="deal-prompt-error" className={FIELD_ERROR_CLASS}>
                    {visibleError("dealPrompt")}
                  </p>
                ) : null}
              </div>

              {/* Structured deal ontology + asset class + market */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1">
                  <label htmlFor="deal-type" className={FIELD_LABEL_CLASS}>
                    Deal Type <span className="text-muted-foreground">*</span>
                  </label>
                  <select
                    id="deal-type"
                    required
                    value={dealType}
                    onChange={(e) => setDealType(e.target.value as DealType)}
                    disabled={isStreaming}
                    className={FIELD_SELECT_CLASS}
                  >
                    {DEAL_TYPE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="deal-strategy" className={FIELD_LABEL_CLASS}>
                    Strategy <span className="text-muted-foreground">*</span>
                  </label>
                  <select
                    id="deal-strategy"
                    required
                    value={strategy}
                    onChange={(e) => setStrategy(e.target.value as DealStrategy)}
                    disabled={isStreaming}
                    className={FIELD_SELECT_CLASS}
                  >
                    {STRATEGY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="asset-class" className={FIELD_LABEL_CLASS}>
                    Asset Class <span className="text-muted-foreground">*</span>
                  </label>
                  <select
                    id="asset-class"
                    required
                    value={assetClass}
                    onChange={(e) => setAssetClass(e.target.value)}
                    disabled={isStreaming}
                    className={FIELD_SELECT_CLASS}
                  >
                    {ASSET_CLASSES.map((sector) => (
                      <option key={sector} value={sector}>
                        {sector}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="market-input" className={FIELD_LABEL_CLASS}>
                    Market / Submarket <span className="text-muted-foreground">*</span>
                  </label>
                  <Input
                    id="market-input"
                    type="text"
                    required
                    aria-required="true"
                    aria-invalid={visibleError("market") ? true : undefined}
                    aria-describedby={visibleError("market") ? "market-input-error" : undefined}
                    value={market}
                    onChange={(e) => setMarket(e.target.value)}
                    onBlur={() => markTouched("market")}
                    disabled={isStreaming}
                    placeholder="e.g., Austin, TX"
                  />
                  {visibleError("market") ? (
                    <p id="market-input-error" className={FIELD_ERROR_CLASS}>
                      {visibleError("market")}
                    </p>
                  ) : null}
                </div>
              </div>

              {/* Thesis / Risk to Red-Team (required, min 20 chars) */}
              <div className="space-y-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <label htmlFor="thesis-angle" className={FIELD_LABEL_CLASS}>
                    Thesis / Risk to Red-Team <span className="text-muted-foreground">*</span>
                  </label>
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {thesisAngle.trim().length}/{MIN_THESIS_ANGLE_CHARS} chars min
                  </span>
                </div>
                <textarea
                  id="thesis-angle"
                  rows={2}
                  required
                  aria-required="true"
                  aria-invalid={visibleError("thesisAngle") ? true : undefined}
                  aria-describedby={visibleError("thesisAngle") ? "thesis-angle-error" : undefined}
                  value={thesisAngle}
                  onChange={(e) => setThesisAngle(e.target.value)}
                  onBlur={() => markTouched("thesisAngle")}
                  disabled={isStreaming}
                  placeholder="e.g., Red-team whether 64% vacant infill lease-up can hit a 5.0% stabilized cap rate amid tariff and port-volume headwinds."
                  className={FIELD_INPUT_CLASS}
                />
                {visibleError("thesisAngle") ? (
                  <p id="thesis-angle-error" className={FIELD_ERROR_CLASS}>
                    {visibleError("thesisAngle")}
                  </p>
                ) : null}
              </div>

              {/* Optional deal-specification metadata + public URLs */}
              <details
                open={optionalOpen}
                onToggle={(e) => setOptionalOpen(e.currentTarget.open)}
                className="group rounded-md border border-border/80 bg-muted/20 px-3 py-2"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    Role, Basis, Counterparty &amp; Public URLs
                    {optionalFieldCount > 0 ? (
                      <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-foreground">
                        {optionalFieldCount} set
                      </span>
                    ) : null}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                </summary>
                <div className="mt-2.5 grid gap-3 border-t border-border/60 pt-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="deal-role" className={FIELD_LABEL_CLASS}>
                      Your Role
                    </label>
                    <select
                      id="deal-role"
                      value={role}
                      onChange={(e) => setRole(e.target.value as DealRole)}
                      disabled={isStreaming}
                      className={FIELD_SELECT_CLASS}
                    >
                      {ROLE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="scale-and-basis" className={FIELD_LABEL_CLASS}>
                      Scale &amp; Indicative Basis
                    </label>
                    <Input
                      id="scale-and-basis"
                      type="text"
                      value={scaleAndBasis}
                      onChange={(e) => setScaleAndBasis(e.target.value)}
                      disabled={isStreaming}
                      placeholder="e.g., $48M / $185 per SF"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="counterparty" className={FIELD_LABEL_CLASS}>
                      Sponsor / Owner / Counterparty
                    </label>
                    <Input
                      id="counterparty"
                      type="text"
                      value={counterparty}
                      onChange={(e) => setCounterparty(e.target.value)}
                      disabled={isStreaming}
                      placeholder="e.g., Terreno Realty / Link Logistics"
                    />
                  </div>

                  <div className="space-y-1 sm:col-span-2">
                    <label htmlFor="public-urls" className={FIELD_LABEL_CLASS}>
                      Public Reference URLs
                    </label>
                    <textarea
                      id="public-urls"
                      rows={2}
                      aria-invalid={visibleError("publicUrls") ? true : undefined}
                      aria-describedby={
                        visibleError("publicUrls") ? "public-urls-error" : undefined
                      }
                      value={publicUrlsText}
                      onChange={(e) => setPublicUrlsText(e.target.value)}
                      onBlur={() => markTouched("publicUrls")}
                      disabled={isStreaming}
                      placeholder="https://sec.gov/... (one public HTTP/HTTPS URL per line)"
                      className="flex w-full rounded-md border border-input bg-background px-3 py-1.5 font-mono text-xs shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-[invalid=true]:border-red-400"
                    />
                    {visibleError("publicUrls") ? (
                      <p id="public-urls-error" className={FIELD_ERROR_CLASS}>
                        {visibleError("publicUrls")}
                      </p>
                    ) : null}
                  </div>
                </div>
              </details>

              {/* Submit row */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
                <p className="min-w-0 text-[11px] leading-snug text-muted-foreground">
                  {isStreaming
                    ? phaseMessage || "Streaming public red-team screen..."
                    : submitAttempted && blockingFieldCount > 0
                      ? `Fix ${blockingFieldCount} highlighted ${blockingFieldCount === 1 ? "field" : "fields"} to run the screen.`
                      : `Shadowbook screens a specific deal using 100% public filings, permits, and market signals (${MIN_DEAL_PROMPT_WORDS}+ word deal description).`}
                </p>
                <div className="flex shrink-0 items-center gap-2">
                  {isStreaming ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleCancelStream}
                      className="cursor-pointer"
                    >
                      <Square className="h-3.5 w-3.5" />
                      Stop
                    </Button>
                  ) : null}
                  <Button type="submit" disabled={isStreaming} className="cursor-pointer">
                    {isStreaming ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Streaming Red-Team Screen...
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" />
                        Run 60s Red-Team Screen
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </Card>
      ) : (
        <Card>
          <div className="flex min-h-[52px] flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <span className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold tracking-tight text-foreground">
                <ShieldAlert className="h-4 w-4 text-zinc-700" />
                New Public Red-Team Screen
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_EXAMPLES.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => handlePresetClick(preset)}
                    disabled={isStreaming}
                    className={PRESET_PILL_CLASS}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => setComposerOpen(true)}
              className="shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5" />
              New Screen
            </Button>
          </div>
        </Card>
      )}

      {/* ================================================================
          TIER B — ASYMMETRIC CONTENT-SIZED MASTER-DETAIL WORKSPACE
         ================================================================ */}
      <div className="grid items-start gap-5 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)] 2xl:grid-cols-[320px_minmax(0,1fr)]">
        {/* LEFT RAIL — Recent Public Screens (sticky on lg+, collapsible on mobile/tablet) */}
        <aside className="min-w-0 lg:sticky lg:top-20">
          <Card>
            <div className="flex items-center justify-between gap-2 px-3.5 pt-2.5 pb-1">
              <div className="flex min-w-0 items-center gap-2">
                <History className="h-4 w-4 shrink-0 text-zinc-700" />
                <h2 className="text-sm font-semibold tracking-tight text-foreground">
                  Recent Public Screens
                </h2>
                {recentItems.length > 0 ? (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    ({recentItems.length})
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {displayReport ? (
                  <button
                    type="button"
                    onClick={() => setMobileRecentOpen((v) => !v)}
                    aria-expanded={recentListOpen}
                    aria-label="Toggle recent public screens"
                    className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
                  >
                    <ChevronDown
                      className={cn("h-4 w-4 transition-transform", recentListOpen && "rotate-180")}
                    />
                  </button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={refreshRecentScreens}
                  disabled={loadingRecent}
                  aria-label="Refresh recent screens"
                  className="h-7 w-7 px-0"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", loadingRecent && "animate-spin")} />
                </Button>
              </div>
            </div>

            <p className="px-3.5 pb-2 text-[11px] leading-snug text-muted-foreground">
              Open to inspect read-only — no access code needed.
            </p>

            {displayReport && !recentListOpen ? (
              <div className="flex items-center justify-between gap-1.5 px-3.5 pb-2 text-[11px] text-muted-foreground lg:hidden">
                <span>Tap chevron to browse or switch archived runs</span>
              </div>
            ) : null}

            <div
              className={cn("border-t border-border p-2.5", !recentListOpen && "hidden lg:block")}
            >
              {recentError ? (
                <div className="rounded-md border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-900">
                  <p className="font-medium">Unable to load recent screens</p>
                  <p className="mt-0.5 text-amber-800">{recentError}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-2 h-7 text-xs"
                    onClick={refreshRecentScreens}
                    disabled={loadingRecent}
                  >
                    Retry
                  </Button>
                </div>
              ) : recentItems.length === 0 ? (
                <div className="rounded-md border border-dashed border-border p-4 text-center text-xs leading-relaxed text-muted-foreground">
                  <p>
                    No completed public screens yet. Select a public deal preset above to run your
                    first 60-second red-team screen.
                  </p>
                  <Link
                    href="/guide"
                    className="mt-2 inline-flex items-center gap-1 font-medium text-foreground underline decoration-zinc-300 underline-offset-2 transition-colors hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <BookOpen className="h-3 w-3" />
                    Read the Guide
                  </Link>
                </div>
              ) : (
                <div className="max-h-[60vh] space-y-1.5 overflow-y-auto pr-1 lg:max-h-[calc(100vh-11rem)]">
                  {recentItems.map((item) => {
                    const selected = displayRecentId === item.id;
                    const itemVerdict = item.report?.verdict;
                    const conviction = item.report?.conviction_score;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleInspectRecent(item)}
                        disabled={!item.report}
                        aria-pressed={selected}
                        className={cn(
                          "w-full cursor-pointer rounded-md border px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                          selected
                            ? "border-zinc-900 bg-zinc-900/[0.04] ring-1 ring-zinc-900/15"
                            : "border-border bg-background hover:border-zinc-400 hover:bg-muted/40",
                        )}
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <p className="line-clamp-1 text-[13px] font-medium leading-snug text-foreground">
                            {item.report?.deal_name || item.input_summary}
                          </p>
                          {itemVerdict ? (
                            <Badge
                              variant={verdictBadgeVariant(itemVerdict)}
                              className="shrink-0 px-1.5 py-0 text-[10px] uppercase"
                            >
                              {itemVerdict}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                          {typeof conviction === "number" ? (
                            <span className="shrink-0 rounded bg-zinc-100 px-1 font-mono text-[10px] font-semibold text-zinc-800">
                              {conviction}
                            </span>
                          ) : null}
                          <span className="truncate">
                            {item.report
                              ? `${item.report.asset_class} · ${item.report.market}`
                              : item.input_summary}
                          </span>
                        </div>
                        <p className="mt-0.5 font-mono text-[10px] tabular-nums text-muted-foreground/80">
                          {formatTimestamp(item.started_at)}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </Card>
        </aside>

        {/* MAIN CANVAS */}
        <div className="min-w-0 space-y-4">
          {/* 401 Access Gate Banner */}
          {authRequired ? (
            <Card className="border-amber-300 bg-amber-50/70">
              <CardHeader className="p-4">
                <CardTitle className="flex items-center gap-2 text-base text-amber-950">
                  <Lock className="h-4 w-4" />
                  Paid Trigger Locked — Operator Access Required
                </CardTitle>
                <CardDescription className="text-xs text-amber-900">
                  Live Parallel web search and LLM screening are gated to protect daily spend caps.
                  Click <strong>&ldquo;Unlock Paid Triggers&rdquo;</strong> in the top-right header,
                  enter the operator access code, and re-run your screen. You can inspect any entry
                  in <strong>Recent Public Screens</strong> without unlocking.
                </CardDescription>
              </CardHeader>
            </Card>
          ) : null}

          {/* Error Banner */}
          {streamError ? (
            <Card className="border-red-200 bg-red-50/60">
              <CardHeader className="p-4">
                <CardTitle className="flex items-center gap-2 text-base text-red-900">
                  <AlertTriangle className="h-4 w-4" />
                  Screening Error
                </CardTitle>
                <CardDescription className="text-xs text-red-800">{streamError}</CardDescription>
              </CardHeader>
            </Card>
          ) : null}

          {/* Compact dismissible status notice (e.g. "Screening cancelled.") */}
          {phase === "idle" &&
          phaseMessage.trim().length > 0 &&
          dismissedPhaseNotice !== phaseMessage ? (
            <output className="flex items-start justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
              <span>{phaseMessage}</span>
              <button
                type="button"
                onClick={() => setDismissedPhaseNotice(phaseMessage)}
                aria-label="Dismiss status message"
                className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </output>
          ) : null}

          {/* Archived run not found notice (explicit ?run=<id> that isn't in the recent list) */}
          {archivedRunNotFound ? (
            <Card className="border-amber-300 bg-amber-50/70">
              <CardHeader className="p-4">
                <CardTitle className="flex items-center gap-2 text-base text-amber-950">
                  <AlertTriangle className="h-4 w-4" />
                  Archived Run Not Found
                </CardTitle>
                <CardDescription className="text-xs text-amber-900">
                  No archived public screen matches run ID{" "}
                  <span className="break-all font-mono">{urlRunId}</span>. It may have expired or
                  the shared link may be mistyped.
                </CardDescription>
                <div className="mt-2 flex flex-wrap gap-2">
                  {latestCompletedItem ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleInspectRecent(latestCompletedItem)}
                    >
                      View Latest Public Screen
                    </Button>
                  ) : null}
                  <Button type="button" size="sm" onClick={() => setComposerOpen(true)}>
                    Start New Screen
                  </Button>
                </div>
              </CardHeader>
            </Card>
          ) : null}

          {/* Live Phase Progress Stepper (streaming or error) */}
          {showProgressStepper ? (
            <Card>
              <CardContent className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    {isStreaming ? (
                      <Loader2 className="h-4 w-4 animate-spin text-zinc-700" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-red-700" />
                    )}
                    <span>Live Public Red-Team Stream</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {telemetry ? (
                      <div className="flex items-center gap-3 font-mono text-xs tabular-nums text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {(telemetry.latencyMs / 1000).toFixed(1)}s
                        </span>
                        <span>${telemetry.estimatedCostUsd.toFixed(4)}</span>
                      </div>
                    ) : null}
                    {isStreaming ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleCancelStream}
                        className="h-7 px-2 text-xs"
                      >
                        <Square className="h-3.5 w-3.5" />
                        Stop
                      </Button>
                    ) : null}
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-4 gap-2">
                  {PHASE_STEPS.map((step, idx) => {
                    const done = activeStepIdx > idx;
                    const current = activeStepIdx === idx && isStreaming;
                    return (
                      <div key={step.key} className="space-y-1.5">
                        <div
                          className={cn(
                            "h-1.5 rounded-full transition-colors",
                            done
                              ? "bg-zinc-900"
                              : current
                                ? "animate-pulse bg-zinc-500"
                                : "bg-zinc-200",
                          )}
                        />
                        <p
                          className={cn(
                            "text-[11px] font-medium",
                            done || current ? "text-foreground" : "text-muted-foreground",
                          )}
                        >
                          {step.label}
                        </p>
                      </div>
                    );
                  })}
                </div>

                {phaseMessage ? (
                  <p className="mt-2.5 text-xs text-muted-foreground">{phaseMessage}</p>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          {/* Empty State (no live run, no report, no citations) */}
          {!displayReport &&
          displayCitations.length === 0 &&
          !isStreaming &&
          !authRequired &&
          !streamError &&
          !archivedRunNotFound ? (
            <Card className="border-dashed">
              <CardHeader className="p-5">
                <CardTitle className="text-base">Ready for 60-Second Red-Team Screening</CardTitle>
                <CardDescription className="text-sm">
                  Pick one of the five public deal presets above or describe a specific public CRE
                  deal to stream live Parallel web searches, cited filings, severity-ranked red
                  flags, and falsifiable hypotheses. Never enter confidential terms — every screen
                  is publicly readable.
                </CardDescription>
                <div className="mt-3 flex flex-wrap gap-2">
                  {!composerOpen ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setComposerOpen(true)}
                      className="cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Open Deal Composer
                    </Button>
                  ) : null}
                  <Link
                    href="/guide"
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    Read the Guide
                  </Link>
                </div>
              </CardHeader>
            </Card>
          ) : null}

          {/* Final ScreenerReport Display */}
          {displayReport ? (
            <div key={displayRecentId ?? displayReport.deal_name} className="space-y-4">
              {/* 1. Executive Verdict Card (Always Open, Tier 1) */}
              <Card className={cn("overflow-hidden", verdictAccentBorder(displayReport.verdict))}>
                <CardHeader className="p-4 pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="secondary" className="text-[11px]">
                          {displayReport.asset_class}
                        </Badge>
                        <span className="text-xs font-medium text-muted-foreground">
                          {displayReport.market}
                          {displayReport.submarket ? ` · ${displayReport.submarket}` : ""}
                        </span>
                        {displayReport.deal_type ? (
                          <Badge variant="outline" className="text-[10px] font-medium">
                            {DEAL_TYPE_LABELS[displayReport.deal_type]}
                          </Badge>
                        ) : null}
                        {displayReport.strategy ? (
                          <Badge variant="outline" className="text-[10px] font-medium">
                            {STRATEGY_LABELS[displayReport.strategy]}
                          </Badge>
                        ) : null}
                        {displayReport.role ? (
                          <Badge variant="outline" className="text-[10px] font-medium">
                            {ROLE_LABELS[displayReport.role]}
                          </Badge>
                        ) : null}
                        {displayRecentId ? (
                          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                            <CheckCircle2 className="h-3 w-3 text-emerald-700" />
                            Saved run
                          </span>
                        ) : null}
                      </div>
                      <h2 className="text-xl font-semibold leading-snug tracking-tight text-foreground">
                        {displayReport.deal_name}
                      </h2>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Badge
                        variant={verdictBadgeVariant(displayReport.verdict)}
                        className="px-2.5 py-1 text-xs font-semibold uppercase tracking-wider"
                      >
                        {displayReport.verdict}
                      </Badge>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setPromoteOpen(true)}
                      >
                        <Building2 className="h-3.5 w-3.5" />
                        Promote to Twin
                      </Button>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-3.5 p-4 pt-0">
                  {/* 4-Metric Executive KPI Strip */}
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-md border border-border bg-muted/30 p-2.5">
                      <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                        Conviction
                      </p>
                      <p className="mt-0.5 font-mono text-lg font-semibold leading-tight tabular-nums">
                        {displayReport.conviction_score}
                        <span className="text-xs font-normal text-muted-foreground">/100</span>
                      </p>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
                        <div
                          className={cn(
                            "h-full rounded-full transition-[width]",
                            displayReport.verdict === "proceed"
                              ? "bg-emerald-600"
                              : displayReport.verdict === "caution"
                                ? "bg-amber-500"
                                : "bg-red-600",
                          )}
                          style={{
                            width: `${Math.min(100, Math.max(0, displayReport.conviction_score))}%`,
                          }}
                        />
                      </div>
                    </div>

                    <div className="rounded-md border border-border bg-muted/30 p-2.5">
                      <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                        Red Flags
                      </p>
                      <p className="mt-0.5 font-mono text-lg font-semibold leading-tight tabular-nums">
                        {flagCounts.total}
                      </p>
                      <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                        {flagCounts.high > 0 ? (
                          <span className="font-medium text-red-700">{flagCounts.high} high</span>
                        ) : (
                          <span>0 high</span>
                        )}
                        {" · "}
                        <span>{flagCounts.medium} med</span>
                      </p>
                    </div>

                    <div className="rounded-md border border-border bg-muted/30 p-2.5">
                      <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                        Hypotheses
                      </p>
                      <p className="mt-0.5 font-mono text-lg font-semibold leading-tight tabular-nums">
                        {displayReport.proposed_hypotheses?.length ?? 0}
                      </p>
                      <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                        {avgHypProb !== null ? `Avg prob ${avgHypProb}%` : "None proposed"}
                      </p>
                    </div>

                    <div className="rounded-md border border-border bg-muted/30 p-2.5">
                      <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                        Public Sources
                      </p>
                      <p className="mt-0.5 font-mono text-lg font-semibold leading-tight tabular-nums">
                        {displayCitations.length}
                      </p>
                      <p className="mt-1 truncate font-mono text-[11px] tabular-nums text-muted-foreground">
                        {displayTelemetry
                          ? `${(displayTelemetry.latencyMs / 1000).toFixed(1)}s · $${displayTelemetry.estimatedCostUsd.toFixed(3)}`
                          : "Public filings"}
                      </p>
                    </div>
                  </div>

                  {/* Scannable Executive Takeaway (Lead + Supporting Bullets) */}
                  {thesisParts.lead ? (
                    <div className="rounded-md border border-border/80 bg-zinc-50/70 p-3">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        Underwriting Takeaway
                      </p>
                      <p className="mt-1 text-sm font-medium leading-relaxed text-zinc-900">
                        {thesisParts.lead}
                      </p>
                      {thesisParts.bullets.length > 0 ? (
                        <ul className="mt-2 space-y-1.5 border-t border-border/60 pt-2 text-sm leading-relaxed text-zinc-700">
                          {thesisParts.bullets.map((sentence) => (
                            <li key={sentence} className="flex items-start gap-2">
                              <span
                                className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400"
                                aria-hidden="true"
                              />
                              <span>{sentence}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </CardContent>
              </Card>

              {/* 2. Primary Analytical Grid (Tier 2 — open by default, side-by-side on 2xl) */}
              <div className="grid items-start gap-4 2xl:grid-cols-2">
                <CollapsibleSection
                  title="Red-Flag Matrix"
                  icon={<AlertTriangle className="h-4 w-4 text-zinc-700" />}
                  count={flagCounts.total}
                  defaultOpen
                  meta={
                    <>
                      {flagCounts.high > 0 ? (
                        <Badge
                          variant="destructive"
                          className="px-1.5 py-0 font-mono text-[10px] tabular-nums"
                        >
                          {flagCounts.high} HIGH
                        </Badge>
                      ) : null}
                      {flagCounts.medium > 0 ? (
                        <Badge
                          variant="warning"
                          className="px-1.5 py-0 font-mono text-[10px] tabular-nums"
                        >
                          {flagCounts.medium} MED
                        </Badge>
                      ) : null}
                      {flagCounts.low > 0 ? (
                        <Badge
                          variant="secondary"
                          className="hidden px-1.5 py-0 font-mono text-[10px] tabular-nums sm:inline-flex"
                        >
                          {flagCounts.low} LOW
                        </Badge>
                      ) : null}
                    </>
                  }
                  headerClassName="px-4 py-2.5 sm:px-4"
                  contentClassName="p-3.5 sm:p-4"
                >
                  {sortedRedFlags.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No material red flags were surfaced in this run.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {sortedRedFlags.map((flag, idx) => {
                        const safeUrl = sanitizeExternalUrl(flag.citation_url);
                        return (
                          <div
                            key={`${flag.title}-${idx}`}
                            className={cn(
                              "rounded-md border p-3",
                              severityCardClasses(flag.severity),
                            )}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-sm font-semibold text-foreground">{flag.title}</p>
                              <Badge
                                variant={severityBadgeVariant(flag.severity)}
                                className="shrink-0 px-1.5 py-0 text-[10px] uppercase"
                              >
                                {flag.severity}
                              </Badge>
                            </div>
                            <p className="mt-1.5 text-sm leading-relaxed text-zinc-700">
                              {flag.detail}
                            </p>
                            {safeUrl ? (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-2 inline-flex items-center gap-1 rounded border border-border/80 bg-background px-2 py-0.5 font-mono text-[11px] text-zinc-700 transition-colors hover:border-zinc-400 hover:text-zinc-950"
                              >
                                {extractHostname(safeUrl)}
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CollapsibleSection>

                <CollapsibleSection
                  title="Proposed Underwriting Hypotheses"
                  icon={<Target className="h-4 w-4 text-zinc-700" />}
                  count={displayReport.proposed_hypotheses?.length ?? 0}
                  defaultOpen
                  meta={
                    <>
                      {avgHypProb !== null ? (
                        <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                          Avg {avgHypProb}%
                        </span>
                      ) : null}
                      {nearBreachCount > 0 ? (
                        <Badge
                          variant="warning"
                          className="px-1.5 py-0 font-mono text-[10px] tabular-nums"
                        >
                          {nearBreachCount} near breach
                        </Badge>
                      ) : null}
                    </>
                  }
                  headerClassName="px-4 py-2.5 sm:px-4"
                  contentClassName="p-3.5 sm:p-4"
                >
                  {!displayReport.proposed_hypotheses ||
                  displayReport.proposed_hypotheses.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No hypotheses proposed.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {displayReport.proposed_hypotheses.map((hyp, idx) => {
                        const probPct = Math.round(hyp.initial_prob * 100);
                        const thresholdPct = Math.round(hyp.breach_threshold * 100);
                        const bufferPp =
                          hyp.direction === "below"
                            ? probPct - thresholdPct
                            : thresholdPct - probPct;
                        const nearBreach = bufferPp > 0 && bufferPp <= 10;
                        return (
                          <div
                            key={`${hyp.title}-${idx}`}
                            className="rounded-md border border-border bg-background p-3"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <p className="text-sm font-semibold text-foreground">{hyp.title}</p>
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums",
                                    nearBreach
                                      ? "bg-amber-100 text-amber-900"
                                      : "bg-zinc-100 text-zinc-700",
                                  )}
                                >
                                  {bufferPp > 0
                                    ? `+${bufferPp}pp buffer`
                                    : bufferPp === 0
                                      ? "0pp (at breach)"
                                      : `${bufferPp}pp breached`}
                                </span>
                                <Badge variant="outline" className="text-[10px] capitalize">
                                  {hyp.category.replace(/_/g, " ")}
                                </Badge>
                              </div>
                            </div>
                            <div className="mt-2 flex items-center justify-between text-xs tabular-nums">
                              <span className="font-medium text-foreground">
                                Initial Prob: <span className="font-mono">{probPct}%</span>
                              </span>
                              <span className="text-muted-foreground">
                                Breach if {hyp.direction}{" "}
                                <span className="font-mono font-medium text-foreground">
                                  {thresholdPct}%
                                </span>
                              </span>
                            </div>
                            <div className="relative mt-1.5 h-2 w-full rounded-full bg-zinc-100">
                              <div
                                className="h-full rounded-full bg-zinc-900"
                                style={{ width: `${probPct}%` }}
                              />
                              <div
                                className="absolute top-0 h-2 w-0.5 bg-red-600"
                                style={{ left: `${thresholdPct}%` }}
                                title={`Breach threshold: ${thresholdPct}%`}
                              />
                            </div>
                            <p className="mt-2 text-xs leading-relaxed text-zinc-600">
                              {hyp.rationale}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CollapsibleSection>
              </div>

              {/* 3. Secondary Scalable Artifacts (Tier 3 — collapsed by default) */}
              {displayReport.suggested_monitors && displayReport.suggested_monitors.length > 0 ? (
                <CollapsibleSection
                  title="Suggested Always-On Monitors"
                  icon={<Radar className="h-4 w-4 text-zinc-700" />}
                  count={displayReport.suggested_monitors.length}
                  defaultOpen={false}
                  meta={
                    monitorFrequencySummary ? (
                      <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                        {monitorFrequencySummary}
                      </span>
                    ) : null
                  }
                  headerClassName="px-4 py-2.5 sm:px-4"
                  contentClassName="p-3.5 sm:p-4"
                >
                  <div className="space-y-2">
                    {displayReport.suggested_monitors.map((mon, idx) => (
                      <div
                        key={`${mon.name}-${idx}`}
                        className="rounded-md border border-border bg-muted/25 p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-medium text-foreground">{mon.name}</p>
                          <Badge variant="outline" className="font-mono text-[11px]">
                            {mon.frequency}
                          </Badge>
                        </div>
                        <p className="mt-1 font-mono text-xs text-muted-foreground">{mon.query}</p>
                      </div>
                    ))}
                  </div>
                </CollapsibleSection>
              ) : null}
            </div>
          ) : null}

          {/* Cited Public Evidence — open while streaming, collapsed by default once the report renders */}
          {displayCitations.length > 0 ? (
            <CollapsibleSection
              key={isStreaming || !displayReport ? "live" : "report"}
              title="Cited Public Evidence"
              icon={<Globe className="h-4 w-4 text-zinc-700" />}
              count={displayCitations.length}
              defaultOpen={isStreaming || !displayReport}
              meta={
                uniqueCitationHosts > 0 ? (
                  <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                    {uniqueCitationHosts} {uniqueCitationHosts === 1 ? "domain" : "domains"}
                  </span>
                ) : null
              }
              headerClassName="px-4 py-2.5 sm:px-4"
              contentClassName="p-3.5 sm:p-4"
            >
              <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                {displayCitations.map((citation) => {
                  const safeUrl = sanitizeExternalUrl(citation.url);
                  return (
                    <div
                      key={citation.url}
                      className="flex flex-col justify-between rounded-md border border-border bg-background p-3"
                    >
                      <div>
                        <p className="line-clamp-2 text-sm font-medium text-foreground">
                          {citation.title}
                        </p>
                        {citation.excerpt ? (
                          <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                            {citation.excerpt}
                          </p>
                        ) : null}
                      </div>
                      {safeUrl ? (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-2.5 inline-flex items-center gap-1 font-mono text-[11px] text-zinc-700 underline decoration-zinc-300 underline-offset-2 transition-colors hover:text-zinc-950"
                        >
                          {extractHostname(safeUrl)}
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </CollapsibleSection>
          ) : null}
        </div>
      </div>

      <PromoteTwinModal
        open={promoteOpen}
        onClose={() => setPromoteOpen(false)}
        initialValues={promoteInitialValues}
        onPromoted={(twin) => {
          setPromoteOpen(false);
          router.push(`/twins/${twin.slug}`);
        }}
      />
    </div>
  );
}
