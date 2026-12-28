import { TwinsGalleryClient } from "@/components/twins/twins-gallery-client";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ApiSchemas, createServerApiClient } from "@/lib/api/client";
import { AlertTriangle, ShieldAlert } from "lucide-react";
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

export default async function HomePage() {
  const result = await loadTwins();

  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1.5">
          <Badge variant="outline">Always-On Public-Data Intelligence</Badge>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Deal Digital Twins</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Continuously monitored commercial real estate underwriting theses built exclusively from
            public municipal filings, SEC disclosures, permits, and market feeds.
          </p>
        </div>

        <Link
          href="/screen"
          className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-zinc-800"
        >
          <ShieldAlert className="h-4 w-4" />
          60s Red-Team Screen
        </Link>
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
              className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent"
            >
              Retry
            </Link>
          </CardContent>
        </Card>
      ) : (
        <TwinsGalleryClient initialTwins={result.items} />
      )}
    </div>
  );
}
