import { PrintBriefButton } from "@/components/briefs/print-brief-button";
import { AgentProse } from "@/components/ui/agent-prose";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ApiSchemas, createServerApiClient } from "@/lib/api/client";
import {
  cleanCitationExcerpt,
  formatSourceDomain,
  looksLikeRawScrapeDump,
  stripMarkdown,
} from "@/lib/text-format";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

type BriefLoadResult =
  | { ok: true; data: ApiSchemas["PermalinkBriefResponse"] }
  | { ok: false; notFound: true }
  | { ok: false; notFound: false; errorMessage: string };

async function loadBrief(briefId: string): Promise<BriefLoadResult> {
  try {
    const client = createServerApiClient();
    const { data, error, response } = await client.GET("/api/briefs/{brief_id}", {
      params: { path: { brief_id: briefId } },
    });
    if (response.status === 404) {
      return { ok: false, notFound: true };
    }
    if (error || !data) {
      return {
        ok: false,
        notFound: false,
        errorMessage: "Shadowbook API returned an error while assembling this executive brief.",
      };
    }
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      notFound: false,
      errorMessage: "Shadowbook API is currently unreachable.",
    };
  }
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

function formatPercent(prob: number): string {
  return `${(prob * 100).toFixed(1)}%`;
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function hypothesisBadgeVariant(
  status: string,
): "destructive" | "warning" | "success" | "secondary" {
  const normalized = status.toLowerCase();
  if (normalized === "breached") return "destructive";
  if (normalized === "watch") return "warning";
  if (normalized === "monitoring" || normalized === "validated") return "success";
  return "secondary";
}

function severityBadgeVariant(
  severity: string,
): "destructive" | "warning" | "secondary" | "outline" {
  const normalized = severity.toLowerCase();
  if (normalized === "critical" || normalized === "high") return "destructive";
  if (normalized === "alert" || normalized === "medium") return "warning";
  if (normalized === "info") return "outline";
  return "secondary";
}

function severityAccentClass(severity: string): string {
  const normalized = severity.toLowerCase();
  if (normalized === "critical" || normalized === "alert" || normalized === "high") {
    return "border-l-2 border-l-red-500";
  }
  if (normalized === "warning" || normalized === "medium" || normalized === "watch") {
    return "border-l-2 border-l-amber-500";
  }
  if (normalized === "info" || normalized === "low") {
    return "border-l-2 border-l-zinc-300";
  }
  return "border-l-2 border-l-border";
}

/**
 * Legacy `Event.summary` rows can hold raw PDF/OCR scrape dumps. Collapse those into clean
 * copy before rendering; genuine markdown agent output is passed through untouched.
 */
function sanitizeAgentText(text: string | null | undefined): string {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return "";
  return looksLikeRawScrapeDump(trimmed) ? cleanCitationExcerpt(trimmed) : trimmed;
}

function citationLabel(title: string, url: string | null | undefined): string {
  const label = stripMarkdown(title ?? "");
  if (label) return label;
  return url ? formatSourceDomain(url) : "Public source";
}

export default async function PermalinkBriefPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const result = await loadBrief(id);

  if (!result.ok && result.notFound) {
    notFound();
  }

  if (!result.ok) {
    return (
      <div className="mx-auto max-w-5xl space-y-5">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Showcase Twins
        </Link>
        <Card className="border-amber-200 bg-amber-50/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-amber-900">
              <AlertTriangle className="h-4 w-4" />
              Unable to Load Executive Brief
            </CardTitle>
            <CardDescription className="text-amber-800">{result.errorMessage}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href={`/briefs/${encodeURIComponent(id)}`}
              className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-accent"
            >
              Retry
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const brief = result.data;
  const hypotheses = brief.hypotheses ?? [];
  const keyEvents = brief.key_events ?? [];
  const highlights = brief.executive_highlights ?? [];
  // Highlights are stored as plain strings and can legitimately repeat; attach an occurrence
  // suffix so React keys stay unique without relying on array indices.
  const highlightRows = highlights.reduce<{ line: string; key: string }[]>((rows, line) => {
    const occurrence = rows.filter((row) => row.line === line).length;
    rows.push({ line, key: occurrence === 0 ? line : `${line}::${occurrence}` });
    return rows;
  }, []);
  const thesisSummary = sanitizeAgentText(brief.thesis_summary);
  const sourceUrls = (brief.public_source_urls ?? [])
    .map((url) => url.trim())
    .filter(isSafeHttpUrl);
  const activeBreaches = hypotheses.filter((hyp) => hyp.status.toLowerCase() === "breached").length;

  return (
    <article className="mx-auto max-w-5xl space-y-5">
      {/* Screen-Only Action Bar */}
      <div className="no-print flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={brief.twin_slug ? `/twins/${encodeURIComponent(brief.twin_slug)}` : "/"}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {brief.twin_slug ? "Back to Deal Digital Twin" : "All Showcase Twins"}
          </Link>
          <span className="h-4 w-px bg-border" aria-hidden="true" />
          <Badge variant="outline">
            {brief.resolved_kind === "event" ? "Event Alert Brief" : "Deal Twin Brief"}
          </Badge>
        </div>

        <PrintBriefButton briefId={brief.brief_id} />
      </div>

      {/* Institutional Masthead */}
      <header className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-foreground" />
            <span className="font-mono text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
              Shadowbook · 100% Public-Data Executive Brief
            </span>
          </div>
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            Generated {formatDateTime(brief.generated_at)}
          </span>
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{brief.asset_class}</Badge>
            <Badge variant="outline">{brief.status}</Badge>
            <span className="text-xs text-muted-foreground">
              {brief.market}
              {brief.submarket ? ` · ${brief.submarket}` : ""}
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{brief.title}</h1>
          <p className="text-sm text-muted-foreground">{brief.subtitle}</p>
        </div>

        <dl className="grid grid-cols-2 gap-4 border-t border-border pt-4 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-muted-foreground">Active Breaches</dt>
            <dd
              className={`mt-0.5 font-semibold tabular-nums ${
                activeBreaches > 0 ? "text-destructive" : "text-foreground"
              }`}
            >
              {activeBreaches}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Tracked Hypotheses</dt>
            <dd className="mt-0.5 font-medium text-foreground tabular-nums">{hypotheses.length}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Key Events</dt>
            <dd className="mt-0.5 font-medium text-foreground tabular-nums">{keyEvents.length}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Verified Public Sources</dt>
            <dd className="mt-0.5 font-medium text-foreground tabular-nums">{sourceUrls.length}</dd>
          </div>
        </dl>
      </header>

      {/* Thesis Summary & Executive Highlights */}
      <section className="rounded-lg border border-border bg-card p-4 sm:p-6">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Underwriting Thesis &amp; Executive Highlights
        </h2>
        {thesisSummary ? (
          <AgentProse content={thesisSummary} maxMeasure className="mt-3" />
        ) : (
          <p className="mt-3 text-sm leading-relaxed text-foreground">
            No thesis summary recorded for this brief.
          </p>
        )}

        {highlightRows.length > 0 ? (
          <ul className="mt-4 space-y-2 border-t border-border pt-4 text-sm text-foreground">
            {highlightRows.map((row) => (
              <li key={row.key} className="flex items-start gap-2.5">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-900" />
                <span>{row.line}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {/* Underwriting Hypotheses Table */}
      <section className="rounded-lg border border-border bg-card p-4 sm:p-6">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              Underwriting Hypotheses &amp; Breach Thresholds
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Current calibrated probabilities evaluated against underwriting breach levels.
            </p>
          </div>
        </div>

        {hypotheses.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No underwriting hypotheses are attached to this brief.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="pb-2 pr-3 font-medium">Hypothesis</th>
                  <th className="pb-2 pr-3 font-medium">Category</th>
                  <th className="pb-2 pr-3 text-right font-medium">Current Prob</th>
                  <th className="pb-2 pr-3 text-right font-medium">Breach Threshold</th>
                  <th className="pb-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {hypotheses.map((hyp) => (
                  <tr key={hyp.id} className="break-inside-avoid align-top">
                    <td className="py-3 pr-3">
                      <p className="font-medium text-foreground">{hyp.title}</p>
                      {hyp.evidence_summary?.trim() ? (
                        <AgentProse
                          content={hyp.evidence_summary}
                          size="xs"
                          className="mt-1 text-muted-foreground"
                        />
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap py-3 pr-3 uppercase text-muted-foreground">
                      {hyp.category}
                    </td>
                    <td className="whitespace-nowrap py-3 pr-3 text-right font-semibold tabular-nums">
                      {formatPercent(hyp.current_prob)}
                    </td>
                    <td className="whitespace-nowrap py-3 pr-3 text-right text-muted-foreground tabular-nums">
                      {hyp.direction === "above" ? "≥" : "≤"} {formatPercent(hyp.breach_threshold)}
                    </td>
                    <td className="whitespace-nowrap py-3">
                      <Badge variant={hypothesisBadgeVariant(hyp.status)}>{hyp.status}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Cited Key Events */}
      <section className="rounded-lg border border-border bg-card p-4 sm:p-6">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Key Market Signals &amp; Public Citations
        </h2>

        {keyEvents.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">
            No market events recorded for this brief yet.
          </p>
        ) : (
          <div className="mt-4 space-y-4">
            {keyEvents.map((ev) => {
              const citations = ev.citations ?? [];
              const eventSummary = sanitizeAgentText(ev.summary);
              return (
                <div
                  key={ev.id}
                  className={`break-inside-avoid rounded-md border border-border bg-muted/15 p-4 ${severityAccentClass(ev.severity)}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={severityBadgeVariant(ev.severity)}>{ev.severity}</Badge>
                      <span className="font-mono text-[11px] uppercase text-muted-foreground">
                        {ev.source}
                      </span>
                    </div>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {formatDateTime(ev.occurred_at)}
                    </span>
                  </div>

                  <h3 className="mt-2 text-sm font-semibold text-foreground">{ev.title}</h3>
                  {eventSummary ? (
                    <AgentProse
                      content={eventSummary}
                      size="xs"
                      className="mt-1 text-muted-foreground"
                    />
                  ) : null}

                  {citations.length > 0 ? (
                    <details data-print-open className="group mt-3 border-t border-border pt-2.5">
                      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[11px] font-medium text-muted-foreground hover:text-foreground">
                        <ChevronRight
                          className="h-3.5 w-3.5 transition-transform group-open:rotate-90"
                          aria-hidden="true"
                        />
                        {citations.length} cited {citations.length === 1 ? "source" : "sources"}
                      </summary>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {citations.map((cit, idx) =>
                          isSafeHttpUrl(cit.url) ? (
                            <a
                              key={`${ev.id}-cit-${idx}`}
                              href={cit.url.trim()}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={`${citationLabel(cit.title, cit.url)} — ${cit.url.trim()}`}
                              className="inline-flex max-w-[260px] items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent sm:max-w-[340px]"
                            >
                              <span className="truncate">{citationLabel(cit.title, cit.url)}</span>
                              <span className="shrink-0 font-mono text-[10px] font-normal text-muted-foreground">
                                {formatSourceDomain(cit.url)}
                              </span>
                              <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
                            </a>
                          ) : (
                            <span
                              key={`${ev.id}-cit-${idx}`}
                              className="inline-flex max-w-[260px] items-center rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground sm:max-w-[340px]"
                            >
                              <span className="truncate">{citationLabel(cit.title, cit.url)}</span>
                            </span>
                          ),
                        )}
                      </div>
                    </details>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Public-Data Provenance Footer */}
      <footer className="rounded-lg border border-border bg-muted/25 p-4 text-xs sm:p-6">
        <div className="flex items-center gap-2 font-semibold text-foreground">
          <ShieldCheck className="h-4 w-4 text-emerald-700" />
          <span>Public-Data Provenance &amp; Disclosure</span>
        </div>
        <p className="mt-1.5 text-muted-foreground">{brief.disclaimer}</p>

        {sourceUrls.length > 0 ? (
          <div className="mt-3 border-t border-border pt-3">
            {sourceUrls.length > 3 ? (
              <details data-print-open className="group">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-foreground">
                  <ChevronRight
                    className="h-3.5 w-3.5 text-muted-foreground transition-transform group-open:rotate-90"
                    aria-hidden="true"
                  />
                  Verified Public Source URLs ({sourceUrls.length})
                </summary>
                <ul className="mt-2 space-y-1">
                  {sourceUrls.map((url) => (
                    <li
                      key={url}
                      className="truncate font-mono text-[11px] print:whitespace-normal print:break-all"
                    >
                      <a
                        href={url}
                        title={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline print:whitespace-normal print:break-all"
                      >
                        {url}
                      </a>
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              <>
                <p className="font-medium text-foreground">
                  Verified Public Source URLs ({sourceUrls.length})
                </p>
                <ul className="mt-1.5 space-y-1">
                  {sourceUrls.map((url) => (
                    <li
                      key={url}
                      className="truncate font-mono text-[11px] print:whitespace-normal print:break-all"
                    >
                      <a
                        href={url}
                        title={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline print:whitespace-normal print:break-all"
                      >
                        {url}
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : null}
      </footer>
    </article>
  );
}
