export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  return null;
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
