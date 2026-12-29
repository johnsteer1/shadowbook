"use client";

import type { ApiSchemas } from "@/lib/api/client";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";

type DeepResearchResponse = ApiSchemas["DeepResearchResponse"];

export type DeepResearchStatus =
  | "idle"
  | "initializing"
  | "searching"
  | "sources_found"
  | "triaging"
  | "completed"
  | "cancelled"
  | "error"
  | "auth_locked";

export type DeepResearchDepth = "fast" | "advanced";

interface DiscoveredSource {
  title: string;
  url: string;
}

export interface TwinDeepResearchRun {
  status: DeepResearchStatus;
  phaseMessage: string;
  queries: string[];
  discoveredSources: DiscoveredSource[];
  sourceCount: number;
  startedAt: string | null;
  completedAt: string | null;
  lastPrompt: string;
  lastDepth: DeepResearchDepth;
  result: DeepResearchResponse | null;
  previousResult: DeepResearchResponse | null;
  errorCode: string | null;
  errorMessage: string | null;
}

const ACTIVE_STATUSES: readonly DeepResearchStatus[] = [
  "initializing",
  "searching",
  "sources_found",
  "triaging",
];

const ALLOWED_PHASE_STATUSES: Record<string, DeepResearchStatus | undefined> = {
  initializing: "initializing",
  searching: "searching",
  sources_found: "sources_found",
  triaging: "triaging",
};

/** Explicit active check shared by the provider, the workspace, and the nav badge. */
export function isDeepResearchActive(status: DeepResearchStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

const IDLE_RUN: TwinDeepResearchRun = {
  status: "idle",
  phaseMessage: "",
  queries: [],
  discoveredSources: [],
  sourceCount: 0,
  startedAt: null,
  completedAt: null,
  lastPrompt: "",
  lastDepth: "fast",
  result: null,
  previousResult: null,
  errorCode: null,
  errorMessage: null,
};

const AUTH_LOCKED_MESSAGE =
  "Paid trigger locked. Click 'Unlock Paid Triggers' in the top navigation bar, enter your access code, then retry.";

interface SseFrame {
  event: string;
  data: string;
}

function parseSseBlock(block: string): SseFrame | null {
  let eventName = "message";
  const dataLines: string[] = [];

  for (const rawLine of block.split("\n")) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    if (rawLine.startsWith("event:")) {
      eventName = rawLine.slice(6).trim();
    } else if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  return { event: eventName, data: dataLines.join("\n") };
}

/** FastAPI `detail` can be a plain string or a list of Pydantic validation errors. */
async function parseErrorDetail(response: Response): Promise<string> {
  const fallback = `Deep research request failed (HTTP ${response.status}). Please retry.`;
  try {
    const body = (await response.json()) as { detail?: unknown };
    const detail = body?.detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail.trim();
    }
    if (Array.isArray(detail)) {
      const messages = detail
        .map((item) => {
          if (typeof item === "string") return item.trim();
          if (!item || typeof item !== "object") return "";
          const record = item as { loc?: unknown; msg?: unknown };
          const location = Array.isArray(record.loc)
            ? record.loc
                .filter(
                  (part): part is string | number =>
                    typeof part === "string" || typeof part === "number",
                )
                .map(String)
                .filter((part) => part !== "body")
                .join(".")
            : "";
          const message = typeof record.msg === "string" ? record.msg.trim() : "";
          if (location && message) return `${location}: ${message}`;
          return message;
        })
        .filter((message) => message.length > 0);
      if (messages.length > 0) {
        return messages.join("; ");
      }
    }
  } catch {
    // Non-JSON error body — fall through to the status fallback.
  }
  return fallback;
}

function normalizeSources(raw: unknown): DiscoveredSource[] | null {
  if (!Array.isArray(raw)) return null;
  const sources: DiscoveredSource[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as { title?: unknown; url?: unknown };
    const url = typeof record.url === "string" ? record.url.trim() : "";
    if (!url) continue;
    const title =
      typeof record.title === "string" && record.title.trim() ? record.title.trim() : url;
    sources.push({ title, url });
  }
  return sources;
}

function normalizeStringList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
}

interface DeepResearchStatusValue {
  activeSlugs: string[];
  unreadSlugs: string[];
}

interface StartRunOptions {
  prompt?: string | null;
  depth?: DeepResearchDepth;
}

interface DeepResearchContextValue {
  runs: Record<string, TwinDeepResearchRun>;
  getRun: (slug: string) => TwinDeepResearchRun;
  startRun: (slug: string, options?: StartRunOptions) => Promise<void>;
  stopRun: (slug: string) => void;
  retryRun: (slug: string) => Promise<void>;
  dismissResult: (slug: string) => void;
  markRead: (slug: string) => void;
}

const DeepResearchStatusContext = createContext<DeepResearchStatusValue | null>(null);
const DeepResearchContext = createContext<DeepResearchContextValue | null>(null);

export function DeepResearchProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const [runs, setRuns] = useState<Record<string, TwinDeepResearchRun>>({});
  const [unreadSlugs, setUnreadSlugs] = useState<string[]>([]);
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const controllersRef = useRef<Record<string, AbortController>>({});

  const updateRun = useCallback(
    (slug: string, updater: (previous: TwinDeepResearchRun) => TwinDeepResearchRun) => {
      setRuns((prev) => {
        const current = prev[slug] ?? IDLE_RUN;
        const next = updater(current);
        if (next === current) return prev;
        return { ...prev, [slug]: next };
      });
    },
    [],
  );

  const getRun = useCallback((slug: string) => runsRef.current[slug] ?? IDLE_RUN, []);

  const markRead = useCallback((slug: string) => {
    setUnreadSlugs((prev) => (prev.includes(slug) ? prev.filter((item) => item !== slug) : prev));
  }, []);

  const flagUnread = useCallback((slug: string) => {
    setUnreadSlugs((prev) => (prev.includes(slug) ? prev : [...prev, slug]));
  }, []);

  const stopRun = useCallback(
    (slug: string) => {
      const controller = controllersRef.current[slug];
      if (controller) {
        controller.abort();
        delete controllersRef.current[slug];
      }
      updateRun(slug, (previous) => {
        if (!isDeepResearchActive(previous.status)) return previous;
        return {
          ...previous,
          status: "cancelled",
          phaseMessage: "Deep research cancelled.",
          completedAt: new Date().toISOString(),
          result: null,
          errorCode: null,
          errorMessage: null,
        };
      });
    },
    [updateRun],
  );

  const startRun = useCallback(
    async (slug: string, options?: StartRunOptions) => {
      const existingController = controllersRef.current[slug];
      if (existingController) {
        existingController.abort();
      }
      const controller = new AbortController();
      controllersRef.current[slug] = controller;

      const prompt = (options?.prompt ?? "").trim();
      const depth: DeepResearchDepth = options?.depth === "advanced" ? "advanced" : "fast";
      const startedAt = new Date().toISOString();

      markRead(slug);
      updateRun(slug, (previous) => ({
        status: "initializing",
        phaseMessage: "Preparing deep research queries...",
        queries: [],
        discoveredSources: [],
        sourceCount: 0,
        startedAt,
        completedAt: null,
        lastPrompt: prompt,
        lastDepth: depth,
        result: null,
        previousResult: previous.result ?? previous.previousResult,
        errorCode: null,
        errorMessage: null,
      }));

      let sawCompletion = false;
      let sawError = false;
      let receivedResult = false;
      let receivedDone = false;

      const handleFrame = (frame: SseFrame) => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(frame.data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== "object") return;

        if (frame.event === "phase") {
          const rawPhase = typeof parsed.phase === "string" ? parsed.phase : "";
          const nextStatus = ALLOWED_PHASE_STATUSES[rawPhase];
          const message = typeof parsed.message === "string" ? parsed.message : "";
          const queries = normalizeStringList(parsed.queries);
          const sources = normalizeSources(parsed.sources);
          const sourceCount = typeof parsed.source_count === "number" ? parsed.source_count : null;
          updateRun(slug, (previous) => ({
            ...previous,
            status: nextStatus ?? previous.status,
            phaseMessage: message || previous.phaseMessage,
            queries: queries ?? previous.queries,
            discoveredSources: sources ?? previous.discoveredSources,
            sourceCount: sourceCount ?? previous.sourceCount,
          }));
          return;
        }

        if (frame.event === "result") {
          const payload = parsed as unknown as DeepResearchResponse;
          if (!payload || typeof payload !== "object" || !payload.twin || !payload.decision) {
            return;
          }
          sawCompletion = true;
          receivedResult = true;
          const completedAt = new Date().toISOString();
          updateRun(slug, (previous) => ({
            ...previous,
            status: "completed",
            phaseMessage: "Deep research triage completed.",
            completedAt,
            result: payload,
            sourceCount: Math.max(previous.sourceCount, payload.search_result_count),
            errorCode: null,
            errorMessage: null,
          }));
          const expectedPath = `/twins/${encodeURIComponent(slug)}`;
          const currentPath = pathnameRef.current;
          const isViewingTwin =
            currentPath === expectedPath || currentPath.startsWith(`${expectedPath}/`);
          if (!isViewingTwin) {
            flagUnread(slug);
          }
          return;
        }

        if (frame.event === "done") {
          sawCompletion = true;
          receivedDone = true;
          updateRun(slug, (previous) => {
            if (previous.status === "completed" && previous.completedAt) {
              return previous;
            }
            return {
              ...previous,
              status: previous.result ? "completed" : previous.status,
              completedAt: previous.completedAt ?? new Date().toISOString(),
            };
          });
          return;
        }

        if (frame.event === "error") {
          sawError = true;
          const code =
            typeof parsed.code === "string" && parsed.code ? parsed.code : "deep_research_failed";
          const message =
            typeof parsed.message === "string" && parsed.message
              ? parsed.message
              : "Deep research failed due to an upstream error. Retry.";
          updateRun(slug, (previous) => ({
            ...previous,
            status: "error",
            phaseMessage: "",
            completedAt: new Date().toISOString(),
            errorCode: code,
            errorMessage: message,
          }));
        }
      };

      const applyBlock = (block: string) => {
        const frame = parseSseBlock(block);
        if (frame) handleFrame(frame);
      };

      try {
        const response = await fetch(
          `/api/twins/${encodeURIComponent(slug)}/deep-research/stream`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "text/event-stream",
            },
            credentials: "include",
            body: JSON.stringify({
              focus_prompt: prompt || null,
              search_mode: depth,
              max_results: depth === "advanced" ? 10 : 6,
            }),
            signal: controller.signal,
          },
        );

        if (controller.signal.aborted) return;

        if (response.status === 401) {
          updateRun(slug, (previous) => ({
            ...previous,
            status: "auth_locked",
            phaseMessage: "Paid trigger locked.",
            completedAt: new Date().toISOString(),
            errorCode: "auth_locked",
            errorMessage: AUTH_LOCKED_MESSAGE,
          }));
          return;
        }

        if (!response.ok) {
          const detail = await parseErrorDetail(response);
          if (controller.signal.aborted) return;
          updateRun(slug, (previous) => ({
            ...previous,
            status: "error",
            phaseMessage: "",
            completedAt: new Date().toISOString(),
            errorCode: `http_${response.status}`,
            errorMessage: detail,
          }));
          return;
        }

        if (!response.body) {
          updateRun(slug, (previous) => ({
            ...previous,
            status: "error",
            phaseMessage: "",
            completedAt: new Date().toISOString(),
            errorCode: "stream_unavailable",
            errorMessage: "Deep research stream returned an empty response body. Please retry.",
          }));
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let completedEarly = false;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (controller.signal.aborted) return;
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            buffer = buffer.replace(/\r\n/g, "\n");
            const blocks = buffer.split("\n\n");
            buffer = blocks.pop() ?? "";
            for (const block of blocks) {
              applyBlock(block);
            }
            if (receivedResult && receivedDone) {
              completedEarly = true;
              break;
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }

        if (controller.signal.aborted) return;

        if (!completedEarly) {
          buffer += decoder.decode();
          buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
          for (const block of buffer.split("\n\n")) {
            const trimmed = block.trim();
            if (trimmed) applyBlock(trimmed);
          }
        }

        if (controller.signal.aborted) return;

        if (!sawCompletion && !sawError) {
          updateRun(slug, (previous) => ({
            ...previous,
            status: "error",
            phaseMessage: "",
            completedAt: new Date().toISOString(),
            errorCode: "stream_incomplete",
            errorMessage:
              "Deep research stream ended unexpectedly before completing. Please retry.",
          }));
        }
      } catch (error) {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        // Once both result and done frames were accepted, keep the completed state
        // even if the stream teardown throws afterward.
        if (receivedResult && receivedDone) {
          return;
        }
        updateRun(slug, (previous) => ({
          ...previous,
          status: "error",
          phaseMessage: "",
          completedAt: new Date().toISOString(),
          errorCode: "network_error",
          errorMessage: "Network error while running deep research. Please retry.",
        }));
      } finally {
        if (controllersRef.current[slug] === controller) {
          delete controllersRef.current[slug];
        }
      }
    },
    [flagUnread, markRead, updateRun],
  );

  const retryRun = useCallback(
    async (slug: string) => {
      const current = runsRef.current[slug];
      await startRun(slug, {
        prompt: current?.lastPrompt ?? "",
        depth: current?.lastDepth ?? "fast",
      });
    },
    [startRun],
  );

  const dismissResult = useCallback(
    (slug: string) => {
      markRead(slug);
      updateRun(slug, (previous) => {
        if (isDeepResearchActive(previous.status)) return previous;
        return {
          ...IDLE_RUN,
          lastPrompt: previous.lastPrompt,
          lastDepth: previous.lastDepth,
        };
      });
    },
    [markRead, updateRun],
  );

  const activeSlugsKey = useMemo(
    () =>
      Object.keys(runs)
        .filter((slug) => isDeepResearchActive(runs[slug].status))
        .sort()
        .join("|"),
    [runs],
  );

  const contextValue = useMemo<DeepResearchContextValue>(
    () => ({ runs, getRun, startRun, stopRun, retryRun, dismissResult, markRead }),
    [runs, getRun, startRun, stopRun, retryRun, dismissResult, markRead],
  );

  const statusValue = useMemo<DeepResearchStatusValue>(
    () => ({
      activeSlugs: activeSlugsKey ? activeSlugsKey.split("|") : [],
      unreadSlugs,
    }),
    [activeSlugsKey, unreadSlugs],
  );

  return (
    <DeepResearchStatusContext.Provider value={statusValue}>
      <DeepResearchContext.Provider value={contextValue}>{children}</DeepResearchContext.Provider>
    </DeepResearchStatusContext.Provider>
  );
}

export function useDeepResearchStatus(): DeepResearchStatusValue {
  const ctx = useContext(DeepResearchStatusContext);
  if (!ctx) {
    throw new Error("useDeepResearchStatus must be used within DeepResearchProvider");
  }
  return ctx;
}

export function useTwinDeepResearch(slug: string) {
  const ctx = useContext(DeepResearchContext);
  if (!ctx) {
    throw new Error("useTwinDeepResearch must be used within DeepResearchProvider");
  }
  const { getRun, startRun, stopRun, retryRun, dismissResult, markRead } = ctx;
  const run = getRun(slug);

  return useMemo(
    () => ({
      run,
      getRun,
      startRun: (options?: StartRunOptions) => startRun(slug, options),
      stopRun: () => stopRun(slug),
      retryRun: () => retryRun(slug),
      dismissResult: () => dismissResult(slug),
      markRead: () => markRead(slug),
    }),
    [run, getRun, slug, startRun, stopRun, retryRun, dismissResult, markRead],
  );
}
