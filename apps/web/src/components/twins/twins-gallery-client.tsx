"use client";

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
  Building2,
  Plus,
  Radio,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

interface TwinsGalleryClientProps {
  initialTwins: ApiSchemas["TwinSummary"][];
}

export function TwinsGalleryClient({ initialTwins }: TwinsGalleryClientProps) {
  const router = useRouter();
  const [twins, setTwins] = useState<ApiSchemas["TwinSummary"][]>(initialTwins);
  const [selectedAssetClass, setSelectedAssetClass] = useState<string>("ALL");
  const [modalOpen, setModalOpen] = useState(false);

  const assetClasses = useMemo(() => {
    const counts = new Map<string, number>();
    for (const twin of twins) {
      counts.set(twin.asset_class, (counts.get(twin.asset_class) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [twins]);

  const kpis = useMemo(() => {
    let activeBreaches = 0;
    let trackedHypotheses = 0;
    let totalSignals = 0;
    for (const twin of twins) {
      activeBreaches += twin.breached_count ?? 0;
      trackedHypotheses += twin.hypothesis_count ?? 0;
      totalSignals += twin.event_count ?? 0;
    }
    return {
      totalTwins: twins.length,
      activeBreaches,
      trackedHypotheses,
      totalSignals,
    };
  }, [twins]);

  const filteredTwins = useMemo(() => {
    if (selectedAssetClass === "ALL") {
      return twins;
    }
    return twins.filter((twin) => twin.asset_class === selectedAssetClass);
  }, [twins, selectedAssetClass]);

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

  return (
    <div className="space-y-6">
      {/* Portfolio Breach KPI Bar */}
      <section
        aria-label="Portfolio breach KPIs"
        className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardDescription className="text-xs font-medium uppercase tracking-wider">
              Total Twins
            </CardDescription>
            <Building2 className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-semibold tracking-tight tabular-nums">{kpis.totalTwins}</p>
            <p className="mt-1 text-xs text-muted-foreground">Active public-data deal models</p>
          </CardContent>
        </Card>

        <Card className={kpis.activeBreaches > 0 ? "border-red-200 bg-red-50/30" : undefined}>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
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
                "h-4 w-4",
                kpis.activeBreaches > 0 ? "text-red-600" : "text-emerald-600",
              )}
            />
          </CardHeader>
          <CardContent>
            <p
              className={cn(
                "text-2xl font-semibold tracking-tight tabular-nums",
                kpis.activeBreaches > 0 ? "text-red-700" : "text-emerald-700",
              )}
            >
              {kpis.activeBreaches}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {kpis.activeBreaches > 0
                ? "Hypotheses past breach threshold"
                : "All theses within underwriting bands"}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardDescription className="text-xs font-medium uppercase tracking-wider">
              Tracked Hypotheses
            </CardDescription>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-semibold tracking-tight tabular-nums">
              {kpis.trackedHypotheses}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Probability-tracked assumptions</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardDescription className="text-xs font-medium uppercase tracking-wider">
              Total Signals
            </CardDescription>
            <Radio className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-semibold tracking-tight tabular-nums">
              {kpis.totalSignals}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Triaged public market events</p>
          </CardContent>
        </Card>
      </section>

      {/* Asset-Class Filter Pills + Promote Deal Action */}
      <section className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          className="flex flex-wrap items-center gap-2"
          role="tablist"
          aria-label="Asset class filter"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedAssetClass === "ALL"}
            onClick={() => setSelectedAssetClass("ALL")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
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
              role="tab"
              aria-selected={selectedAssetClass === assetClass}
              onClick={() => setSelectedAssetClass(assetClass)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                selectedAssetClass === assetClass
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <span>{assetClass}</span>
              <span className="tabular-nums opacity-80">{count}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="h-4 w-4" />
            New Twin / Promote Deal
          </Button>
        </div>
      </section>

      {/* Deal Digital Twin Cards */}
      {twins.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              No Deal Digital Twins Available Yet
            </CardTitle>
            <CardDescription>
              The database schema is online and ready. Promote a public deal now or run a 60-second
              Red-Team Screen to populate your monitored portfolio.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => setModalOpen(true)}>
              <Plus className="h-4 w-4" />
              Promote Public Deal
            </Button>
            <Link
              href="/screen"
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              Open Red-Team Screener
            </Link>
          </CardContent>
        </Card>
      ) : filteredTwins.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              No {selectedAssetClass} Twins Currently Tracked
            </CardTitle>
            <CardDescription>
              Clear the filter or promote a new {selectedAssetClass} deal using public filings.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSelectedAssetClass("ALL")}
            >
              Show All Asset Classes
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredTwins.map((twin) => {
            const breachedCount = twin.breached_count ?? 0;
            return (
              <Link key={twin.id} href={`/twins/${twin.slug}`} className="group block">
                <Card
                  className={cn(
                    "h-full transition-colors group-hover:border-zinc-400",
                    breachedCount > 0 && "border-red-200/80",
                  )}
                >
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="secondary">{twin.asset_class}</Badge>
                      {breachedCount > 0 ? (
                        <Badge variant="destructive">{breachedCount} Breached</Badge>
                      ) : (
                        <Badge variant="success">Monitoring</Badge>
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
                    <div className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted-foreground tabular-nums">
                      <span>{twin.hypothesis_count ?? 0} Hypotheses</span>
                      <span>{twin.event_count ?? 0} Signals</span>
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
