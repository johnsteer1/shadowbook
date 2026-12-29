import { HomeOrientationStrip } from "@/components/home-orientation-strip";
import { type TwinSortMode, TwinsGalleryClient } from "@/components/twins/twins-gallery-client";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ApiSchemas, createServerApiClient } from "@/lib/api/client";
import { AlertTriangle, BookOpen, ShieldAlert } from "lucide-react";
import Link from "next/link";

export const dynamic = "force-dynamic";

type TwinsLoadResult =
  | { ok: true; items: ApiSchemas["TwinSummary"][] }
  | { ok: false; errorMessage: string };

async function loadTwins(): Promise<TwinsLoadResult> {
  try {
    const client = createServerApiClient();
    const { data, error } = await client.GET("/api/twins");
    if (error || !data) {
      return { ok: false, errorMessage: "Shadowbook API returned an error while loading twins." };
    }
    return { ok: true, items: data.items };
  } catch {
    return { ok: false, errorMessage: "Shadowbook API is currently unreachable." };
  }
}

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ asset?: string | string[]; sort?: string | string[] }>;
}) {
  const [result, resolvedSearchParams] = await Promise.all([loadTwins(), searchParams]);

  const rawAsset = resolvedSearchParams.asset;
  const rawSort = resolvedSearchParams.sort;
  const initialAssetClass =
    typeof rawAsset === "string" && rawAsset.trim() ? rawAsset.trim() : "ALL";
  const initialSort: TwinSortMode = rawSort === "updated" ? "updated" : "risk";

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">Deal Digital Twins</h1>
            <Badge variant="outline">Always-On Public Data</Badge>
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Monitored CRE underwriting theses built purely from public filings, permits, and market
            feeds.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Link
            href="/guide"
            className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-border bg-background px-3.5 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BookOpen className="h-4 w-4" />
            How It Works
          </Link>
          <Link
            href="/screen"
            className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ShieldAlert className="h-4 w-4" />
            60s Red-Team Screen
          </Link>
        </div>
      </section>

      {!result.ok ? (
        <Card className="border-amber-200 bg-amber-50/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-amber-900">
              <AlertTriangle className="h-4 w-4" />
              Unable to Load Deal Digital Twins
            </CardTitle>
            <CardDescription className="text-amber-800">{result.errorMessage}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/"
              className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Retry
            </Link>
          </CardContent>
        </Card>
      ) : (
        <>
          <HomeOrientationStrip
            featuredTwinSlug={result.items.length > 0 ? result.items[0].slug : null}
            featuredTwinName={result.items.length > 0 ? result.items[0].name : null}
          />
          <TwinsGalleryClient
            initialTwins={result.items}
            initialAssetClass={initialAssetClass}
            initialSort={initialSort}
          />
        </>
      )}
    </div>
  );
}
