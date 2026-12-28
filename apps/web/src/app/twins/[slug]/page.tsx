import { TwinWorkspaceClient } from "@/components/twins/twin-workspace-client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ApiSchemas, createServerApiClient } from "@/lib/api/client";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

type TwinLoadResult =
  | { status: "ok"; twin: ApiSchemas["TwinDetailResponse"] }
  | { status: "not_found" }
  | { status: "error"; errorMessage: string };

async function loadTwin(slug: string): Promise<TwinLoadResult> {
  try {
    const client = createServerApiClient();
    const { data, error, response } = await client.GET("/api/twins/{slug}", {
      params: { path: { slug } },
    });
    if (response.status === 404) {
      return { status: "not_found" };
    }
    if (error || !data) {
      return {
        status: "error",
        errorMessage: `Shadowbook API returned HTTP ${response.status} while loading this Deal Digital Twin.`,
      };
    }
    return { status: "ok", twin: data };
  } catch {
    return {
      status: "error",
      errorMessage: "Shadowbook API is currently unreachable.",
    };
  }
}

export default async function TwinDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const result = await loadTwin(slug);

  if (result.status === "not_found") {
    notFound();
  }

  if (result.status === "error") {
    return (
      <div className="space-y-6">
        <Link
          href="/"
          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          All Twins
        </Link>

        <Card className="border-amber-200 bg-amber-50/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-amber-900">
              <AlertTriangle className="h-4 w-4" />
              Unable to Load Deal Digital Twin
            </CardTitle>
            <CardDescription className="text-amber-800">{result.errorMessage}</CardDescription>
          </CardHeader>
          <CardContent className="flex items-center gap-2">
            <Link
              href={`/twins/${slug}`}
              className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent"
            >
              Retry
            </Link>
            <Link
              href="/"
              className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent"
            >
              Return to Showcase
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return <TwinWorkspaceClient initialTwin={result.twin} />;
}
