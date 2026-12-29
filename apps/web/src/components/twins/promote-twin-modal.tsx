"use client";

import { safeExternalUrl } from "@/components/twins/formatters";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type ApiSchemas, apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { AlertTriangle, ChevronDown, Lock, Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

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

export interface PromoteTwinInitialValues {
  name?: string;
  assetClass?: string;
  market?: string;
  submarket?: string;
  thesisSummary?: string;
  sourceUrls?: string[];
  hypTitle?: string;
  hypCategory?: string;
  hypInitialPct?: number;
  hypThresholdPct?: number;
  hypDirection?: "below" | "above";
  monitorQuery?: string;
  monitorFrequency?: MonitorFrequency;
}

interface PromoteTwinModalProps {
  open: boolean;
  onClose: () => void;
  onPromoted: (twin: ApiSchemas["TwinDetailResponse"]) => void;
  initialValues?: PromoteTwinInitialValues;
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

  const [hypTitle, setHypTitle] = useState("");
  const [hypCategory, setHypCategory] = useState("supply");
  const [hypInitialPct, setHypInitialPct] = useState("65");
  const [hypThresholdPct, setHypThresholdPct] = useState("35");
  const [hypDirection, setHypDirection] = useState<"below" | "above">("below");

  const [monitorQuery, setMonitorQuery] = useState("");
  const [monitorFrequency, setMonitorFrequency] = useState<MonitorFrequency>("1d");
  const [registerParallelMonitor, setRegisterParallelMonitor] = useState(false);

  const [hypothesisOpen, setHypothesisOpen] = useState(false);
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [hypothesisPrefilled, setHypothesisPrefilled] = useState(false);
  const [monitorPrefilled, setMonitorPrefilled] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isAuthLocked, setIsAuthLocked] = useState(false);

  const hypothesisPanelId = useId();
  const monitorPanelId = useId();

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
    setHypTitle(iv?.hypTitle ?? "");
    setHypCategory(iv?.hypCategory ?? "supply");
    setHypInitialPct(
      typeof iv?.hypInitialPct === "number" ? String(Math.round(iv.hypInitialPct)) : "65",
    );
    setHypThresholdPct(
      typeof iv?.hypThresholdPct === "number" ? String(Math.round(iv.hypThresholdPct)) : "35",
    );
    setHypDirection(iv?.hypDirection ?? "below");
    setMonitorQuery(iv?.monitorQuery ?? "");
    setMonitorFrequency(iv?.monitorFrequency ?? "1d");
    setRegisterParallelMonitor(false);

    const hypHasPrefill = Boolean(
      iv?.hypTitle?.trim() ||
        iv?.hypCategory ||
        typeof iv?.hypInitialPct === "number" ||
        typeof iv?.hypThresholdPct === "number" ||
        iv?.hypDirection,
    );
    const monitorHasPrefill = Boolean(
      iv?.monitorQuery?.trim() || typeof iv?.monitorFrequency === "string",
    );
    setHypothesisPrefilled(hypHasPrefill);
    setMonitorPrefilled(monitorHasPrefill);
    setHypothesisOpen(hypHasPrefill);
    setMonitorOpen(monitorHasPrefill);
  }, [open, initialValues]);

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

  function resetForm() {
    setName("");
    setAssetClass("Industrial");
    setMarket("");
    setSubmarket("");
    setPublicAddress("");
    setThesisSummary("");
    setSourceUrlsText("");
    setHypTitle("");
    setHypCategory("supply");
    setHypInitialPct("65");
    setHypThresholdPct("35");
    setHypDirection("below");
    setMonitorQuery("");
    setMonitorFrequency("1d");
    setRegisterParallelMonitor(false);
    setHypothesisOpen(false);
    setMonitorOpen(false);
    setHypothesisPrefilled(false);
    setMonitorPrefilled(false);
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

    const rawInitialPct = hypInitialPct.trim();
    const rawThresholdPct = hypThresholdPct.trim();
    if (rawInitialPct === "" || rawThresholdPct === "") {
      setErrorMessage("Hypothesis probability and breach threshold are required (0% to 100%).");
      return;
    }

    const initialProb = Number(rawInitialPct) / 100;
    const breachThreshold = Number(rawThresholdPct) / 100;
    if (
      !Number.isFinite(initialProb) ||
      !Number.isFinite(breachThreshold) ||
      initialProb < 0 ||
      initialProb > 1 ||
      breachThreshold < 0 ||
      breachThreshold > 1
    ) {
      setErrorMessage("Hypothesis probability and breach threshold must be between 0% and 100%.");
      return;
    }

    const hypotheses: ApiSchemas["PromoteHypothesisInput"][] = hypTitle.trim()
      ? [
          {
            title: hypTitle.trim(),
            description: `Initial tracked underwriting thesis for ${trimmedName}.`,
            category: hypCategory.trim() || "market",
            initial_prob: initialProb,
            breach_threshold: breachThreshold,
            direction: hypDirection,
            evidence_summary: "",
          },
        ]
      : [];

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const { data, error, response } = await apiClient.POST("/api/twins/promote", {
        body: {
          name: trimmedName,
          asset_class: assetClass,
          market: trimmedMarket,
          submarket: submarket.trim() || null,
          public_address: publicAddress.trim() || null,
          thesis_summary: trimmedThesis,
          public_source_urls: normalizedUrls,
          is_showcase: false,
          hypotheses,
          monitor_query: monitorQuery.trim() || null,
          monitor_frequency: monitorFrequency,
          register_parallel_monitor: registerParallelMonitor,
        },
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
        className="relative z-10 m-0 flex max-h-[90vh] w-full max-w-2xl flex-col overflow-y-auto rounded-lg border border-border bg-background p-0 text-foreground shadow-xl"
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
              Persist an underwriting thesis, baseline hypothesis probabilities, and an always-on
              monitor.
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

        <form onSubmit={handleSubmit} className="flex flex-col">
          <div className="space-y-5 px-5 py-5">
            <fieldset disabled={submitting} className="space-y-5 disabled:opacity-70">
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

              {/* Optional Hypothesis Section (collapsible) */}
              <div className="rounded-md border border-border bg-muted/40">
                <button
                  type="button"
                  onClick={() => setHypothesisOpen((prev) => !prev)}
                  aria-expanded={hypothesisOpen}
                  aria-controls={hypothesisPanelId}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-4 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Initial Underwriting Hypothesis (Optional)
                    </span>
                    {hypothesisPrefilled ? (
                      <Badge variant="secondary" className="text-[10px]">
                        Prefilled
                      </Badge>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="hidden text-[11px] text-muted-foreground sm:inline">
                      Auto-seeded if left blank
                    </span>
                    <ChevronDown
                      className={cn(
                        "h-4 w-4 text-muted-foreground transition-transform duration-150",
                        hypothesisOpen && "rotate-180",
                      )}
                    />
                  </span>
                </button>

                {hypothesisOpen ? (
                  <div id={hypothesisPanelId} className="space-y-3 border-t border-border p-4">
                    <div className="space-y-1.5">
                      <label htmlFor="promote-hyp-title" className="block text-xs font-medium">
                        Hypothesis Statement
                      </label>
                      <Input
                        id="promote-hyp-title"
                        disabled={submitting}
                        placeholder="e.g., Competing industrial deliveries stay under 5% of submarket stock"
                        value={hypTitle}
                        onChange={(e) => setHypTitle(e.target.value)}
                      />
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div className="space-y-1">
                        <label htmlFor="promote-hyp-category" className="block text-xs font-medium">
                          Category
                        </label>
                        <Input
                          id="promote-hyp-category"
                          disabled={submitting}
                          placeholder="supply"
                          value={hypCategory}
                          onChange={(e) => setHypCategory(e.target.value)}
                        />
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="promote-hyp-initial" className="block text-xs font-medium">
                          Initial Prob (%)
                        </label>
                        <Input
                          id="promote-hyp-initial"
                          type="number"
                          min={0}
                          max={100}
                          disabled={submitting}
                          value={hypInitialPct}
                          onChange={(e) => setHypInitialPct(e.target.value)}
                        />
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="promote-hyp-threshold"
                          className="block text-xs font-medium"
                        >
                          Breach Threshold (%)
                        </label>
                        <Input
                          id="promote-hyp-threshold"
                          type="number"
                          min={0}
                          max={100}
                          disabled={submitting}
                          value={hypThresholdPct}
                          onChange={(e) => setHypThresholdPct(e.target.value)}
                        />
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="promote-hyp-direction"
                          className="block text-xs font-medium"
                        >
                          Breach Direction
                        </label>
                        <select
                          id="promote-hyp-direction"
                          disabled={submitting}
                          value={hypDirection}
                          onChange={(e) =>
                            setHypDirection(e.target.value === "above" ? "above" : "below")
                          }
                          className="flex h-9 w-full rounded-md border border-input bg-background px-2 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                        >
                          <option value="below">Falls ≤ Threshold</option>
                          <option value="above">Rises ≥ Threshold</option>
                        </select>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Optional Always-On Monitor Section (collapsible) */}
              <div className="rounded-md border border-border bg-muted/40">
                <button
                  type="button"
                  onClick={() => setMonitorOpen((prev) => !prev)}
                  aria-expanded={monitorOpen}
                  aria-controls={monitorPanelId}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-4 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Always-On Public Monitor (Optional)
                    </span>
                    {monitorPrefilled ? (
                      <Badge variant="secondary" className="text-[10px]">
                        Prefilled
                      </Badge>
                    ) : null}
                  </span>
                  <ChevronDown
                    className={cn(
                      "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-150",
                      monitorOpen && "rotate-180",
                    )}
                  />
                </button>

                {monitorOpen ? (
                  <div id={monitorPanelId} className="space-y-3 border-t border-border p-4">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1 sm:col-span-2">
                        <label
                          htmlFor="promote-monitor-query"
                          className="block text-xs font-medium"
                        >
                          Monitor Query
                        </label>
                        <Input
                          id="promote-monitor-query"
                          disabled={submitting}
                          placeholder="Optional custom query for municipal permits & public filings"
                          value={monitorQuery}
                          onChange={(e) => setMonitorQuery(e.target.value)}
                        />
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="promote-monitor-freq" className="block text-xs font-medium">
                          Cadence
                        </label>
                        <select
                          id="promote-monitor-freq"
                          disabled={submitting}
                          value={monitorFrequency}
                          onChange={(e) => setMonitorFrequency(e.target.value as MonitorFrequency)}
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

                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        disabled={submitting}
                        checked={registerParallelMonitor}
                        onChange={(e) => setRegisterParallelMonitor(e.target.checked)}
                        className="h-4 w-4 rounded border-input accent-primary disabled:opacity-50"
                      />
                      <span>
                        Register with Parallel Web Systems now (paid). If unticked, the query is
                        saved but never runs.
                      </span>
                    </label>
                  </div>
                ) : null}
              </div>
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
            <div className="flex items-center justify-end gap-2">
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
        </form>
      </dialog>
    </div>
  );
}
