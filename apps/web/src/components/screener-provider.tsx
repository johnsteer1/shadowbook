"use client";

import type { ApiSchemas } from "@/lib/api/client";
import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export type ScreenerReport = ApiSchemas["ScreenerReport"];
type PublicCitation = ApiSchemas["PublicCitation"];
export type RecentScreenItem = ApiSchemas["RecentScreenItem"];

export type StreamPhase =
  | "idle"
  | "initializing"
  | "searching"
  | "synthesizing"
  | "complete"
  | "error";

interface RunTelemetry {
  agentRunId: string;
  latencyMs: number;
  estimatedCostUsd: number;
  inputTokens?: number;
  outputTokens?: number;
}

export const PRESET_EXAMPLES = [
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

export function sanitizeExternalUrl(rawUrl: string | null | undefined): string | null {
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

export function formatScreenerTimestamp(iso: string): string {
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

interface ScreenerContextValue {
  dealPrompt: string;
  setDealPrompt: (value: string) => void;
  assetClass: string;
  setAssetClass: (value: string) => void;
  market: string;
  setMarket: (value: string) => void;
  thesisAngle: string;
  setThesisAngle: (value: string) => void;
  publicUrlsText: string;
  setPublicUrlsText: (value: string) => void;

  isStreaming: boolean;
  phase: StreamPhase;
  phaseMessage: string;
  authRequired: boolean;
  streamError: string | null;
  citations: PublicCitation[];
  report: ScreenerReport | null;
  telemetry: RunTelemetry | null;
  viewingRecentId: string | null;
  hasUnreadCompletion: boolean;
  recentRefreshVersion: number;

  applyPreset: (preset: (typeof PRESET_EXAMPLES)[number]) => void;
  inspectRecent: (item: RecentScreenItem) => void;
  cancelScreen: () => void;
  startScreen: () => Promise<void>;
}

interface ScreenerStatusValue {
  isStreaming: boolean;
  hasUnreadCompletion: boolean;
}

const ScreenerStatusContext = createContext<ScreenerStatusValue | null>(null);
const ScreenerContext = createContext<ScreenerContextValue | null>(null);

export function ScreenerProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  // Form inputs (100% public text & URLs only — zero file inputs)
  const [dealPrompt, setDealPrompt] = useState("");
  const [assetClass, setAssetClass] = useState<string>("Industrial");
  const [market, setMarket] = useState("");
  const [thesisAngle, setThesisAngle] = useState("");
  const [publicUrlsText, setPublicUrlsText] = useState("");

  // Live SSE streaming state (persists across route navigation)
  const [isStreaming, setIsStreaming] = useState(false);
  const [phase, setPhase] = useState<StreamPhase>("idle");
  const [phaseMessage, setPhaseMessage] = useState<string>("");
  const [authRequired, setAuthRequired] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [citations, setCitations] = useState<PublicCitation[]>([]);
  const [report, setReport] = useState<ScreenerReport | null>(null);
  const [telemetry, setTelemetry] = useState<RunTelemetry | null>(null);
  const [viewingRecentId, setViewingRecentId] = useState<string | null>(null);
  const [hasUnreadCompletion, setHasUnreadCompletion] = useState(false);
  const [recentRefreshVersion, setRecentRefreshVersion] = useState(0);

  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (pathname.startsWith("/screen")) {
      setHasUnreadCompletion(false);
    }
  }, [pathname]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const applyPreset = useCallback((preset: (typeof PRESET_EXAMPLES)[number]) => {
    setDealPrompt(preset.deal_prompt);
    setAssetClass(preset.asset_class);
    setMarket(preset.market);
    setThesisAngle(preset.thesis_angle);
    setStreamError(null);
    setAuthRequired(false);
  }, []);

  const inspectRecent = useCallback((item: RecentScreenItem) => {
    if (!item.report) return;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setAuthRequired(false);
    setStreamError(null);
    setHasUnreadCompletion(false);
    setViewingRecentId(item.id);
    setReport(item.report);
    setCitations(item.report.public_citations ?? []);
    setPhase("complete");
    setPhaseMessage(`Loaded saved public screen from ${formatScreenerTimestamp(item.started_at)}.`);
    setTelemetry({
      agentRunId: item.id,
      latencyMs: item.latency_ms,
      estimatedCostUsd: item.estimated_cost_usd,
      inputTokens: item.input_tokens,
      outputTokens: item.output_tokens,
    });
  }, []);

  const cancelScreen = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setPhase("idle");
    setPhaseMessage("Screening cancelled.");
  }, []);

  const handleSseEvent = useCallback((eventName: string, rawData: string) => {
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
      if (!pathnameRef.current.startsWith("/screen")) {
        setHasUnreadCompletion(true);
      }
      return;
    }

    if (eventName === "error") {
      setPhase("error");
      setStreamError(String(parsed.message || "Public screening failed."));
    }
  }, []);

  const startScreen = useCallback(async () => {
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
    setHasUnreadCompletion(false);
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
      setRecentRefreshVersion((v) => v + 1);
    }
  }, [assetClass, dealPrompt, handleSseEvent, market, publicUrlsText, thesisAngle]);

  const value = useMemo<ScreenerContextValue>(
    () => ({
      dealPrompt,
      setDealPrompt,
      assetClass,
      setAssetClass,
      market,
      setMarket,
      thesisAngle,
      setThesisAngle,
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
      hasUnreadCompletion,
      recentRefreshVersion,
      applyPreset,
      inspectRecent,
      cancelScreen,
      startScreen,
    }),
    [
      dealPrompt,
      assetClass,
      market,
      thesisAngle,
      publicUrlsText,
      isStreaming,
      phase,
      phaseMessage,
      authRequired,
      streamError,
      citations,
      report,
      telemetry,
      viewingRecentId,
      hasUnreadCompletion,
      recentRefreshVersion,
      applyPreset,
      inspectRecent,
      cancelScreen,
      startScreen,
    ],
  );

  const statusValue = useMemo<ScreenerStatusValue>(
    () => ({ isStreaming, hasUnreadCompletion }),
    [isStreaming, hasUnreadCompletion],
  );

  return (
    <ScreenerStatusContext.Provider value={statusValue}>
      <ScreenerContext.Provider value={value}>{children}</ScreenerContext.Provider>
    </ScreenerStatusContext.Provider>
  );
}

export function useScreenerStatus(): ScreenerStatusValue {
  const ctx = useContext(ScreenerStatusContext);
  if (!ctx) {
    throw new Error("useScreenerStatus must be used within ScreenerProvider");
  }
  return ctx;
}

export function useScreener(): ScreenerContextValue {
  const ctx = useContext(ScreenerContext);
  if (!ctx) {
    throw new Error("useScreener must be used within ScreenerProvider");
  }
  return ctx;
}
