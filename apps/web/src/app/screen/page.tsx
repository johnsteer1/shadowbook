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
      params: { query: { limit: 8 } },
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

export default async function ScreenerPage() {
  const initialRecent = await loadInitialRecentScreens();

  return (
    <div className="space-y-6">
      <div className="space-y-1.5 border-b border-border pb-5">
        <Badge variant="outline">Public Red-Team Screener</Badge>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          60-Second Public Deal Screener
        </h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Stream live public-web red-team underwriting grounded exclusively in municipal permits,
          SEC disclosures, zoning records, and public REIT filings.
        </p>
      </div>

      <ScreenerWorkspace initialRecent={initialRecent} />
    </div>
  );
}
