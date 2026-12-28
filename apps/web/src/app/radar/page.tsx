import { RadarDashboard } from "@/components/radar/radar-dashboard";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ApiSchemas, createServerApiClient } from "@/lib/api/client";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";

export const dynamic = "force-dynamic";

const ALLOWED_DAYS = [30, 90, 180, 365] as const;
const DEFAULT_DAYS = 90;
const ALLOWED_SIGNALS = [
  "permits",
  "zoning",
  "sec_filings",
  "hiring_velocity",
  "cmbs_distress",
] as const;

type SignalType = ApiSchemas["RadarSignalSummary"]["signal_type"];
type ChartMode = "delta_pct" | "metric_value";

type RadarLoadResult =
  | { ok: true; data: ApiSchemas["RadarResponse"] }
  | { ok: false; errorMessage: string };

function firstParam(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function parseDays(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return (ALLOWED_DAYS as readonly number[]).includes(parsed) ? parsed : DEFAULT_DAYS;
}

function parseSignal(raw: string | undefined): SignalType | null {
  if (!raw) return null;
  return (ALLOWED_SIGNALS as readonly string[]).includes(raw) ? (raw as SignalType) : null;
}

function parseChartMode(raw: string | undefined): ChartMode {
  return raw === "metric_value" ? "metric_value" : "delta_pct";
}

async function loadRadar(params: {
  days: number;
  market: string;
  signal: SignalType | null;
}): Promise<RadarLoadResult> {
  try {
    const client = createServerApiClient();
    const { data, error } = await client.GET("/api/radar", {
      params: {
        query: {
          days: params.days,
          market: params.market || undefined,
          signal_type: params.signal ?? undefined,
        },
      },
    });
    if (error || !data) {
      return {
        ok: false,
        errorMessage: "Shadowbook API returned an error while loading alt-data radar signals.",
      };
    }
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      errorMessage: "Shadowbook API is currently unreachable.",
    };
  }
}

export default async function RadarPage({
  searchParams,
}: {
  searchParams: Promise<{
    days?: string | string[];
    market?: string | string[];
    signal?: string | string[];
    mode?: string | string[];
  }>;
}) {
  const resolved = await searchParams;
  const days = parseDays(firstParam(resolved.days));
  const market = (firstParam(resolved.market) ?? "").trim();
  const signal = parseSignal(firstParam(resolved.signal));
  const chartMode = parseChartMode(firstParam(resolved.mode));

  const result = await loadRadar({ days, market, signal });

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-1.5 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="shrink-0 whitespace-nowrap">
              Alt-Data Radar
            </Badge>
            <span className="text-xs text-muted-foreground">
              Permits · Zoning · SEC Filings · Hiring · CMBS
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Compounding Public Alt-Data Radar
          </h1>
        </div>
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground sm:text-right">
          Five compounding public signal tracks across municipal permits, zoning dockets, REIT SEC
          filings, operator hiring velocity, and CMBS special servicing.
        </p>
      </div>

      {!result.ok ? (
        <Card className="border-amber-200 bg-amber-50/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-amber-900">
              <AlertTriangle className="h-4 w-4" />
              Unable to Load Alt-Data Radar
            </CardTitle>
            <CardDescription className="text-amber-800">{result.errorMessage}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/radar"
              className="inline-flex h-9 items-center rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            >
              Retry
            </Link>
          </CardContent>
        </Card>
      ) : (
        <RadarDashboard
          initialData={result.data}
          initialDays={days}
          initialMarket={market}
          initialSignal={signal}
          initialChartMode={chartMode}
        />
      )}
    </div>
  );
}
