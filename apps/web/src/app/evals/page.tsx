import { EvalsConsole } from "@/components/evals/evals-console";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ApiSchemas, createServerApiClient } from "@/lib/api/client";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";

export const dynamic = "force-dynamic";

type EvalsLoadResult =
  | { ok: true; data: ApiSchemas["EvalsSummaryResponse"] }
  | { ok: false; errorMessage: string };

async function loadEvalsSummary(): Promise<EvalsLoadResult> {
  try {
    const client = createServerApiClient();
    const { data, error } = await client.GET("/api/evals/summary", {
      params: { query: { days: 30 } },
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

export default async function EvalsPage() {
  const result = await loadEvalsSummary();

  return (
    <div className="space-y-6">
      <section className="space-y-1.5 border-b border-border pb-5">
        <Badge variant="outline">Unit Economics &amp; Calibration</Badge>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          Live Unit Economics &amp; Eval Console
        </h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Real-time Parallel API and OpenRouter spend accounting, daily spend cap utilization,
          Pydantic AI agent execution telemetry, and human signal-to-noise calibration.
        </p>
      </section>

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
              className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent"
            >
              Retry
            </Link>
          </CardContent>
        </Card>
      ) : (
        <EvalsConsole initialData={result.data} />
      )}
    </div>
  );
}
