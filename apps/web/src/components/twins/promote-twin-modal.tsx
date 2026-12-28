"use client";

import { safeExternalUrl } from "@/components/twins/formatters";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type ApiSchemas, apiClient } from "@/lib/api/client";
import { AlertTriangle, Lock, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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

  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isAuthLocked, setIsAuthLocked] = useState(false);

  useEffect(() => {
    if (!open || !initialValues) return;
    if (initialValues.name) setName(initialValues.name);
    if (initialValues.assetClass) setAssetClass(initialValues.assetClass);
    if (initialValues.market) setMarket(initialValues.market);
    if (initialValues.submarket) setSubmarket(initialValues.submarket);
    if (initialValues.thesisSummary) setThesisSummary(initialValues.thesisSummary);
    if (initialValues.sourceUrls && initialValues.sourceUrls.length > 0) {
      setSourceUrlsText(initialValues.sourceUrls.slice(0, 10).join("\n"));
    }
    if (initialValues.hypTitle) setHypTitle(initialValues.hypTitle);
    if (initialValues.hypCategory) setHypCategory(initialValues.hypCategory);
    if (typeof initialValues.hypInitialPct === "number") {
      setHypInitialPct(String(Math.round(initialValues.hypInitialPct)));
    }
    if (typeof initialValues.hypThresholdPct === "number") {
      setHypThresholdPct(String(Math.round(initialValues.hypThresholdPct)));
    }
    if (initialValues.hypDirection) setHypDirection(initialValues.hypDirection);
    if (initialValues.monitorQuery) setMonitorQuery(initialValues.monitorQuery);
    if (initialValues.monitorFrequency) setMonitorFrequency(initialValues.monitorFrequency);
    setErrorMessage(null);
    setIsAuthLocked(false);
  }, [open, initialValues]);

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

  if (!open) {
    return null;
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

      onPromoted(data);
    } catch {
      setErrorMessage("Network error while communicating with Shadowbook API. Please retry.");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 p-4 backdrop-blur-xs">
      <dialog
        open
        aria-modal="true"
        aria-labelledby="promote-twin-modal-title"
        className="relative m-0 max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-border bg-background p-0 text-foreground shadow-xl"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-background px-5 py-4">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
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
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-5">
          {errorMessage ? (
            <div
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

            <div className="space-y-3 rounded-md border border-border bg-muted/40 p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Initial Underwriting Hypothesis (Optional)
                </p>
                <span className="text-[11px] text-muted-foreground">Auto-seeded if left blank</span>
              </div>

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

              <div className="grid gap-3 sm:grid-cols-4">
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
                  <label htmlFor="promote-hyp-threshold" className="block text-xs font-medium">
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
                  <label htmlFor="promote-hyp-direction" className="block text-xs font-medium">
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

            <div className="space-y-3 rounded-md border border-border bg-muted/40 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Always-On Public Monitor
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1 sm:col-span-2">
                  <label htmlFor="promote-monitor-query" className="block text-xs font-medium">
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
                <span>Register live Parallel Web Systems monitor webhook immediately</span>
              </label>
            </div>
          </fieldset>

          <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              <Plus className="h-4 w-4" />
              {submitting ? "Promoting Twin..." : "Promote to Digital Twin"}
            </Button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
