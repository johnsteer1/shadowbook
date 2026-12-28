import { EvalsConsole } from "@/components/evals/evals-console";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ApiSchemas, createServerApiClient } from "@/lib/api/client";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";

export const dynamic = "force-dynamic";

const ALLOWED_DAYS = [7, 30, 90] as const;
const DEFAULT_DAYS = 30;

type EvalsLoadResult =
  | { ok: true; data: ApiSchemas["EvalsSummaryResponse"] }
  | { ok: false; errorMessage: string };

function firstParam(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function parseDays(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return (ALLOWED_DAYS as readonly number[]).includes(parsed) ? parsed : DEFAULT_DAYS;
}

async function loadEvalsSummary(days: number): Promise<EvalsLoadResult> {
  try {
    const client = createServerApiClient();
    const { data, error } = await client.GET("/api/evals/summary", {
      params: { query: { days } },
    });
    if (error || !data) {
      return {
        ok: false,
        errorMessage: "Shadowbook API returned an error while loading unit economics metrics.",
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

export default async function EvalsPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string | string[] }>;
}) {
  const resolved = await searchParams;
  const days = parseDays(firstParam(resolved.days));
  const result = await loadEvalsSummary(days);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-1.5 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="shrink-0 whitespace-nowrap">
              Unit Economics &amp; Calibration
            </Badge>
            <span className="text-xs text-muted-foreground">
              Parallel API · OpenRouter · Agent telemetry
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Live Unit Economics &amp; Eval Console
          </h1>
        </div>
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground sm:text-right">
          Real-time Parallel API and OpenRouter spend accounting, daily cap utilization, agent
          execution telemetry, and human signal-to-noise calibration.
        </p>
      </div>

      {!result.ok ? (
        <Card className="border-amber-200 bg-amber-50/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-amber-900">
              <AlertTriangle className="h-4 w-4" />
              Unable to Load Unit Economics Console
            </CardTitle>
            <CardDescription className="text-amber-800">{result.errorMessage}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/evals"
              className="inline-flex h-9 items-center rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            >
              Retry
            </Link>
          </CardContent>
        </Card>
      ) : (
        <EvalsConsole initialData={result.data} initialDays={days} />
      )}
    </div>
  );
}
