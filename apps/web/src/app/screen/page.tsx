import {
  type InitialRecentScreensResult,
  ScreenerWorkspace,
} from "@/components/screener-workspace";
import { Badge } from "@/components/ui/badge";
import { createServerApiClient } from "@/lib/api/client";

export const dynamic = "force-dynamic";

async function loadInitialRecentScreens(): Promise<InitialRecentScreensResult> {
  try {
    const client = createServerApiClient();
    const { data, error } = await client.GET("/api/screen/recent", {
      params: { query: { limit: 25 } },
    });
    if (error || !data) {
      return {
        ok: false,
        errorMessage: "Shadowbook API returned an error while loading recent public screens.",
      };
    }
    return { ok: true, items: data.items };
  } catch {
    return { ok: false, errorMessage: "Shadowbook API is currently unreachable." };
  }
}

export default async function ScreenerPage({
  searchParams,
}: {
  searchParams: Promise<{ run?: string | string[] }>;
}) {
  const [initialRecent, resolvedSearchParams] = await Promise.all([
    loadInitialRecentScreens(),
    searchParams,
  ]);
  const rawRun = resolvedSearchParams.run;
  const initialRunId = typeof rawRun === "string" && rawRun.trim() ? rawRun.trim() : null;

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* Ultra-compact single-row header so the screener workspace sits above the fold */}
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border pb-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <h1 className="text-lg font-semibold leading-tight tracking-tight sm:text-xl">
            60-Second Public Deal Screener
          </h1>
          <Badge
            variant="outline"
            className="shrink-0 whitespace-nowrap font-mono text-[10px] uppercase"
          >
            Public Red-Team Screener
          </Badge>
        </div>
        <p className="text-[11px] leading-snug text-muted-foreground sm:text-right sm:text-xs">
          Permits · SEC filings · Zoning · Public REITs — stream live public-web red-teaming or
          inspect archived runs.
        </p>
      </header>

      <ScreenerWorkspace initialRecent={initialRecent} initialRunId={initialRunId} />
    </div>
  );
}
