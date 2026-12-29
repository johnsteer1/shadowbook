/**
 * Shared agent-output text formatting utilities.
 *
 * Parallel web-search excerpts and legacy `Event.summary` rows are frequently
 * markdown-flavoured PDF/HTML scrape dumps (escaped punctuation, repeated bold
 * tickers, `###` headings, pipe-joined chunks). These helpers turn that noise
 * into clean, scannable institutional copy for the UI.
 */

const INLINE_LINK_RE = /!?\[([^\]]*)\]\((?:[^\s()]|\([^\s()]*\))*\)/g;
const HEADING_RE = /^\s{0,3}#{1,6}\s*/gm;
const LIST_PREFIX_RE = /^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+/gm;
const BLOCKQUOTE_PREFIX_RE = /^\s{0,3}>\s?/gm;
const CODE_FENCE_RE = /```[\s\S]*?```/g;
const ESCAPED_PUNCTUATION_RE = /\\([.+*_`#>|~-])/g;
const TABLE_RULE_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/gm;
const NUMBERED_CLAUSE_RE = /\((\d{1,2})\)\s+/g;
const MARKDOWN_BLOCK_HINT_RE = /(^|\n)\s{0,3}(?:#{1,6}\s|[-*+]\s|\d{1,3}[.)]\s|>|\|)/;
const MARKDOWN_INLINE_HINT_RE = /\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`/;

function unescapeScrapePunctuation(text: string): string {
  return text.replace(ESCAPED_PUNCTUATION_RE, "$1");
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Splits pipe-joined scrape chunks, drops empty/duplicate fragments, rejoins cleanly. */
function collapsePipeSegments(text: string): string {
  if (!text.includes("|")) return text;
  const seen = new Set<string>();
  const segments: string[] = [];
  for (const rawSegment of text.split("|")) {
    const segment = collapseWhitespace(rawSegment);
    if (segment.length < 2) continue;
    if (/^[-:\s]+$/.test(segment)) continue;
    const key = segment.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    segments.push(segment);
  }
  if (segments.length === 0) return collapseWhitespace(text.replace(/\|/g, " "));
  return segments.join(" · ");
}

/**
 * Cleans raw Parallel/PDF scrape noise so citation excerpts read like institutional copy:
 * inline links collapse to their label, markdown headings/bold markers are stripped,
 * escaped punctuation (`35\.5%`) is unescaped, and whitespace/pipe dumps are collapsed.
 */
export function cleanCitationExcerpt(raw: string): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n?/g, "\n");
  text = text.replace(CODE_FENCE_RE, " ");
  text = text.replace(INLINE_LINK_RE, "$1");
  text = text.replace(/`([^`]*)`/g, "$1");
  text = text.replace(HEADING_RE, "");
  text = text.replace(BLOCKQUOTE_PREFIX_RE, "");
  text = text.replace(LIST_PREFIX_RE, "");
  text = text.replace(/\*\*|__/g, "");
  text = unescapeScrapePunctuation(text);
  text = collapsePipeSegments(text);
  return collapseWhitespace(text);
}

/**
 * Produces a clean plain-text preview (for compact 1–2 line card previews).
 */
export function stripMarkdown(raw: string): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n?/g, "\n");
  text = text.replace(CODE_FENCE_RE, " ");
  text = text.replace(INLINE_LINK_RE, "$1");
  text = text.replace(HEADING_RE, "");
  text = text.replace(BLOCKQUOTE_PREFIX_RE, "");
  text = text.replace(LIST_PREFIX_RE, "");
  text = text.replace(TABLE_RULE_RE, " ");
  text = text.replace(/<[^>\n]{1,200}>/g, " ");
  text = text.replace(/\*\*|__|~~/g, "");
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1$2");
  text = text.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/g, "$1$2");
  text = text.replace(/`/g, "");
  text = unescapeScrapePunctuation(text);
  return collapseWhitespace(text.replace(/\|/g, " "));
}

/**
 * Extracts a clean host label without `www.` (e.g. `esd.ny.gov`, `therealdeal.com`).
 * Falls back to a lenient host parse (scheme-less URLs) and finally to the raw label.
 */
export function formatSourceDomain(url: string): string {
  const trimmed = (url ?? "").trim();
  if (!trimmed) return "source";
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    if (host) return host;
  } catch {
    // Not an absolute URL — fall through to lenient host extraction.
  }
  const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^\/\//, "");
  const host = (withoutScheme.split(/[/?#]/)[0] ?? "").replace(/^www\./i, "").toLowerCase();
  if (host.includes(".")) return host;
  return trimmed.replace(/^www\./i, "");
}

/**
 * Detects legacy DB `Event.summary` rows that contain raw PDF/OCR scrape dumps so the UI
 * can sanitize/collapse them instead of rendering OCR garbage.
 */
export function looksLikeRawScrapeDump(text: string): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;

  // Escaped decimal numbers from PDF/OCR pipelines, e.g. "35\.5%".
  if (/\d+\\\.\d+/.test(trimmed)) return true;

  // Repeated escaped punctuation, e.g. "\-", "\+", "\*".
  const escapeMatches = trimmed.match(/\\([-.+*])/g);
  if (escapeMatches && escapeMatches.length >= 3) return true;

  // Deep markdown headings leaking raw scrape structure ("### ").
  if (/(^|\n)\s{0,3}#{3,6}\s/.test(trimmed)) return true;

  // Repeated bolded tickers/entities, e.g. "**NEWMARK** ... **NEWMARK**".
  const boldTokens = trimmed.match(/\*\*[^*\n]{1,80}\*\*/g) ?? [];
  if (boldTokens.length >= 2) {
    const normalized = boldTokens.map((token) => token.toLowerCase());
    if (new Set(normalized).size < normalized.length) return true;
    const shoutyTokens = boldTokens.filter((token) => {
      const inner = token.slice(2, -2).replace(/[^A-Za-z]/g, "");
      return inner.length >= 3 && inner === inner.toUpperCase();
    });
    if (shoutyTokens.length >= 2) return true;
  }

  // Long pipe-joined scrape chunks, e.g. "Q3 2025 | 35.5% leased | ...".
  if (trimmed.length > 400 && /\s\|\s/.test(trimmed)) return true;

  return false;
}

/**
 * Lightweight formatter for legacy single-paragraph agent text: when a one-line blob
 * contains numbered clauses (`; (1) ...; (2) ...; (3) ...`) it becomes a lead-in plus a
 * markdown bullet list. Anything that already has markdown structure or newlines is
 * returned as-is.
 */
export function normalizeAgentMarkdown(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  if (trimmed.includes("\n")) return trimmed;
  if (MARKDOWN_BLOCK_HINT_RE.test(trimmed) || MARKDOWN_INLINE_HINT_RE.test(trimmed)) {
    return trimmed;
  }

  const clauseStarts: number[] = [];
  for (const match of trimmed.matchAll(NUMBERED_CLAUSE_RE)) {
    clauseStarts.push(match.index ?? 0);
  }
  if (clauseStarts.length < 2) return trimmed;

  const lead = trimmed
    .slice(0, clauseStarts[0])
    .trim()
    .replace(/[;:,.\s-]+$/, "");

  const bullets: string[] = [];
  for (let index = 0; index < clauseStarts.length; index += 1) {
    const start = clauseStarts[index];
    const end = index + 1 < clauseStarts.length ? clauseStarts[index + 1] : trimmed.length;
    const clause = trimmed
      .slice(start, end)
      .replace(/^\(\d{1,2}\)\s*/, "")
      .trim()
      .replace(/[;,.\s]+$/, "")
      .trim();
    if (clause) bullets.push(clause);
  }
  if (bullets.length < 2) return trimmed;

  const bulletLines = bullets.map((bullet) => `- ${bullet}`).join("\n");
  return lead ? `${lead}\n\n${bulletLines}` : bulletLines;
}
