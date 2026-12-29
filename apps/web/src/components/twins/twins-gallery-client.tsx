"use client";

import { formatShortDate, formatTimestamp } from "@/components/twins/formatters";
import { PromoteTwinModal } from "@/components/twins/promote-twin-modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ApiSchemas } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import {
  Activity,
  AlertOctagon,
  ArrowUpRight,
  BookOpen,
  Building2,
  Plus,
  Radio,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

export type TwinSortMode = "risk" | "updated";

const SORT_OPTIONS: ReadonlyArray<{ value: TwinSortMode; label: string }> = [
  { value: "risk", label: "Risk Priority" },
  { value: "updated", label: "Recently Updated" },
];

interface TwinsGalleryClientProps {
  initialTwins: ApiSchemas["TwinSummary"][];
  initialAssetClass?: string;
  initialSort?: TwinSortMode;
}

function syncGalleryUrl(assetClass: string, sort: TwinSortMode) {
  if (typeof window === "undefined") {
    return;
  }
  const params = new URLSearchParams(window.location.search);
  if (assetClass === "ALL") {
    params.delete("asset");
  } else {
    params.set("asset", assetClass);
  }
  if (sort === "risk") {
    params.delete("sort");
  } else {
    params.set("sort", sort);
  }
  const query = params.toString();
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
  window.history.replaceState(null, "", nextUrl);
}

export function TwinsGalleryClient({
  initialTwins,
  initialAssetClass = "ALL",
  initialSort = "risk",
}: TwinsGalleryClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [twins, setTwins] = useState<ApiSchemas["TwinSummary"][]>(initialTwins);
  const [selectedAssetClass, setSelectedAssetClass] = useState<string>(initialAssetClass);
  const [sortBy, setSortBy] = useState<TwinSortMode>(initialSort);
  const [modalOpen, setModalOpen] = useState(false);

  const urlAsset = searchParams.get("asset");
  const urlSort = searchParams.get("sort");

  // Sync filter state from the URL so Back/Forward restores the exact gallery view.
  useEffect(() => {
    const trimmedAsset = urlAsset?.trim();
    setSelectedAssetClass(trimmedAsset ? trimmedAsset : "ALL");
    setSortBy(urlSort === "updated" ? "updated" : "risk");
  }, [urlAsset, urlSort]);

  const assetClasses = useMemo(() => {
    const counts = new Map<string, number>();
    for (const twin of twins) {
      counts.set(twin.asset_class, (counts.get(twin.asset_class) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [twins]);

  const filteredTwins = useMemo(() => {
    const scoped =
      selectedAssetClass === "ALL"
        ? twins
        : twins.filter((twin) => twin.asset_class === selectedAssetClass);

    return [...scoped].sort((a, b) => {
      if (sortBy === "risk") {
        const breachDelta = (b.breached_count ?? 0) - (a.breached_count ?? 0);
        if (breachDelta !== 0) {
          return breachDelta;
        }
      }
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });
  }, [twins, selectedAssetClass, sortBy]);

  const kpis = useMemo(() => {
    let activeBreaches = 0;
    let trackedHypotheses = 0;
    let publicSignals = 0;
    for (const twin of filteredTwins) {
      activeBreaches += twin.breached_count ?? 0;
      trackedHypotheses += twin.hypothesis_count ?? 0;
      publicSignals += twin.event_count ?? 0;
    }
    return {
      activeBreaches,
      totalTwins: filteredTwins.length,
      trackedHypotheses,
      publicSignals,
    };
  }, [filteredTwins]);

  function handleAssetClassChange(assetClass: string) {
    setSelectedAssetClass(assetClass);
    syncGalleryUrl(assetClass, sortBy);
  }

  function handleSortChange(sort: TwinSortMode) {
    setSortBy(sort);
    syncGalleryUrl(selectedAssetClass, sort);
  }

  function handlePromoted(created: ApiSchemas["TwinDetailResponse"]) {
    const summary: ApiSchemas["TwinSummary"] = {
      id: created.id,
      slug: created.slug,
      name: created.name,
      asset_class: created.asset_class,
      market: created.market,
      submarket: created.submarket ?? null,
      status: created.status,
      is_showcase: created.is_showcase,
      thesis_summary: created.thesis_summary,
      public_address: created.public_address ?? null,
      hypothesis_count: (created.hypotheses ?? []).length,
      breached_count: (created.hypotheses ?? []).filter((h) => h.status === "breached").length,
      event_count: (created.events ?? []).length,
      updated_at: created.updated_at,
    };
    setTwins((prev) => [summary, ...prev.filter((item) => item.id !== summary.id)]);
    setModalOpen(false);
    router.push(`/twins/${created.slug}`);
    router.refresh();
  }

  const showKpis = filteredTwins.length > 0;
  const isFiltered = selectedAssetClass !== "ALL";

  return (
    <div className="space-y-5">
      {/* Portfolio Breach KPI Bar — scoped to the active filtered set */}
      {showKpis && (
        <section aria-label="Portfolio breach KPIs" className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {isFiltered ? `Filtered · ${selectedAssetClass}` : "Portfolio snapshot"}
          </p>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card className={kpis.activeBreaches > 0 ? "border-red-200 bg-red-50/30" : undefined}>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 p-4 pb-1">
                <CardDescription
                  className={cn(
                    "text-xs font-medium uppercase tracking-wider",
                    kpis.activeBreaches > 0 && "text-red-800",
                  )}
                >
                  Active Breaches
                </CardDescription>
                <AlertOctagon
                  className={cn(
                    "h-4 w-4 shrink-0",
                    kpis.activeBreaches > 0 ? "text-red-600" : "text-emerald-600",
                  )}
                />
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <p
                  className={cn(
                    "text-2xl font-semibold tracking-tight tabular-nums",
                    kpis.activeBreaches > 0 ? "text-red-700" : "text-emerald-700",
                  )}
                >
                  {kpis.activeBreaches}
                </p>
                <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                  {kpis.activeBreaches > 0
                    ? "Hypotheses past breach threshold"
                    : "All theses within bands"}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 p-4 pb-1">
                <CardDescription className="text-xs font-medium uppercase tracking-wider">
                  Tracked Twins
                </CardDescription>
                <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <p className="text-2xl font-semibold tracking-tight tabular-nums">
                  {kpis.totalTwins}
                </p>
                <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                  Active public-data deal models
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 p-4 pb-1">
                <CardDescription className="text-xs font-medium uppercase tracking-wider">
                  Monitored Hypotheses
                </CardDescription>
                <Activity className="h-4 w-4 shrink-0 text-muted-foreground" />
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <p className="text-2xl font-semibold tracking-tight tabular-nums">
                  {kpis.trackedHypotheses}
                </p>
                <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                  Probability-tracked assumptions
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 p-4 pb-1">
                <CardDescription className="text-xs font-medium uppercase tracking-wider">
                  Public Signals
                </CardDescription>
                <Radio className="h-4 w-4 shrink-0 text-muted-foreground" />
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <p className="text-2xl font-semibold tracking-tight tabular-nums">
                  {kpis.publicSignals}
                </p>
                <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                  Triaged public market events
                </p>
              </CardContent>
            </Card>
          </div>
        </section>
      )}

      {/* Asset-Class Filter Pills + Sort Toggle + Promote Deal Action */}
      {twins.length > 0 && (
        <section className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <fieldset className="flex flex-wrap items-center gap-2" aria-label="Asset class filter">
            <button
              type="button"
              aria-pressed={selectedAssetClass === "ALL"}
              onClick={() => handleAssetClassChange("ALL")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selectedAssetClass === "ALL"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <span>All</span>
              <span className="tabular-nums opacity-80">{twins.length}</span>
            </button>

            {assetClasses.map(([assetClass, count]) => (
              <button
                key={assetClass}
                type="button"
                aria-pressed={selectedAssetClass === assetClass}
                onClick={() => handleAssetClassChange(assetClass)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selectedAssetClass === assetClass
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <span>{assetClass}</span>
                <span className="tabular-nums opacity-80">{count}</span>
              </button>
            ))}
          </fieldset>

          <div className="flex flex-wrap items-center gap-2">
            <fieldset
              className="inline-flex shrink-0 items-center rounded-md border border-border bg-muted/40 p-0.5"
              aria-label="Sort twins"
            >
              {SORT_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={sortBy === option.value}
                  onClick={() => handleSortChange(option.value)}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center rounded-sm px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    sortBy === option.value
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </fieldset>

            <Button type="button" variant="outline" size="sm" onClick={() => setModalOpen(true)}>
              <Plus className="h-4 w-4" />
              New Twin / Promote Deal
            </Button>
          </div>
        </section>
      )}

      {/* Deal Digital Twin Cards */}
      {twins.length === 0 ? (
        <Card className="border-dashed">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              No Deal Digital Twins Yet
            </CardTitle>
            <CardDescription>
              Run a 60-second public red-team screen on one of five real public deal presets, then
              promote the screened deal to track its hypotheses and always-on public monitors.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Link
              href="/screen"
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              Screen a Public Deal Preset
            </Link>
            <Button type="button" variant="outline" size="sm" onClick={() => setModalOpen(true)}>
              <Plus className="h-4 w-4" />
              Promote a Public Deal
            </Button>
            <Link
              href="/guide"
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <BookOpen className="h-3.5 w-3.5" />
              Read the Guide
            </Link>
          </CardContent>
        </Card>
      ) : filteredTwins.length === 0 ? (
        <Card className="border-dashed">
          <CardHeader>
            <CardTitle className="text-base">
              No {selectedAssetClass} Twins Currently Tracked
            </CardTitle>
            <CardDescription>
              Clear the filter or promote a new {selectedAssetClass} deal using public filings.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => handleAssetClassChange("ALL")}
            >
              Show All Asset Classes
            </Button>
            <Link
              href="/screen"
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              Screen a {selectedAssetClass} Deal
            </Link>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {filteredTwins.map((twin) => {
            const breachedCount = twin.breached_count ?? 0;
            const isBreached = breachedCount > 0;
            return (
              <Link
                key={twin.id}
                href={`/twins/${twin.slug}`}
                className="group block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                <Card
                  className={cn(
                    "h-full transition-colors",
                    isBreached
                      ? "border-l-4 border-l-red-600 bg-red-50/20 group-hover:border-l-red-700 group-hover:bg-red-50/40"
                      : "group-hover:border-foreground/25",
                  )}
                >
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="secondary">{twin.asset_class}</Badge>
                      {isBreached ? (
                        <Badge
                          variant="destructive"
                          className="border-red-600 bg-red-600 text-white tabular-nums"
                        >
                          {breachedCount} Breached
                        </Badge>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                          <span
                            className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                            aria-hidden="true"
                          />
                          Monitoring
                        </span>
                      )}
                    </div>
                    <CardTitle className="mt-2 flex items-start justify-between gap-2 text-base">
                      <span>{twin.name}</span>
                      <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                    </CardTitle>
                    <CardDescription>
                      {twin.market}
                      {twin.submarket ? ` · ${twin.submarket}` : ""}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <p className="line-clamp-3 text-sm text-muted-foreground">
                      {twin.thesis_summary}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground tabular-nums">
                      <div className="flex items-center gap-3">
                        <span>{twin.hypothesis_count ?? 0} Hypotheses</span>
                        <span>{twin.event_count ?? 0} Signals</span>
                      </div>
                      <span title={formatTimestamp(twin.updated_at)}>
                        Updated {formatShortDate(twin.updated_at)}
                      </span>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      )}

      <PromoteTwinModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onPromoted={handlePromoted}
      />
    </div>
  );
}
