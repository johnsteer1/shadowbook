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
type ScreenerRequestPayload = ApiSchemas["ScreenerRequest"];

/** Deal ontology unions, derived from the generated OpenAPI contract (single source of truth). */
export type DealType = ScreenerRequestPayload["deal_type"];
export type DealStrategy = ScreenerRequestPayload["strategy"];
export type DealRole = ScreenerRequestPayload["role"];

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

/** Human-readable labels for the structured deal ontology (used by selects and badges). */
export const DEAL_TYPE_LABELS: Record<DealType, string> = {
  single_asset_acquisition: "Single-Asset Acquisition",
  development_land: "Development / Land",
  adaptive_reuse_conversion: "Adaptive Reuse / Conversion",
  public_reit_ma: "Public REIT M&A / Take-Private",
  distressed_debt_cmbs: "Distressed Debt / CMBS",
};

export const STRATEGY_LABELS: Record<DealStrategy, string> = {
  core: "Core",
  core_plus: "Core-Plus",
  value_add: "Value-Add",
  opportunistic: "Opportunistic",
  credit_debt: "Credit / Debt",
};

export const ROLE_LABELS: Record<DealRole, string> = {
  equity_buyer: "Equity Buyer",
  lender_note_buyer: "Lender / Note Buyer",
  jv_partner: "JV Partner",
  skeptic_short: "Skeptic / Short",
};

export const DEAL_TYPE_OPTIONS: ReadonlyArray<{ value: DealType; label: string }> = (
  Object.keys(DEAL_TYPE_LABELS) as DealType[]
).map((value) => ({ value, label: DEAL_TYPE_LABELS[value] }));

export const STRATEGY_OPTIONS: ReadonlyArray<{ value: DealStrategy; label: string }> = (
  Object.keys(STRATEGY_LABELS) as DealStrategy[]
).map((value) => ({ value, label: STRATEGY_LABELS[value] }));

export const ROLE_OPTIONS: ReadonlyArray<{ value: DealRole; label: string }> = (
  Object.keys(ROLE_LABELS) as DealRole[]
).map((value) => ({ value, label: ROLE_LABELS[value] }));

const DEFAULT_DEAL_TYPE: DealType = "single_asset_acquisition";
const DEFAULT_STRATEGY: DealStrategy = "value_add";
export const DEFAULT_ROLE: DealRole = "equity_buyer";

/** Minimum client-side validation thresholds for a specific, screenable deal. */
export const MIN_DEAL_PROMPT_WORDS = 4;
const MIN_DEAL_PROMPT_CHARS = 15;
const MIN_MARKET_CHARS = 2;
export const MIN_THESIS_ANGLE_CHARS = 20;

export interface PresetExample {
  label: string;
  dealType: DealType;
  strategy: DealStrategy;
  role: DealRole;
  assetClass: string;
  market: string;
  dealPrompt: string;
  scaleAndBasis: string;
  counterparty: string;
  thesisAngle: string;
  publicUrls: string[];
}

/**
 * Five real, publicly documented US CRE deals. Every field is sourced from public disclosures
 * (press releases, SEC filings, municipal releases, CMBS filings) so the workspace stays 100%
 * public-data only.
 */
export const PRESET_EXAMPLES: readonly PresetExample[] = [
  {
    label: "REIT Take-Private · ROIC",
    dealType: "public_reit_ma",
    strategy: "core_plus",
    role: "equity_buyer",
    assetClass: "Retail",
    market: "West Coast (LA, Seattle, SF, Portland)",
    dealPrompt:
      "Blackstone BREP X $4.0B EV ($17.50/sh) take-private of Retail Opportunity Investments Corp. (93 grocery-anchored centers, 10.5M SF, closed Feb 2025)",
    scaleAndBasis: "$4.0B EV ($17.50/sh) · 93 centers · 10.5M SF",
    counterparty: "Blackstone Real Estate Partners X / ROIC",
    thesisAngle:
      "Red-team whether West Coast grocery-anchored retail rent growth, tenant rollover costs, and refinancing spreads justify the $4.0B take-private basis under higher-for-longer rates.",
    publicUrls: [
      "https://www.blackstone.com/news/press/blackstone-real-estate-to-take-retail-opportunity-investments-private-for-4-billion",
      "https://www.sec.gov/Archives/edgar/data/1407623/000119312525025059/d915895d8k.htm",
    ],
  },
  {
    label: "NYC Conversion · 5 Times Sq",
    dealType: "adaptive_reuse_conversion",
    strategy: "opportunistic",
    role: "equity_buyer",
    assetClass: "Office",
    market: "New York, NY (Midtown / Times Square)",
    dealPrompt:
      "RXR/Apollo/SL Green 917,745 SF to 1,250-unit (1,050 studios, 25% affordable <=80% AMI) 467-m office-to-residential conversion at 5 Times Square (592 Seventh Ave), ~$575M Corebridge financing, started Jan 2026",
    scaleAndBasis:
      "917,745 SF -> 1,250 units (1,050 studios, 25% <=80% AMI) · ~$575M Corebridge loan",
    counterparty: "RXR / Apollo / SL Green · Corebridge Financial",
    thesisAngle:
      "Red-team 467-m tax abatement compliance, studio-heavy lease-up velocity in Times Square, hard-cost escalation, and construction schedule risk on a ~$575M conversion.",
    publicUrls: [
      "https://esd.ny.gov/5-times-square",
      "https://www.nyc.gov/en/mayors-office/news/2025/05/mayor-adams-governor-hochul-office-to-housing-transformation-5-times-square-create",
    ],
  },
  {
    label: "NoVA Data Center · DLR / BX",
    dealType: "development_land",
    strategy: "core_plus",
    role: "equity_buyer",
    assetClass: "Data Center",
    market: "Northern Virginia (Loudoun & Prince William Counties)",
    dealPrompt:
      "Digital Realty $3.5B buyout of Blackstone's blended 64% JV stake in three 100%-leased hyperscale data centers (288 MW IT load in Manassas & Sterling/Digital Dulles; $7.8B GAV; >6.5% est. stabilized cap rate; stabilizing 1H 2027-1H 2028; announced June 2026)",
    scaleAndBasis:
      "$3.5B buyout (64% JV stake) · $7.8B GAV · 288 MW IT load · >6.5% est. stab. cap",
    counterparty: "Digital Realty / Blackstone",
    thesisAngle:
      "Red-team Dominion Energy transmission/substation delivery timing, Loudoun/Prince William permitting or zoning friction, and hyperscaler capex concentration across the 1H 2027-1H 2028 stabilization window.",
    publicUrls: [
      "https://investor.digitalrealty.com/news-releases/news-release-details/digital-realty-announces-purchase-blackstone-interest-three",
    ],
  },
  {
    label: "Distressed CMBS · Denver Office",
    dealType: "distressed_debt_cmbs",
    strategy: "opportunistic",
    role: "lender_note_buyer",
    assetClass: "Office",
    market: "Denver, CO (Denver Tech Center)",
    dealPrompt:
      "Landmark Corporate Center, 5500 S Quebec St, Greenwood Village, CO (211,106 SF, 1982 vintage; $25.38M loan in WFCM 2020-C57 transferred to K-Star special servicing Dec 2025; receiver appointed; Feb 2026 MAI appraisal $13.1M vs. $39.2M at issuance; 51% occupied)",
    scaleAndBasis:
      "211,106 SF · $25.38M WFCM 2020-C57 loan · $13.1M Feb 2026 appraisal (vs. $39.2M issuance)",
    counterparty: "K-Star Asset Management (Special Servicer) · WFCM 2020-C57",
    thesisAngle:
      "Red-team note-buyer recovery below the $13.1M appraisal: further Denver Tech Center submarket vacancy, 1982 vintage capex/TI drag, receiver holding costs, and foreclosure timeline.",
    publicUrls: [
      "https://sec.gov/Archives/edgar/data/1818654/000188852426021895/wcm20c57_ex991-202611.htm",
      "https://cmbs.news/property/landmark-corporate-center-greenwood-village-co",
    ],
  },
  {
    label: "Industrial Lease-Up · Terreno",
    dealType: "single_asset_acquisition",
    strategy: "value_add",
    role: "equity_buyer",
    assetClass: "Industrial",
    market: "Miami, FL (Doral) & Northern NJ (Kearny)",
    dealPrompt:
      "Terreno Realty $194.3M acquisition from Link Logistics (Blackstone) of three distribution buildings (~509K SF across Royal Palm Doral at $130.7M / ~$378/SF and Kearny, NJ at $63.6M), 36% leased at closing (Sept 2025), 5.0% est. stabilized cap rate",
    scaleAndBasis:
      "$194.3M (~509K SF; Doral $130.7M / ~$378/SF, Kearny $63.6M) · 36% leased · 5.0% stab. cap",
    counterparty: "Terreno Realty Corp. / Link Logistics (Blackstone)",
    thesisAngle:
      "Red-team whether 64% vacant infill lease-up in Doral and Kearny can hit a 5.0% stabilized cap rate on a ~$378/SF basis amid tariff/port volume headwinds and rising concessions.",
    publicUrls: [
      "http://investors.terreno.com/news-presentations/press-releases/press-release/2025/Terreno-Realty-Corporation-Acquires-Portfolio-in-Doral-FL-and-Kearny-NJ-for-194-3-Million/default.aspx",
      "https://therealdeal.com/miami/2025/09/18/terreno-pays-131m-for-doral-industrial-complex",
    ],
  },
];

interface ScreenerFieldInput {
  dealPrompt: string;
  market: string;
  thesisAngle: string;
  publicUrlsText: string;
}

export interface ScreenerFieldErrors {
  dealPrompt?: string;
  market?: string;
  thesisAngle?: string;
  publicUrls?: string;
}

function parsePublicUrlLines(publicUrlsText: string): {
  urls: string[];
  invalid: string[];
} {
  const lines = publicUrlsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const urls: string[] = [];
  const invalid: string[] = [];
  for (const line of lines) {
    if (sanitizeExternalUrl(line)) {
      urls.push(line);
    } else {
      invalid.push(line);
    }
  }
  return { urls, invalid };
}

/**
 * Client-side validation shared by the composer hints and `startScreen`. Shadowbook screens a
 * specific deal — never a bare market, sector, or ticker.
 */
export function getScreenerFieldErrors(input: ScreenerFieldInput): ScreenerFieldErrors {
  const errors: ScreenerFieldErrors = {};
  const prompt = input.dealPrompt.trim();
  const words = prompt.split(/\s+/).filter(Boolean).length;
  if (prompt.length === 0) {
    errors.dealPrompt =
      "Describe the specific deal: asset, location, transaction structure, and counterparty.";
  } else if (words < MIN_DEAL_PROMPT_WORDS || prompt.length < MIN_DEAL_PROMPT_CHARS) {
    errors.dealPrompt =
      "Shadowbook screens specific deals, not bare markets or tickers — add the asset, location, and structure (at least 4 words).";
  }

  if (input.market.trim().length < MIN_MARKET_CHARS) {
    errors.market = "Enter the metro or submarket (e.g., Austin, TX).";
  }

  const thesis = input.thesisAngle.trim();
  if (thesis.length === 0) {
    errors.thesisAngle = `Describe the investment thesis or risk to red-team (at least ${MIN_THESIS_ANGLE_CHARS} characters).`;
  } else if (thesis.length < MIN_THESIS_ANGLE_CHARS) {
    errors.thesisAngle = `Add more thesis detail to red-team (${thesis.length}/${MIN_THESIS_ANGLE_CHARS} characters).`;
  }

  const { invalid } = parsePublicUrlLines(input.publicUrlsText);
  if (invalid.length > 0) {
    errors.publicUrls = `Invalid public URL: ${invalid[0]}. URLs must start with http:// or https://.`;
  }

  return errors;
}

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
  dealType: DealType;
  setDealType: (value: DealType) => void;
  strategy: DealStrategy;
  setStrategy: (value: DealStrategy) => void;
  assetClass: string;
  setAssetClass: (value: string) => void;
  market: string;
  setMarket: (value: string) => void;
  thesisAngle: string;
  setThesisAngle: (value: string) => void;
  role: DealRole;
  setRole: (value: DealRole) => void;
  scaleAndBasis: string;
  setScaleAndBasis: (value: string) => void;
  counterparty: string;
  setCounterparty: (value: string) => void;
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

  applyPreset: (preset: PresetExample) => void;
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
  const [dealType, setDealType] = useState<DealType>(DEFAULT_DEAL_TYPE);
  const [strategy, setStrategy] = useState<DealStrategy>(DEFAULT_STRATEGY);
  const [assetClass, setAssetClass] = useState<string>("Industrial");
  const [market, setMarket] = useState("");
  const [thesisAngle, setThesisAngle] = useState("");
  const [role, setRole] = useState<DealRole>(DEFAULT_ROLE);
  const [scaleAndBasis, setScaleAndBasis] = useState("");
  const [counterparty, setCounterparty] = useState("");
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

  const applyPreset = useCallback((preset: PresetExample) => {
    setDealPrompt(preset.dealPrompt);
    setDealType(preset.dealType);
    setStrategy(preset.strategy);
    setAssetClass(preset.assetClass);
    setMarket(preset.market);
    setThesisAngle(preset.thesisAngle);
    setRole(preset.role);
    setScaleAndBasis(preset.scaleAndBasis);
    setCounterparty(preset.counterparty);
    setPublicUrlsText(preset.publicUrls.join("\n"));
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
    const fieldErrors = getScreenerFieldErrors({
      dealPrompt,
      market,
      thesisAngle,
      publicUrlsText,
    });
    const firstFieldError =
      fieldErrors.dealPrompt ??
      fieldErrors.market ??
      fieldErrors.thesisAngle ??
      fieldErrors.publicUrls ??
      null;
    if (firstFieldError) {
      setStreamError(firstFieldError);
      return;
    }

    const { urls: parsedUrls } = parsePublicUrlLines(publicUrlsText);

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
      deal_prompt: dealPrompt.trim(),
      deal_type: dealType,
      strategy,
      asset_class: assetClass,
      market: market.trim(),
      thesis_angle: thesisAngle.trim(),
      role,
      scale_and_basis: scaleAndBasis.trim() || null,
      counterparty: counterparty.trim() || null,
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
  }, [
    assetClass,
    counterparty,
    dealPrompt,
    dealType,
    handleSseEvent,
    market,
    publicUrlsText,
    role,
    scaleAndBasis,
    strategy,
    thesisAngle,
  ]);

  const value = useMemo<ScreenerContextValue>(
    () => ({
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
      hasUnreadCompletion,
      recentRefreshVersion,
      applyPreset,
      inspectRecent,
      cancelScreen,
      startScreen,
    }),
    [
      dealPrompt,
      dealType,
      strategy,
      assetClass,
      market,
      thesisAngle,
      role,
      scaleAndBasis,
      counterparty,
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
