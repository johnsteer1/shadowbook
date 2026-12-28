import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { createServerApiClient } from "@/lib/api/client";
import Link from "next/link";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function TwinDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const client = createServerApiClient();
  const { data: twin } = await client.GET("/api/twins/{slug}", {
    params: { path: { slug } },
  });

  if (!twin) {
    notFound();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 border-b border-border pb-5">
        <div className="flex items-center gap-2">
          <Link href="/" className="text-xs text-muted-foreground hover:text-foreground">
            &larr; All Twins
          </Link>
          <Badge variant="secondary">{twin.asset_class}</Badge>
          <Badge variant="outline">{twin.status}</Badge>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">{twin.name}</h1>
        <p className="text-sm text-muted-foreground">
          {twin.market}
          {twin.submarket ? ` · ${twin.submarket}` : ""}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Public Thesis Summary</CardTitle>
          <CardDescription>{twin.thesis_summary}</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          {(twin.hypotheses ?? []).length} tracked hypotheses · {(twin.monitors ?? []).length}{" "}
          active monitors · {(twin.events ?? []).length} signals recorded.
        </CardContent>
      </Card>
    </div>
  );
}
