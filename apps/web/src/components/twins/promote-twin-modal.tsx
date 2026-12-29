"use client";

import {
  DEAL_TYPE_LABELS,
  type DealRole,
  type DealStrategy,
  type DealType,
  ROLE_LABELS,
  STRATEGY_LABELS,
} from "@/components/screener-provider";
import { safeExternalUrl } from "@/components/twins/formatters";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type ApiSchemas, apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { AlertTriangle, Lock, Plus, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

const ASSET_CLASS_OPTIONS = [
  "Industrial",
  "Multifamily",
  "Data Center",
  "Life Sciences",
  "Retail",
  "Office",
  "Hospitality",
  "Mixed-Use",
] as const;

const FREQUENCY_OPTIONS = [
  { value: "1h", label: "Hourly (1h)" },
  { value: "6h", label: "Every 6h" },
  { value: "1d", label: "Daily (1d)" },
  { value: "1w", label: "Weekly (1w)" },
] as const;

type MonitorFrequency = (typeof FREQUENCY_OPTIONS)[number]["value"];

const MAX_HYPOTHESES = 12;
const MAX_MONITORS = 5;

export interface PromoteHypothesisPrefill {
  title: string;
  category?: string;
  /** Probability in 0..1 (as returned by ScreenerReport.proposed_hypotheses). */
  initial_prob: number;
  /** Breach threshold in 0..1. */
  breach_threshold: number;
  direction: "below" | "above";
  rationale?: string;
}

export interface PromoteMonitorPrefill {
  name: string;
  query: string;
  frequency?: MonitorFrequency;
}

export interface PromoteTwinInitialValues {
  name?: string;
  assetClass?: string;
  market?: string;
  submarket?: string;
  thesisSummary?: string;
  sourceUrls?: string[];
  dealType?: DealType;
  strategy?: DealStrategy;
  role?: DealRole;
  scaleAndBasis?: string;
  counterparty?: string;
  hypotheses?: PromoteHypothesisPrefill[];
  monitors?: PromoteMonitorPrefill[];
}

interface PromoteTwinModalProps {
  open: boolean;
  onClose: () => void;
  onPromoted: (twin: ApiSchemas["TwinDetailResponse"]) => void;
  initialValues?: PromoteTwinInitialValues;
}

interface HypothesisDraft {
  id: string;
  selected: boolean;
  title: string;
  category: string;
  initialPct: string;
  thresholdPct: string;
  direction: "below" | "above";
  description: string;
}

interface MonitorDraft {
  id: string;
  selected: boolean;
  name: string;
  query: string;
  frequency: MonitorFrequency;
}

function extractApiErrorDetail(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  if ("detail" in error) {
    const detail = (error as { detail?: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail;
    }
    if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0];
      if (first && typeof first === "object" && "msg" in first) {
        return String((first as { msg: unknown }).msg);
      }
    }
  }
  return null;
}

function clampProbability(value: unknown, fallback: number): number {
  const num = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(1, Math.max(0, num));
}

function normalizeFrequency(value: unknown): MonitorFrequency {
  return value === "1h" || value === "6h" || value === "1d" || value === "1w" ? value : "1d";
}

/** Parse a 0-100 percentage text field into a 0..1 probability; null when invalid. */
function parsePercent(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed) / 100;
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return null;
  return parsed;
}

export function PromoteTwinModal({
  open,
  onClose,
  onPromoted,
  initialValues,
}: PromoteTwinModalProps) {
  const [name, setName] = useState("");
  const [assetClass, setAssetClass] = useState<string>("Industrial");
  const [market, setMarket] = useState("");
  const [submarket, setSubmarket] = useState("");
  const [publicAddress, setPublicAddress] = useState("");
  const [thesisSummary, setThesisSummary] = useState("");
  const [sourceUrlsText, setSourceUrlsText] = useState("");

  // Deal ontology carried from the screener (read-only context, submitted with the payload).
  const [dealType, setDealType] = useState<DealType | null>(null);
  const [strategy, setStrategy] = useState<DealStrategy | null>(null);
  const [role, setRole] = useState<DealRole | null>(null);
  const [scaleAndBasis, setScaleAndBasis] = useState("");
  const [counterparty, setCounterparty] = useState("");

  const [hypotheses, setHypotheses] = useState<HypothesisDraft[]>([]);
  const [monitors, setMonitors] = useState<MonitorDraft[]>([]);
  const [registerParallelMonitor, setRegisterParallelMonitor] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isAuthLocked, setIsAuthLocked] = useState(false);

  const hypFieldPrefix = useId();
  const monFieldPrefix = useId();
  const hypHeadingId = useId();
  const monHeadingId = useId();

  const draftIdRef = useRef(0);
  const nextDraftId = useCallback((prefix: string) => {
    draftIdRef.current += 1;
    return `${prefix}-${draftIdRef.current}`;
  }, []);

  const lastPrefillKeyRef = useRef<string | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  // Apply prefilled deal values only when a different deal is passed in. Form state is never
  // reset on reopen, so user edits survive closing the modal (e.g., to unlock paid access).
  useEffect(() => {
    if (!open) return;
    const iv = initialValues;
    const prefillKey = iv?.name ?? "";
    if (prefillKey === lastPrefillKeyRef.current) return;
    lastPrefillKeyRef.current = prefillKey;

    setName(iv?.name ?? "");
    setAssetClass(iv?.assetClass ?? "Industrial");
    setMarket(iv?.market ?? "");
    setSubmarket(iv?.submarket ?? "");
    setPublicAddress("");
    setThesisSummary(iv?.thesisSummary ?? "");
    setSourceUrlsText(
      iv?.sourceUrls && iv.sourceUrls.length > 0 ? iv.sourceUrls.slice(0, 10).join("\n") : "",
    );
    setDealType(iv?.dealType ?? null);
    setStrategy(iv?.strategy ?? null);
    setRole(iv?.role ?? null);
    setScaleAndBasis(iv?.scaleAndBasis ?? "");
    setCounterparty(iv?.counterparty ?? "");

    setHypotheses(
      (iv?.hypotheses ?? []).slice(0, MAX_HYPOTHESES).map((hyp) => ({
        id: nextDraftId("hyp"),
        selected: true,
        title: hyp.title ?? "",
        category: hyp.category?.trim() || "market",
        initialPct: String(Math.round(clampProbability(hyp.initial_prob, 0.65) * 100)),
        thresholdPct: String(Math.round(clampProbability(hyp.breach_threshold, 0.35) * 100)),
        direction: hyp.direction === "above" ? "above" : "below",
        description: hyp.rationale?.trim() || "",
      })),
    );
    setMonitors(
      (iv?.monitors ?? []).slice(0, MAX_MONITORS).map((mon) => ({
        id: nextDraftId("mon"),
        selected: true,
        name: mon.name ?? "",
        query: mon.query ?? "",
        frequency: normalizeFrequency(mon.frequency),
      })),
    );
    setRegisterParallelMonitor(false);
  }, [open, initialValues, nextDraftId]);

  // Move focus to the deal name field on open and restore it to the trigger on close.
  useEffect(() => {
    if (!open) return;
    const activeElement = document.activeElement;
    previouslyFocusedRef.current = activeElement instanceof HTMLElement ? activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      const dealNameInput = document.getElementById("promote-deal-name");
      if (dealNameInput instanceof HTMLInputElement) {
        dealNameInput.focus();
      }
    });
    return () => {
      window.cancelAnimationFrame(frame);
      const target = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (target && document.contains(target)) {
        target.focus();
      }
    };
  }, [open]);

  // Escape key close.
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !submitting) {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, submitting, onClose]);

  // Lock background scroll while the modal is open.
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const selectedHypCount = hypotheses.filter((hyp) => hyp.selected).length;
  const selectedMonCount = monitors.filter((mon) => mon.selected).length;
  const hasOntologyContext = Boolean(
    dealType || strategy || role || scaleAndBasis.trim() || counterparty.trim(),
  );

  function updateHypothesis(id: string, patch: Partial<HypothesisDraft>) {
    setHypotheses((prev) => prev.map((hyp) => (hyp.id === id ? { ...hyp, ...patch } : hyp)));
  }

  function removeHypothesis(id: string) {
    setHypotheses((prev) => prev.filter((hyp) => hyp.id !== id));
  }

  function addHypothesis() {
    setHypotheses((prev) => {
      if (prev.length >= MAX_HYPOTHESES) return prev;
      return [
        ...prev,
        {
          id: nextDraftId("hyp"),
          selected: true,
          title: "",
          category: "market",
          initialPct: "65",
          thresholdPct: "35",
          direction: "below",
          description: "",
        },
      ];
    });
  }

  function updateMonitor(id: string, patch: Partial<MonitorDraft>) {
    setMonitors((prev) => prev.map((mon) => (mon.id === id ? { ...mon, ...patch } : mon)));
  }

  function removeMonitor(id: string) {
    setMonitors((prev) => prev.filter((mon) => mon.id !== id));
  }

  function addMonitor() {
    setMonitors((prev) => {
      if (prev.length >= MAX_MONITORS) return prev;
      return [
        ...prev,
        {
          id: nextDraftId("mon"),
          selected: true,
          name: "",
          query: "",
          frequency: "1d" as MonitorFrequency,
        },
      ];
    });
  }

  function resetForm() {
    setName("");
    setAssetClass("Industrial");
    setMarket("");
    setSubmarket("");
    setPublicAddress("");
    setThesisSummary("");
    setSourceUrlsText("");
    setDealType(null);
    setStrategy(null);
    setRole(null);
    setScaleAndBasis("");
    setCounterparty("");
    setHypotheses([]);
    setMonitors([]);
    setRegisterParallelMonitor(false);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }
    setErrorMessage(null);
    setIsAuthLocked(false);

    const trimmedName = name.trim();
    const trimmedMarket = market.trim();
    const trimmedThesis = thesisSummary.trim();

    if (trimmedName.length < 2 || trimmedMarket.length < 2 || trimmedThesis.length < 5) {
      setErrorMessage("Please provide a deal name, market, and public thesis summary.");
      return;
    }

    const rawUrls = sourceUrlsText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    const normalizedUrls: string[] = [];
    for (const url of rawUrls) {
      const safe = safeExternalUrl(url);
      if (!safe) {
        setErrorMessage(`Public source URLs must be valid http:// or https:// URLs ("${url}").`);
        return;
      }
      normalizedUrls.push(safe);
    }

    const hypothesisPayload: ApiSchemas["PromoteHypothesisInput"][] = [];
    const selectedHyps = hypotheses.filter((hyp) => hyp.selected);
    for (let index = 0; index < selectedHyps.length; index += 1) {
      const hyp = selectedHyps[index];
      const title = hyp.title.trim();
      if (title.length < 3) {
        setErrorMessage(
          `Selected hypothesis ${index + 1} needs a statement of at least 3 characters (or untick it).`,
        );
        return;
      }
      const initialProb = parsePercent(hyp.initialPct);
      const breachThreshold = parsePercent(hyp.thresholdPct);
      if (initialProb === null || breachThreshold === null) {
        setErrorMessage(
          `Hypothesis ${index + 1} probability and breach threshold must be between 0% and 100%.`,
        );
        return;
      }
      hypothesisPayload.push({
        title,
        description:
          hyp.description.trim() || `Initial tracked underwriting thesis for ${trimmedName}.`,
        category: hyp.category.trim() || "market",
        initial_prob: initialProb,
        breach_threshold: breachThreshold,
        direction: hyp.direction,
        evidence_summary: "",
      });
    }

    const monitorPayload: ApiSchemas["PromoteMonitorInput"][] = [];
    const selectedMons = monitors.filter((mon) => mon.selected);
    for (let index = 0; index < selectedMons.length; index += 1) {
      const mon = selectedMons[index];
      const monName = mon.name.trim();
      const monQuery = mon.query.trim();
      if (monName.length < 2) {
        setErrorMessage(
          `Selected monitor ${index + 1} needs a name of at least 2 characters (or untick it).`,
        );
        return;
      }
      if (monQuery.length < 5) {
        setErrorMessage(
          `Selected monitor ${index + 1} needs a public search query of at least 5 characters (or untick it).`,
        );
        return;
      }
      monitorPayload.push({ name: monName, query: monQuery, frequency: mon.frequency });
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const body: ApiSchemas["PromoteTwinRequest"] = {
        name: trimmedName,
        asset_class: assetClass,
        market: trimmedMarket,
        submarket: submarket.trim() || null,
        public_address: publicAddress.trim() || null,
        thesis_summary: trimmedThesis,
        public_source_urls: normalizedUrls,
        is_showcase: false,
        deal_type: dealType ?? null,
        strategy: strategy ?? null,
        role: role ?? null,
        scale_and_basis: scaleAndBasis.trim() || null,
        counterparty: counterparty.trim() || null,
        hypotheses: hypothesisPayload,
        monitors: monitorPayload,
        monitor_frequency: monitorPayload[0]?.frequency ?? "1d",
        register_parallel_monitor: registerParallelMonitor,
      };

      const { data, error, response } = await apiClient.POST("/api/twins/promote", {
        body,
      });

      if (response.status === 401) {
        setIsAuthLocked(true);
        setErrorMessage(
          "Paid trigger locked. Click 'Unlock Paid Triggers' in the top navigation bar, enter your access code, and submit again.",
        );
        return;
      }

      if (error || !data) {
        setErrorMessage(
          extractApiErrorDetail(error) ??
            `Unable to promote Deal Digital Twin (HTTP ${response.status}).`,
        );
        return;
      }

      resetForm();
      lastPrefillKeyRef.current = null;
      setErrorMessage(null);
      setIsAuthLocked(false);
      onPromoted(data);
    } catch {
      setErrorMessage("Network error while communicating with Shadowbook API. Please retry.");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close modal backdrop"
        tabIndex={-1}
        disabled={submitting}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-zinc-950/65"
      />
      <dialog
        open
        aria-modal="true"
        aria-labelledby="promote-twin-modal-title"
        className="relative z-10 m-0 flex max-h-[90vh] w-full max-w-3xl flex-col overflow-y-auto rounded-lg border border-border bg-background p-0 text-foreground shadow-xl"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-background px-5 py-4">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="promote-twin-modal-title" className="text-base font-semibold tracking-tight">
                Promote Public Deal to Digital Twin
              </h2>
              <Badge variant="outline">100% Public Data</Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Persist an underwriting thesis, tracked hypothesis probabilities, and always-on public
              monitors.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close modal"
            className="shrink-0 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="flex flex-col">
          <div className="space-y-5 px-5 py-5">
            <fieldset disabled={submitting} className="space-y-5 disabled:opacity-70">
              {hasOntologyContext ? (
                <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted/30 px-3 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Deal context
                  </span>
                  {dealType ? (
                    <Badge variant="outline" className="text-[11px]">
                      {DEAL_TYPE_LABELS[dealType] ?? dealType}
                    </Badge>
                  ) : null}
                  {strategy ? (
                    <Badge variant="outline" className="text-[11px]">
                      {STRATEGY_LABELS[strategy] ?? strategy}
                    </Badge>
                  ) : null}
                  {role ? (
                    <Badge variant="outline" className="text-[11px]">
                      {ROLE_LABELS[role] ?? role}
                    </Badge>
                  ) : null}
                  {scaleAndBasis.trim() ? (
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {scaleAndBasis.trim()}
                    </span>
                  ) : null}
                  {counterparty.trim() ? (
                    <span className="text-[11px] text-muted-foreground">
                      · {counterparty.trim()}
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="promote-deal-name" className="block text-xs font-medium">
                    Deal / Property Name *
                  </label>
                  <Input
                    id="promote-deal-name"
                    required
                    disabled={submitting}
                    placeholder="e.g., North Austin Logistics Park"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="promote-asset-class" className="block text-xs font-medium">
                    Asset Class *
                  </label>
                  <select
                    id="promote-asset-class"
                    disabled={submitting}
                    value={assetClass}
                    onChange={(e) => setAssetClass(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    {ASSET_CLASS_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="promote-market" className="block text-xs font-medium">
                    Market *
                  </label>
                  <Input
                    id="promote-market"
                    required
                    disabled={submitting}
                    placeholder="e.g., Austin, TX"
                    value={market}
                    onChange={(e) => setMarket(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="promote-submarket" className="block text-xs font-medium">
                    Submarket
                  </label>
                  <Input
                    id="promote-submarket"
                    disabled={submitting}
                    placeholder="e.g., North Tech Corridor"
                    value={submarket}
                    onChange={(e) => setSubmarket(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="promote-address" className="block text-xs font-medium">
                  Public Address
                </label>
                <Input
                  id="promote-address"
                  disabled={submitting}
                  placeholder="e.g., 12400 Burnet Rd, Austin, TX"
                  value={publicAddress}
                  onChange={(e) => setPublicAddress(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="promote-thesis" className="block text-xs font-medium">
                  Public Underwriting Thesis Summary *
                </label>
                <textarea
                  id="promote-thesis"
                  required
                  rows={3}
                  disabled={submitting}
                  placeholder="Summarize the public-data investment thesis, key supply/demand assumptions, and catalysts..."
                  value={thesisSummary}
                  onChange={(e) => setThesisSummary(e.target.value)}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="promote-source-urls" className="block text-xs font-medium">
                  Public Source URLs (one https:// URL per line)
                </label>
                <textarea
                  id="promote-source-urls"
                  rows={2}
                  disabled={submitting}
                  placeholder="https://data.austintexas.gov/..."
                  value={sourceUrlsText}
                  onChange={(e) => setSourceUrlsText(e.target.value)}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs shadow-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                />
              </div>

              {/* ============================================================
                  HYPOTHESES — every prefilled hypothesis, selectable + editable
                 ============================================================ */}
              <section
                aria-labelledby={hypHeadingId}
                className="rounded-md border border-border bg-muted/30"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3
                      id={hypHeadingId}
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Underwriting Hypotheses
                    </h3>
                    <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                      {selectedHypCount} of {hypotheses.length} selected
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={addHypothesis}
                    disabled={submitting || hypotheses.length >= MAX_HYPOTHESES}
                    className="h-7 cursor-pointer px-2 text-xs"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Hypothesis
                  </Button>
                </div>

                <div className="space-y-2 border-t border-border p-3">
                  {hypotheses.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No hypotheses selected. Shadowbook seeds a baseline public-fundamentals
                      hypothesis if none are provided.
                    </p>
                  ) : (
                    hypotheses.map((hyp, idx) => {
                      const titleFieldId = `${hypFieldPrefix}-${hyp.id}-title`;
                      const categoryFieldId = `${hypFieldPrefix}-${hyp.id}-category`;
                      const initialFieldId = `${hypFieldPrefix}-${hyp.id}-initial`;
                      const thresholdFieldId = `${hypFieldPrefix}-${hyp.id}-threshold`;
                      const directionFieldId = `${hypFieldPrefix}-${hyp.id}-direction`;
                      return (
                        <div
                          key={hyp.id}
                          className={cn(
                            "rounded-md border bg-background p-2.5",
                            hyp.selected
                              ? "border-border"
                              : "border-dashed border-border opacity-65",
                          )}
                        >
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={hyp.selected}
                              disabled={submitting}
                              onChange={(e) =>
                                updateHypothesis(hyp.id, { selected: e.target.checked })
                              }
                              aria-label={`Include hypothesis ${idx + 1}${hyp.title.trim() ? `: ${hyp.title.trim()}` : ""}`}
                              className="mt-5 h-4 w-4 shrink-0 cursor-pointer rounded border-input accent-primary disabled:opacity-50"
                            />
                            <div className="min-w-0 flex-1 space-y-2">
                              <div className="space-y-1">
                                <label
                                  htmlFor={titleFieldId}
                                  className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                                >
                                  Hypothesis
                                </label>
                                <Input
                                  id={titleFieldId}
                                  disabled={submitting}
                                  placeholder="e.g., Competing industrial deliveries stay under 5% of submarket stock"
                                  value={hyp.title}
                                  onChange={(e) =>
                                    updateHypothesis(hyp.id, { title: e.target.value })
                                  }
                                />
                              </div>

                              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                <div className="space-y-1">
                                  <label
                                    htmlFor={categoryFieldId}
                                    className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                                  >
                                    Category
                                  </label>
                                  <Input
                                    id={categoryFieldId}
                                    disabled={submitting}
                                    placeholder="supply"
                                    value={hyp.category}
                                    onChange={(e) =>
                                      updateHypothesis(hyp.id, { category: e.target.value })
                                    }
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label
                                    htmlFor={initialFieldId}
                                    className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                                  >
                                    Initial %
                                  </label>
                                  <Input
                                    id={initialFieldId}
                                    type="number"
                                    min={0}
                                    max={100}
                                    disabled={submitting}
                                    value={hyp.initialPct}
                                    onChange={(e) =>
                                      updateHypothesis(hyp.id, { initialPct: e.target.value })
                                    }
                                    className="font-mono tabular-nums"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label
                                    htmlFor={thresholdFieldId}
                                    className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                                  >
                                    Breach %
                                  </label>
                                  <Input
                                    id={thresholdFieldId}
                                    type="number"
                                    min={0}
                                    max={100}
                                    disabled={submitting}
                                    value={hyp.thresholdPct}
                                    onChange={(e) =>
                                      updateHypothesis(hyp.id, { thresholdPct: e.target.value })
                                    }
                                    className="font-mono tabular-nums"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label
                                    htmlFor={directionFieldId}
                                    className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                                  >
                                    Breach when
                                  </label>
                                  <select
                                    id={directionFieldId}
                                    disabled={submitting}
                                    value={hyp.direction}
                                    onChange={(e) =>
                                      updateHypothesis(hyp.id, {
                                        direction: e.target.value === "above" ? "above" : "below",
                                      })
                                    }
                                    className="flex h-9 w-full rounded-md border border-input bg-background px-2 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                                  >
                                    <option value="below">Falls ≤ threshold</option>
                                    <option value="above">Rises ≥ threshold</option>
                                  </select>
                                </div>
                              </div>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => removeHypothesis(hyp.id)}
                              disabled={submitting}
                              aria-label={`Remove hypothesis ${idx + 1}`}
                              className="h-7 w-7 shrink-0 cursor-pointer px-0 text-muted-foreground"
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {/* ============================================================
                  MONITORS — every suggested monitor, selectable + editable
                 ============================================================ */}
              <section
                aria-labelledby={monHeadingId}
                className="rounded-md border border-border bg-muted/30"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3
                      id={monHeadingId}
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Always-On Public Monitors
                    </h3>
                    <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                      {selectedMonCount} of {monitors.length} selected
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={addMonitor}
                    disabled={submitting || monitors.length >= MAX_MONITORS}
                    className="h-7 cursor-pointer px-2 text-xs"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Monitor
                  </Button>
                </div>

                <div className="space-y-2 border-t border-border p-3">
                  {monitors.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No monitors selected. Shadowbook creates a default public-signal monitor for
                      this deal if none are provided.
                    </p>
                  ) : (
                    monitors.map((mon, idx) => {
                      const nameFieldId = `${monFieldPrefix}-${mon.id}-name`;
                      const queryFieldId = `${monFieldPrefix}-${mon.id}-query`;
                      const freqFieldId = `${monFieldPrefix}-${mon.id}-frequency`;
                      return (
                        <div
                          key={mon.id}
                          className={cn(
                            "rounded-md border bg-background p-2.5",
                            mon.selected
                              ? "border-border"
                              : "border-dashed border-border opacity-65",
                          )}
                        >
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={mon.selected}
                              disabled={submitting}
                              onChange={(e) =>
                                updateMonitor(mon.id, { selected: e.target.checked })
                              }
                              aria-label={`Include monitor ${idx + 1}${mon.name.trim() ? `: ${mon.name.trim()}` : ""}`}
                              className="mt-5 h-4 w-4 shrink-0 cursor-pointer rounded border-input accent-primary disabled:opacity-50"
                            />
                            <div className="min-w-0 flex-1 space-y-2">
                              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_140px]">
                                <div className="space-y-1">
                                  <label
                                    htmlFor={nameFieldId}
                                    className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                                  >
                                    Monitor Name
                                  </label>
                                  <Input
                                    id={nameFieldId}
                                    disabled={submitting}
                                    placeholder="e.g., Denver Tech Center office vacancy filings"
                                    value={mon.name}
                                    onChange={(e) =>
                                      updateMonitor(mon.id, { name: e.target.value })
                                    }
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label
                                    htmlFor={freqFieldId}
                                    className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                                  >
                                    Cadence
                                  </label>
                                  <select
                                    id={freqFieldId}
                                    disabled={submitting}
                                    value={mon.frequency}
                                    onChange={(e) =>
                                      updateMonitor(mon.id, {
                                        frequency: normalizeFrequency(e.target.value),
                                      })
                                    }
                                    className="flex h-9 w-full rounded-md border border-input bg-background px-2 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                                  >
                                    {FREQUENCY_OPTIONS.map((opt) => (
                                      <option key={opt.value} value={opt.value}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </div>
                              <div className="space-y-1">
                                <label
                                  htmlFor={queryFieldId}
                                  className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                                >
                                  Public Search Query
                                </label>
                                <Input
                                  id={queryFieldId}
                                  disabled={submitting}
                                  placeholder="Optional custom query for municipal permits & public filings"
                                  value={mon.query}
                                  onChange={(e) => updateMonitor(mon.id, { query: e.target.value })}
                                  className="font-mono text-xs"
                                />
                              </div>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => removeMonitor(mon.id)}
                              disabled={submitting}
                              aria-label={`Remove monitor ${idx + 1}`}
                              className="h-7 w-7 shrink-0 cursor-pointer px-0 text-muted-foreground"
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      );
                    })
                  )}

                  <label className="flex items-start gap-2 rounded-md border border-border bg-background p-2.5 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      disabled={submitting}
                      checked={registerParallelMonitor}
                      onChange={(e) => setRegisterParallelMonitor(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-input accent-primary disabled:opacity-50"
                    />
                    <span>
                      Register with Parallel Web Systems now (paid). If unticked, the query is saved
                      but never runs.
                    </span>
                  </label>
                </div>
              </section>
            </fieldset>
          </div>

          {/* Sticky Submit Footer — errors stay visible even when scrolled down */}
          <div className="sticky bottom-0 z-10 space-y-3 border-t border-border bg-background px-5 py-3">
            {errorMessage ? (
              <div
                role="alert"
                className={
                  isAuthLocked
                    ? "flex items-start gap-2.5 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
                    : "flex items-start gap-2.5 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-900"
                }
              >
                {isAuthLocked ? (
                  <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span>{errorMessage}</span>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-muted-foreground tabular-nums">
                {selectedHypCount} {selectedHypCount === 1 ? "hypothesis" : "hypotheses"} ·{" "}
                {selectedMonCount} {selectedMonCount === 1 ? "monitor" : "monitors"}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={onClose}
                  disabled={submitting}
                  className="cursor-pointer"
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting} className="cursor-pointer">
                  <Plus className="h-4 w-4" />
                  {submitting ? "Promoting Twin..." : "Promote to Digital Twin"}
                </Button>
              </div>
            </div>
          </div>
        </form>
      </dialog>
    </div>
  );
}
