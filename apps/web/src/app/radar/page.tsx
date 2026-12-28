import { RadarDashboard } from "@/components/radar/radar-dashboard";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ApiSchemas, createServerApiClient } from "@/lib/api/client";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";

export const dynamic = "force-dynamic";

type RadarLoadResult =
  | { ok: true; data: ApiSchemas["RadarResponse"] }
  | { ok: false; errorMessage: string };

async function loadRadar(): Promise<RadarLoadResult> {
  try {
    const client = createServerApiClient();
    const { data, error } = await client.GET("/api/radar", {
      params: { query: { days: 90 } },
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

export default async function RadarPage() {
  const result = await loadRadar();

  return (
    <div className="space-y-6">
      <section className="space-y-1.5 border-b border-border pb-5">
        <Badge variant="outline">Alt-Data Radar</Badge>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          Compounding Public Alt-Data Radar
        </h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Five compounding public signal tracks across municipal building permits, zoning dockets,
          REIT SEC filings, operator hiring velocity, and CMBS special servicing indicators.
        </p>
      </section>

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
              className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent"
            >
              Retry
            </Link>
          </CardContent>
        </Card>
      ) : (
        <RadarDashboard initialData={result.data} />
      )}
    </div>
  );
}
