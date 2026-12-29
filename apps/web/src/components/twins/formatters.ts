export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

interface PublicCitationItem {
  url: string;
  title: string;
  excerpt: string;
}

/** Normalizes untyped `citations` JSON blobs into safe, renderable public citations. */
export function parsePublicCitations(
  rawList: Record<string, unknown>[] | undefined,
): PublicCitationItem[] {
  if (!rawList || rawList.length === 0) return [];
  const parsed: PublicCitationItem[] = [];
  for (const item of rawList) {
    const rawUrl = typeof item.url === "string" ? item.url : null;
    const validUrl = safeExternalUrl(rawUrl);
    if (!validUrl) continue;
    const title =
      typeof item.title === "string" && item.title.trim() ? item.title.trim() : validUrl;
    const excerpt = typeof item.excerpt === "string" ? item.excerpt.trim() : "";
    parsed.push({ url: validUrl, title, excerpt });
  }
  return parsed;
}

export function formatPercent(probability: number): string {
  const clamped = Math.max(0, Math.min(1, probability));
  return `${Math.round(clamped * 100)}%`;
}

export function formatSignedDelta(delta: number): string {
  const pct = delta * 100;
  if (Math.abs(pct) < 0.05) {
    return "0.0%";
  }
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(date);
}

export function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function severityBadgeVariant(
  severity: string,
): "destructive" | "warning" | "secondary" | "outline" {
  switch (severity.toLowerCase()) {
    case "critical":
    case "alert":
      return "destructive";
    case "watch":
      return "warning";
    case "info":
      return "secondary";
    default:
      return "outline";
  }
}
