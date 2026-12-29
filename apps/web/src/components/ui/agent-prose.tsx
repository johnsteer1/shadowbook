/**
 * Shared markdown renderer for agent output. Intentionally free of "use client" so
 * server-rendered routes (e.g. `/briefs/[id]`) keep the markdown parser off the client
 * bundle while client workspaces can still import it directly.
 */

import { normalizeAgentMarkdown } from "@/lib/text-format";
import { cn } from "@/lib/utils";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const SIZE_CLASSES = {
  xs: "text-xs",
  sm: "text-sm",
  base: "text-base",
} as const;

/** Stable plugin list — avoids allocating a new array on every render. */
const REMARK_PLUGINS = [remarkGfm];

/**
 * Institutional shadcn/ui Zinc markdown mapping (strictly safe: no `rehype-raw`,
 * so agent-produced HTML is never rendered as markup).
 */
const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => (
    <p className="mb-2 leading-relaxed text-foreground/90 last:mb-0">{children}</p>
  ),
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-1.5 pl-4 marker:text-muted-foreground/70">{children}</ul>
  ),
  ol: ({ children, start }) => (
    <ol
      start={start}
      className="my-2 list-decimal space-y-1.5 pl-4 marker:text-muted-foreground/70"
    >
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="leading-relaxed text-foreground/90 [&>p]:mb-0 [&>p]:last:mb-0">{children}</li>
  ),
  h1: ({ children }) => (
    <h4 className="mt-3 mb-1.5 font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h4>
  ),
  h2: ({ children }) => (
    <h4 className="mt-3 mb-1.5 font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h4>
  ),
  h3: ({ children }) => (
    <h4 className="mt-3 mb-1.5 font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h4>
  ),
  h4: ({ children }) => (
    <h4 className="mt-3 mb-1.5 font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h4>
  ),
  h5: ({ children }) => (
    <h4 className="mt-3 mb-1.5 font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h4>
  ),
  h6: ({ children }) => (
    <h4 className="mt-3 mb-1.5 font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h4>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs tabular-nums">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="text-muted-foreground">{children}</thead>,
  th: ({ children }) => (
    <th className="border-b border-border px-2 py-1 font-medium">{children}</th>
  ),
  td: ({ children }) => (
    <td className="border-b border-border/60 px-2 py-1 align-top text-foreground/90">{children}</td>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="underline underline-offset-2 text-foreground hover:text-primary"
    >
      {children}
    </a>
  ),
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-md border border-border bg-muted/50 p-2.5 font-mono text-xs leading-relaxed">
      {children}
    </pre>
  ),
  code: ({ className, children }) => {
    const isBlock = typeof className === "string" && className.includes("language-");
    if (isBlock) {
      return <code className="font-mono text-xs">{children}</code>;
    }
    return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{children}</code>;
  },
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-border pl-3 italic text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-3 border-border" />,
};

export function AgentProse({
  content,
  size = "sm",
  maxMeasure = false,
  className,
}: {
  content: string;
  size?: "xs" | "sm" | "base";
  maxMeasure?: boolean;
  className?: string;
}) {
  const normalized = normalizeAgentMarkdown(content ?? "");
  if (!normalized) return null;

  return (
    <div
      className={cn(
        SIZE_CLASSES[size],
        "text-foreground/90 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        maxMeasure && "max-w-[72ch]",
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {normalized}
      </ReactMarkdown>
    </div>
  );
}
