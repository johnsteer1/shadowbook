"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { type ApiSchemas, apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  History,
  Loader2,
  Lock,
  Radar,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  Target,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

type ScreenerReport = ApiSchemas["ScreenerReport"];
type PublicCitation = ApiSchemas["PublicCitation"];
type RecentScreenItem = ApiSchemas["RecentScreenItem"];

export type InitialRecentScreensResult =
  | { ok: true; items: RecentScreenItem[] }
  | { ok: false; errorMessage: string };

type StreamPhase = "idle" | "initializing" | "searching" | "synthesizing" | "complete" | "error";

interface RunTelemetry {
  agentRunId: string;
  latencyMs: number;
  estimatedCostUsd: number;
  inputTokens?: number;
  outputTokens?: number;
}

const ASSET_CLASSES = [
  "Multifamily",
  "Industrial",
  "Data Center",
  "Office",
  "Retail",
  "Mixed-Use",
  "Hospitality",
] as const;

const PRESET_EXAMPLES = [
  {
    label: "Austin Industrial",
    deal_prompt:
      "North Tech Corridor 420,000 SF Class-A speculative industrial logistics facility near Round Rock, TX",
    asset_class: "Industrial",
    market: "Austin, TX",
    thesis_angle:
      "Test whether new municipal warehouse permits and regional bulk-industrial completions threaten submarket absorption and asking rents.",
  },
  {
    label: "NoVA Data Center",
    deal_prompt: "Loudoun County 48 MW hyperscale data center development campus in Ashburn, VA",
    asset_class: "Data Center",
    market: "Northern Virginia",
    thesis_angle:
      "Red-team utility substation interconnection queues, Dominion Energy transmission delays, and county zoning restrictions.",
  },
  {
    label: "Sunbelt Multifamily",
    deal_prompt: "South End Charlotte 310-unit Class-A transit-oriented multifamily acquisition",
    asset_class: "Multifamily",
    market: "Charlotte, NC",
    thesis_angle:
      "Evaluate 2025-2026 Class-A apartment delivery wave, concession trends reported by public REITs (AVB/MAA), and property tax reassessment risk.",
  },
] as const;

const PHASE_STEPS: { key: StreamPhase; label: string }[] = [
  { key: "initializing", label: "Initialize" },
  { key: "searching", label: "Public Search" },
  { key: "synthesizing", label: "Synthesize" },
  { key: "complete", label: "Complete" },
];

function sanitizeExternalUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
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

function severityBadgeVariant(severity: "high" | "medium" | "low") {
  if (severity === "high") return "destructive" as const;
  if (severity === "medium") return "warning" as const;
  return "secondary" as const;
}

function phaseIndex(phase: StreamPhase): number {
  if (phase === "initializing") return 0;
  if (phase === "searching") return 1;
  if (phase === "synthesizing") return 2;
  if (phase === "complete") return 3;
  return -1;
}

function parseSseBlock(block: string): { event: string; data: string } | null {
  let eventName = "message";
  const dataLines: string[] = [];

  for (const rawLine of block.split("\n")) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    if (rawLine.startsWith("event:")) {
      eventName = rawLine.slice(6).trim();
    } else if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  return { event: eventName, data: dataLines.join("\n") };
}

function formatTimestamp(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function ScreenerWorkspace({
  initialRecent,
}: {
  initialRecent: InitialRecentScreensResult;
}) {
  // Form inputs (100% public text & URLs only — zero file inputs)
  const [dealPrompt, setDealPrompt] = useState("");
  const [assetClass, setAssetClass] = useState<string>("Industrial");
  const [market, setMarket] = useState("");
  const [thesisAngle, setThesisAngle] = useState("");
  const [publicUrlsText, setPublicUrlsText] = useState("");

  // Live SSE streaming state
  const [isStreaming, setIsStreaming] = useState(false);
  const [phase, setPhase] = useState<StreamPhase>("idle");
  const [phaseMessage, setPhaseMessage] = useState<string>("");
  const [authRequired, setAuthRequired] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [citations, setCitations] = useState<PublicCitation[]>([]);
  const [report, setReport] = useState<ScreenerReport | null>(null);
  const [telemetry, setTelemetry] = useState<RunTelemetry | null>(null);
  const [viewingRecentId, setViewingRecentId] = useState<string | null>(null);

  // Recent public screens state (distinguishing API error from empty data)
  const [recentItems, setRecentItems] = useState<RecentScreenItem[]>(
    initialRecent.ok ? initialRecent.items : [],
  );
  const [recentError, setRecentError] = useState<string | null>(
    initialRecent.ok ? null : initialRecent.errorMessage,
  );
  const [loadingRecent, setLoadingRecent] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const refreshRecentScreens = useCallback(async () => {
    setLoadingRecent(true);
    setRecentError(null);
    try {
      const { data, error } = await apiClient.GET("/api/screen/recent", {
        params: { query: { limit: 8 } },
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

  function applyPreset(preset: (typeof PRESET_EXAMPLES)[number]) {
    setDealPrompt(preset.deal_prompt);
    setAssetClass(preset.asset_class);
    setMarket(preset.market);
    setThesisAngle(preset.thesis_angle);
    setStreamError(null);
    setAuthRequired(false);
  }

  function handleInspectRecent(item: RecentScreenItem) {
    if (!item.report) return;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setAuthRequired(false);
    setStreamError(null);
    setViewingRecentId(item.id);
    setReport(item.report);
    setCitations(item.report.public_citations ?? []);
    setPhase("complete");
    setPhaseMessage(`Loaded saved public screen from ${formatTimestamp(item.started_at)}.`);
    setTelemetry({
      agentRunId: item.id,
      latencyMs: item.latency_ms,
      estimatedCostUsd: item.estimated_cost_usd,
      inputTokens: item.input_tokens,
      outputTokens: item.output_tokens,
    });
  }

  function handleCancelStream() {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setPhase("idle");
    setPhaseMessage("Screening cancelled.");
  }

  function handleSseEvent(eventName: string, rawData: string) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === "phase") {
      const nextPhase = String(parsed.phase || "searching");
      if (
        nextPhase === "initializing" ||
        nextPhase === "searching" ||
        nextPhase === "synthesizing"
      ) {
        setPhase(nextPhase);
      }
      setPhaseMessage(String(parsed.message || ""));
      return;
    }

    if (eventName === "citation") {
      const url = String(parsed.url || "").trim();
      if (!url) return;
      const item: PublicCitation = {
        title: String(parsed.title || url),
        url,
        excerpt: String(parsed.excerpt || ""),
      };
      setCitations((prev) => (prev.some((c) => c.url === url) ? prev : [...prev, item]));
      return;
    }

    if (eventName === "report") {
      const reportPayload = parsed.report as ScreenerReport | undefined;
      if (reportPayload) {
        setReport(reportPayload);
      }
      return;
    }

    if (eventName === "done") {
      setPhase("complete");
      setPhaseMessage("Public red-team screen completed and archived.");
      setTelemetry({
        agentRunId: String(parsed.agent_run_id || ""),
        latencyMs: Number(parsed.latency_ms || 0),
        estimatedCostUsd: Number(parsed.estimated_cost_usd || 0),
        inputTokens: typeof parsed.input_tokens === "number" ? parsed.input_tokens : undefined,
        outputTokens: typeof parsed.output_tokens === "number" ? parsed.output_tokens : undefined,
      });
      return;
    }

    if (eventName === "error") {
      setPhase("error");
      setStreamError(String(parsed.message || "Public screening failed."));
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const cleanedPrompt = dealPrompt.trim();
    if (cleanedPrompt.length < 3) {
      setStreamError("Enter a property, company, or market description (at least 3 characters).");
      return;
    }

    const parsedUrls = publicUrlsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    for (const url of parsedUrls) {
      if (!sanitizeExternalUrl(url)) {
        setStreamError(`Invalid public URL: ${url}. URLs must start with http:// or https://.`);
        return;
      }
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsStreaming(true);
    setAuthRequired(false);
    setStreamError(null);
    setViewingRecentId(null);
    setReport(null);
    setCitations([]);
    setTelemetry(null);
    setPhase("initializing");
    setPhaseMessage("Connecting to Shadowbook public screener...");

    const payload: ApiSchemas["ScreenerRequest"] = {
      deal_prompt: cleanedPrompt,
      asset_class: assetClass,
      market: market.trim() || null,
      thesis_angle: thesisAngle.trim() || null,
      public_urls: parsedUrls.slice(0, 10),
    };

    let completedSuccessfully = false;
    let receivedErrorEvent = false;
    try {
      const response = await fetch("/api/screen", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        credentials: "include",
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (controller.signal.aborted) {
        return;
      }

      if (response.status === 401) {
        setAuthRequired(true);
        setPhase("idle");
        setPhaseMessage("");
        return;
      }

      if (!response.ok) {
        let detail = `Screening request failed (HTTP ${response.status}).`;
        try {
          const errBody = (await response.json()) as { detail?: unknown };
          if (typeof errBody.detail === "string") {
            detail = errBody.detail;
          }
        } catch {
          // Use default status error message
        }
        setPhase("error");
        setStreamError(detail);
        return;
      }

      if (!response.body) {
        setPhase("error");
        setStreamError("Streaming response body was empty.");
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) {
          return;
        }
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, "\n");
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const parsed = parseSseBlock(block);
          if (parsed) {
            if (parsed.event === "done") completedSuccessfully = true;
            if (parsed.event === "error") receivedErrorEvent = true;
            handleSseEvent(parsed.event, parsed.data);
          }
        }
      }

      buffer += decoder.decode();
      buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      for (const block of buffer.split("\n\n")) {
        const trailing = block.trim();
        if (!trailing) continue;
        const parsed = parseSseBlock(trailing);
        if (parsed) {
          if (parsed.event === "done") completedSuccessfully = true;
          if (parsed.event === "error") receivedErrorEvent = true;
          handleSseEvent(parsed.event, parsed.data);
        }
      }

      if (controller.signal.aborted) {
        return;
      }

      if (!completedSuccessfully && !receivedErrorEvent) {
        setPhase("error");
        setStreamError("Screening stream ended unexpectedly before completing. Please retry.");
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return;
      }
      setPhase("error");
      setStreamError("Network error while streaming public screen. Please retry.");
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsStreaming(false);
      }
    }

    if (completedSuccessfully && !controller.signal.aborted) {
      await refreshRecentScreens();
    }
  }

  const activeStepIdx = phaseIndex(phase);

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left Column: Deal Input Form + Recent Public Screens */}
      <div className="space-y-6 lg:col-span-5">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldAlert className="h-4 w-4 text-zinc-700" />
                Public Deal Parameters
              </CardTitle>
              <Badge variant="outline" className="font-mono text-[10px] uppercase">
                Public Inputs Only
              </Badge>
            </div>
            <CardDescription>
              Describe any public property, REIT/operator, or submarket thesis. Zero private files
              or offering memorandums are accepted.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="mb-4 flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">Examples:</span>
              {PRESET_EXAMPLES.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  disabled={isStreaming}
                  className="rounded-md border border-border bg-muted/60 px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="deal-prompt" className="text-xs font-medium text-foreground">
                  Property, Company, or Market Opportunity
                </label>
                <textarea
                  id="deal-prompt"
                  rows={3}
                  required
                  value={dealPrompt}
                  onChange={(e) => setDealPrompt(e.target.value)}
                  disabled={isStreaming}
                  placeholder="e.g., 420k SF Class-A industrial logistics park in North Austin, TX..."
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="asset-class" className="text-xs font-medium text-foreground">
                    Asset Class
                  </label>
                  <select
                    id="asset-class"
                    value={assetClass}
                    onChange={(e) => setAssetClass(e.target.value)}
                    disabled={isStreaming}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    {ASSET_CLASSES.map((sector) => (
                      <option key={sector} value={sector}>
                        {sector}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="market-input" className="text-xs font-medium text-foreground">
                    Target Market <span className="text-muted-foreground">(optional)</span>
                  </label>
                  <Input
                    id="market-input"
                    type="text"
                    value={market}
                    onChange={(e) => setMarket(e.target.value)}
                    disabled={isStreaming}
                    placeholder="e.g., Austin, TX"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="thesis-angle" className="text-xs font-medium text-foreground">
                  Public Thesis / Risk Angle{" "}
                  <span className="text-muted-foreground">(optional)</span>
                </label>
                <textarea
                  id="thesis-angle"
                  rows={2}
                  value={thesisAngle}
                  onChange={(e) => setThesisAngle(e.target.value)}
                  disabled={isStreaming}
                  placeholder="Specific supply pipeline, zoning, utility, or REIT comp risk to red-team..."
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="public-urls" className="text-xs font-medium text-foreground">
                  Public Reference URLs <span className="text-muted-foreground">(optional)</span>
                </label>
                <textarea
                  id="public-urls"
                  rows={2}
                  value={publicUrlsText}
                  onChange={(e) => setPublicUrlsText(e.target.value)}
                  disabled={isStreaming}
                  placeholder="https://sec.gov/... (one public HTTP/HTTPS URL per line)"
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <Button type="submit" disabled={isStreaming} className="flex-1">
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
                {isStreaming ? (
                  <Button type="button" variant="outline" onClick={handleCancelStream}>
                    <Square className="h-3.5 w-3.5" />
                    Stop
                  </Button>
                ) : null}
              </div>
            </form>
          </CardContent>
        </Card>

        {/* Recent Public Screens (Read-Only, Open to All Visitors) */}
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <History className="h-4 w-4 text-zinc-700" />
                Recent Public Screens
              </CardTitle>
              <CardDescription className="mt-1">
                Inspect past completed screens without spending API credits.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={refreshRecentScreens}
              disabled={loadingRecent}
              aria-label="Refresh recent screens"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loadingRecent && "animate-spin")} />
            </Button>
          </CardHeader>
          <CardContent>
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
              <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                No completed public screens recorded yet. Run a live screen or seed the showcase
                dataset.
              </p>
            ) : (
              <div className="space-y-2">
                {recentItems.map((item) => {
                  const selected = viewingRecentId === item.id;
                  const itemVerdict = item.report?.verdict;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleInspectRecent(item)}
                      disabled={!item.report}
                      className={cn(
                        "w-full rounded-md border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                        selected
                          ? "border-zinc-900 bg-zinc-50"
                          : "border-border bg-background hover:border-zinc-400 hover:bg-muted/40",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="line-clamp-1 text-sm font-medium text-foreground">
                          {item.report?.deal_name || item.input_summary}
                        </p>
                        {itemVerdict ? (
                          <Badge
                            variant={verdictBadgeVariant(itemVerdict)}
                            className="shrink-0 uppercase"
                          >
                            {itemVerdict}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                        <span className="truncate">
                          {item.report
                            ? `${item.report.asset_class} · ${item.report.market}`
                            : item.input_summary}
                        </span>
                        <span className="shrink-0">{formatTimestamp(item.started_at)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Right Column: Live SSE Stream, Report, Red Flags, Hypotheses, Citations */}
      <div className="space-y-6 lg:col-span-7">
        {/* 401 Access Gate Banner */}
        {authRequired ? (
          <Card className="border-amber-300 bg-amber-50/70">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base text-amber-950">
                <Lock className="h-4 w-4" />
                Paid Trigger Locked — Operator Access Required
              </CardTitle>
              <CardDescription className="text-amber-900">
                Live Parallel web search and LLM screening are gated to protect daily spend caps.
                Click <strong>&ldquo;Unlock Paid Triggers&rdquo;</strong> in the top-right header,
                enter the operator access code, and re-run your screen. You can inspect any entry in{" "}
                <strong>Recent Public Screens</strong> without unlocking.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : null}

        {/* Error Banner */}
        {streamError ? (
          <Card className="border-red-200 bg-red-50/60">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base text-red-900">
                <AlertTriangle className="h-4 w-4" />
                Screening Error
              </CardTitle>
              <CardDescription className="text-red-800">{streamError}</CardDescription>
            </CardHeader>
          </Card>
        ) : null}

        {/* Live Phase Progress Stepper */}
        {phase !== "idle" ? (
          <Card>
            <CardContent className="pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  {isStreaming ? (
                    <Loader2 className="h-4 w-4 animate-spin text-zinc-700" />
                  ) : phase === "complete" ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-red-700" />
                  )}
                  <span>
                    {viewingRecentId ? "Saved Public Screen" : "Live Public Red-Team Stream"}
                  </span>
                </div>
                {telemetry ? (
                  <div className="flex items-center gap-3 font-mono text-xs text-muted-foreground tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {(telemetry.latencyMs / 1000).toFixed(1)}s
                    </span>
                    <span>${telemetry.estimatedCostUsd.toFixed(4)}</span>
                  </div>
                ) : null}
              </div>

              <div className="mt-4 grid grid-cols-4 gap-2">
                {PHASE_STEPS.map((step, idx) => {
                  const done = activeStepIdx > idx || phase === "complete";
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
                <p className="mt-3 text-xs text-muted-foreground">{phaseMessage}</p>
              ) : null}
            </CardContent>
          </Card>
        ) : null}

        {/* Empty Initial State */}
        {!report && citations.length === 0 && !isStreaming && !authRequired && !streamError ? (
          <Card className="border-dashed">
            <CardHeader>
              <CardTitle className="text-base">Ready for 60-Second Red-Team Screening</CardTitle>
              <CardDescription>
                Submit a public CRE target on the left to stream live Parallel web searches, cited
                evidence, red-flag analysis, and trackable underwriting hypotheses — or select any
                saved run from Recent Public Screens.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : null}

        {/* Final ScreenerReport Display */}
        {report ? (
          <div className="space-y-6">
            {/* Verdict & Conviction Card */}
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">{report.asset_class}</Badge>
                      <span className="text-xs text-muted-foreground">
                        {report.market}
                        {report.submarket ? ` · ${report.submarket}` : ""}
                      </span>
                    </div>
                    <CardTitle className="text-xl">{report.deal_name}</CardTitle>
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        Conviction
                      </p>
                      <p className="font-mono text-xl font-semibold tabular-nums">
                        {report.conviction_score}
                        <span className="text-xs font-normal text-muted-foreground">/100</span>
                      </p>
                    </div>
                    <Badge
                      variant={verdictBadgeVariant(report.verdict)}
                      className="px-3 py-1 text-xs uppercase tracking-wider"
                    >
                      {report.verdict}
                    </Badge>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      report.verdict === "proceed"
                        ? "bg-emerald-600"
                        : report.verdict === "caution"
                          ? "bg-amber-500"
                          : "bg-red-600",
                    )}
                    style={{ width: `${Math.min(100, Math.max(0, report.conviction_score))}%` }}
                  />
                </div>
                <p className="text-sm leading-relaxed text-foreground">{report.thesis_summary}</p>
              </CardContent>
            </Card>

            {/* Red-Flag Matrix */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <AlertTriangle className="h-4 w-4 text-zinc-700" />
                  Red-Flag Matrix ({report.red_flags?.length ?? 0})
                </CardTitle>
                <CardDescription>
                  Key supply, regulatory, capital-markets, and tenant risks identified from public
                  records.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {!report.red_flags || report.red_flags.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No material red flags were surfaced in this run.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {report.red_flags.map((flag, idx) => {
                      const safeUrl = sanitizeExternalUrl(flag.citation_url);
                      return (
                        <div
                          key={`${flag.title}-${idx}`}
                          className="rounded-md border border-border bg-background p-3.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-medium text-foreground">{flag.title}</p>
                            <Badge
                              variant={severityBadgeVariant(flag.severity)}
                              className="shrink-0 uppercase"
                            >
                              {flag.severity}
                            </Badge>
                          </div>
                          <p className="mt-1.5 text-sm text-muted-foreground">{flag.detail}</p>
                          {safeUrl ? (
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-2 inline-flex items-center gap-1 font-mono text-xs text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-950"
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
              </CardContent>
            </Card>

            {/* Proposed Underwriting Hypotheses */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Target className="h-4 w-4 text-zinc-700" />
                  Proposed Underwriting Hypotheses ({report.proposed_hypotheses?.length ?? 0})
                </CardTitle>
                <CardDescription>
                  Falsifiable thesis assumptions calibrated with initial probability and breach
                  thresholds.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {!report.proposed_hypotheses || report.proposed_hypotheses.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No hypotheses proposed.</p>
                ) : (
                  <div className="space-y-3">
                    {report.proposed_hypotheses.map((hyp, idx) => {
                      const probPct = Math.round(hyp.initial_prob * 100);
                      const thresholdPct = Math.round(hyp.breach_threshold * 100);
                      return (
                        <div
                          key={`${hyp.title}-${idx}`}
                          className="rounded-md border border-border bg-background p-3.5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <p className="text-sm font-medium text-foreground">{hyp.title}</p>
                            <Badge variant="outline" className="capitalize">
                              {hyp.category}
                            </Badge>
                          </div>
                          <div className="mt-2.5 flex items-center justify-between text-xs tabular-nums">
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
                          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                            {hyp.rationale}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Suggested Always-On Monitors */}
            {report.suggested_monitors && report.suggested_monitors.length > 0 ? (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Radar className="h-4 w-4 text-zinc-700" />
                    Suggested Always-On Monitors ({report.suggested_monitors.length})
                  </CardTitle>
                  <CardDescription>
                    Recommended Parallel web monitors to track thesis health continuously.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {report.suggested_monitors.map((mon, idx) => (
                    <div
                      key={`${mon.name}-${idx}`}
                      className="rounded-md border border-border bg-muted/30 p-3"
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
                </CardContent>
              </Card>
            ) : null}
          </div>
        ) : null}

        {/* Live Cited Public Evidence Cards */}
        {citations.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Globe className="h-4 w-4 text-zinc-700" />
                Cited Public Evidence ({citations.length})
              </CardTitle>
              <CardDescription>
                Primary public filings, municipal records, and market sources retrieved during
                screening.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              {citations.map((citation) => {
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
                        className="mt-3 inline-flex items-center gap-1 font-mono text-[11px] text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-950"
                      >
                        {extractHostname(safeUrl)}
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ) : null}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
