"use client";

import { EventTimeline } from "@/components/twins/event-timeline";
import {
  formatTimestamp,
  safeExternalUrl,
  severityBadgeVariant,
} from "@/components/twins/formatters";
import { HypothesisGaugeList } from "@/components/twins/hypothesis-gauge-list";
import { MonitorsPanel } from "@/components/twins/monitors-panel";
import { ProbabilityHistoryChart } from "@/components/twins/probability-history-chart";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

interface TwinWorkspaceClientProps {
  initialTwin: ApiSchemas["TwinDetailResponse"];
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

function extractErrorMessage(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  if ("detail" in error && typeof (error as { detail?: unknown }).detail === "string") {
    return (error as { detail: string }).detail;
  }
  return null;
}

export function TwinWorkspaceClient({ initialTwin }: TwinWorkspaceClientProps) {
  const [twin, setTwin] = useState<ApiSchemas["TwinDetailResponse"]>(initialTwin);
  const [selectedHypothesisId, setSelectedHypothesisId] = useState<string | null>(() =>
    getDefaultHypothesisId(initialTwin),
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

  const hypotheses = twin.hypotheses ?? [];
  const monitors = twin.monitors ?? [];
  const events = twin.events ?? [];
  const breachedCount = hypotheses.filter((h) => h.status === "breached").length;
  const publicLinks = (twin.public_source_urls ?? [])
    .map((url) => safeExternalUrl(url))
    .filter((url): url is string => url !== null);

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

      const nextHypotheses = data.twin.hypotheses ?? [];
      if (
        !selectedHypothesisId ||
        !nextHypotheses.some((item) => item.id === selectedHypothesisId)
      ) {
        setSelectedHypothesisId(getDefaultHypothesisId(data.twin));
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return;
      }
      setResearchError("Network error while running deep research. Please retry.");
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      researchInFlightRef.current = false;
      if (!controller.signal.aborted) {
        setResearchBusy(false);
      }
    }
  }

  return (
    <div className="space-y-6">
      {/* Workspace Header */}
      <section className="space-y-4 border-b border-border pb-6">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/"
            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All Twins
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

        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{twin.name}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5" />
                {twin.market}
                {twin.submarket ? ` · ${twin.submarket}` : ""}
              </span>
              {twin.public_address ? <span>· {twin.public_address}</span> : null}
              <span className="font-mono text-xs">Updated {formatTimestamp(twin.updated_at)}</span>
            </div>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2">
            <Link
              href={`/briefs/${twin.slug}`}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-border bg-background px-3.5 text-sm font-medium transition-colors hover:bg-accent"
            >
              <FileText className="h-4 w-4" />
              Permalink Brief
            </Link>

            <Button type="button" onClick={() => handleRunDeepResearch()} disabled={researchBusy}>
              <Sparkles className="h-4 w-4" />
              {researchBusy ? "Running Deep Research..." : "Run Deep Research"}
            </Button>
          </div>
        </div>

        {/* Optional Focused Deep Research Bar */}
        <form
          onSubmit={handleRunDeepResearch}
          className="no-print flex flex-col gap-2 sm:flex-row sm:items-center"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              type="text"
              value={focusPrompt}
              onChange={(e) => setFocusPrompt(e.target.value)}
              placeholder="Optional research focus (e.g., municipal warehouse permits, SEC tenant filings, impact fees)..."
              className="pl-9"
              disabled={researchBusy}
            />
          </div>
          <Button type="submit" variant="outline" size="sm" disabled={researchBusy}>
            {researchBusy ? "Searching..." : "Focused Refresh"}
          </Button>
        </form>

        {/* Deep Research Feedback Banners */}
        {researchError ? (
          <div
            className={cn(
              "flex items-start gap-2.5 rounded-md border p-3.5 text-xs",
              researchAuthLocked
                ? "border-amber-200 bg-amber-50 text-amber-900"
                : "border-red-200 bg-red-50 text-red-900",
            )}
          >
            {researchAuthLocked ? (
              <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <span>{researchError}</span>
          </div>
        ) : null}

        {researchBanner ? (
          <div className="space-y-1.5 rounded-md border border-emerald-200 bg-emerald-50/60 p-3.5 text-xs text-emerald-950">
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
            <p className="text-emerald-900">{researchBanner.summary}</p>
            <p className="font-medium text-emerald-950">
              Recommended action: {researchBanner.recommendedAction}
            </p>
          </div>
        ) : null}
      </section>

      {/* Public Thesis & Source Verification Card */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Public Underwriting Thesis</CardTitle>
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground tabular-nums">
              <span>{hypotheses.length} Hypotheses</span>
              <span>·</span>
              <span>{monitors.length} Monitors</span>
              <span>·</span>
              <span>{events.length} Signals</span>
            </div>
          </div>
          <CardDescription className="text-sm leading-relaxed text-foreground/90">
            {twin.thesis_summary}
          </CardDescription>
        </CardHeader>
        {publicLinks.length > 0 ? (
          <CardContent className="flex flex-wrap gap-2 border-t border-border pt-3">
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
          </CardContent>
        ) : null}
      </Card>

      {/* Institutional 2-Column Workspace Grid */}
      <div className="grid gap-6 xl:grid-cols-12">
        <div className="min-w-0 space-y-6 xl:col-span-7">
          <HypothesisGaugeList
            hypotheses={hypotheses}
            selectedHypothesisId={selectedHypothesisId}
            onSelectHypothesis={setSelectedHypothesisId}
          />
          <ProbabilityHistoryChart
            hypotheses={hypotheses}
            selectedHypothesisId={selectedHypothesisId}
            onSelectHypothesis={setSelectedHypothesisId}
          />
        </div>

        <div className="min-w-0 space-y-6 xl:col-span-5">
          <EventTimeline events={events} />
          <MonitorsPanel monitors={monitors} />
        </div>
      </div>
    </div>
  );
}
