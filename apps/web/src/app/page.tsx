import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ApiSchemas, createServerApiClient } from "@/lib/api/client";
import { ArrowUpRight, Building2, ShieldAlert } from "lucide-react";
import Link from "next/link";

export const dynamic = "force-dynamic";

async function loadTwins(): Promise<ApiSchemas["TwinSummary"][]> {
  try {
    const client = createServerApiClient();
    const { data } = await client.GET("/api/twins");
    return data?.items ?? [];
  } catch {
    return [];
  }
}

export default async function HomePage() {
  const twins = await loadTwins();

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

      {twins.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              No Deal Digital Twins Seeded Yet
            </CardTitle>
            <CardDescription>
              Run{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                seed_showcase.py
              </code>{" "}
              or screen a public real estate deal to create your first Deal Digital Twin.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {twins.map((twin) => (
            <Link key={twin.id} href={`/twins/${twin.slug}`} className="group block">
              <Card className="h-full transition-colors group-hover:border-zinc-400">
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="secondary">{twin.asset_class}</Badge>
                    {twin.breached_count > 0 ? (
                      <Badge variant="destructive">{twin.breached_count} Breached</Badge>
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
                    <span>{twin.hypothesis_count} Hypotheses</span>
                    <span>{twin.event_count} Signals</span>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
