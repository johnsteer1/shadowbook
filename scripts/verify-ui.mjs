#!/usr/bin/env node
/**
 * Shadowbook UI Verification CLI
 * ---------------------------------
 * Drives the running Shadowbook web app with Playwright and asserts layout, state-machine,
 * and URL-persistence invariants, while capturing labeled screenshots for visual inspection.
 *
 * Usage:
 *   ./scripts/verify-ui.mjs [options]
 *
 * Options:
 *   --base-url <url>      Web app base URL (default: http://127.0.0.1:3000)
 *   --twin <slug>         Deal Digital Twin slug (default: auto-discover from the first twin
 *                         link on / that has at least two hypotheses and one event)
 *   --out <dir>           Screenshot output directory (default: /tmp/shadowbook-verify)
 *   --skip-stream-mock    Skip the mocked Deep Research SSE state-machine checks (and their
 *                         screenshots)
 *   -h, --help            Show this help
 *
 * Safety: every request to /api/twins/<slug>/deep-research/stream is intercepted by this script.
 * Mocked SSE streams are served from an in-process HTTP server on 127.0.0.1; requests are never
 * allowed to reach the paid Parallel backend. No API credits are spent.
 *
 * Expected UI contract (the script asserts these roles/attributes):
 *   - Mobile navigation:                nav[aria-label="Mobile navigation"] > a
 *   - Twin hypothesis gauge selector:   section[aria-label*="hypothesis"] button[aria-pressed]
 *   - Event severity filter chips:      buttons whose accessible name starts with the severity
 *   - Mobile workspace tabs:            [role="tablist"][aria-label="Workspace sections"] > [role="tab"]
 *   - Deep research live progress card: [role="status"] containing a Stop button
 *   - Deep research completed summary:  [role="status"] containing rendered markdown
 *   - Deep research error state:        [role="alert"] containing a Retry button
 *   - Deep research stream endpoint:    POST /api/twins/<slug>/deep-research/stream (SSE)
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Configuration & constants
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const WEB_PACKAGE_JSON = path.join(REPO_ROOT, "apps", "web", "package.json");

const DEFAULT_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_OUT_DIR = "/tmp/shadowbook-verify";

const VIEWPORTS = {
  desktop: { name: "desktop-1440", width: 1440, height: 900 },
  laptop: { name: "laptop-1280", width: 1280, height: 800 },
  mobile: { name: "mobile-390", width: 390, height: 844 },
};

const RESEARCH_STREAM_GLOB = "**/api/twins/*/deep-research/stream";

const REQUIRED_SCREENSHOTS = [
  "twin-1440-fold.png",
  "twin-1440-full.png",
  "twin-1280-fold.png",
  "twin-390-fold.png",
  "twin-390-events-tab.png",
  "twin-1440-research-running.png",
  "twin-1440-research-completed.png",
  "screen-1440-fold.png",
];

/**
 * Chromium blocks requests from a loopback page to a different loopback port (Local Network
 * Access / Private Network Access). We redirect the intercepted SSE stream request to our
 * local mock server, so those checks are disabled for this dedicated verification browser.
 */
const CHROMIUM_ARGS = [
  "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights," +
    "PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests",
];

const NAV_TIMEOUT_MS = 45_000;
const SETTLE_NETWORK_IDLE_MS = 5_000;
const SETTLE_GRACE_MS = 250;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {
    baseUrl: DEFAULT_BASE_URL,
    twin: null,
    outDir: DEFAULT_OUT_DIR,
    skipStreamMock: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (!raw.startsWith("-")) {
      throw new Error(`Unexpected positional argument: ${raw}`);
    }
    const eqIndex = raw.indexOf("=");
    const flag = eqIndex === -1 ? raw : raw.slice(0, eqIndex);
    const inlineValue = eqIndex === -1 ? undefined : raw.slice(eqIndex + 1);

    const takeValue = () => {
      if (inlineValue !== undefined) return inlineValue;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`Missing value for ${flag}`);
      }
      i += 1;
      return next;
    };

    switch (flag) {
      case "--base-url":
        args.baseUrl = takeValue();
        break;
      case "--twin":
        args.twin = takeValue();
        break;
      case "--out":
        args.outDir = takeValue();
        break;
      case "--skip-stream-mock":
        args.skipStreamMock = inlineValue === undefined ? true : inlineValue !== "false";
        break;
      case "-h":
      case "--help":
        args.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${flag}`);
    }
  }

  args.baseUrl = args.baseUrl.replace(/\/+$/, "");
  args.outDir = path.resolve(args.outDir);
  return args;
}

function printHelp() {
  console.log(`Shadowbook UI verification CLI

Usage: ./scripts/verify-ui.mjs [options]

Options:
  --base-url <url>      Web app base URL (default: ${DEFAULT_BASE_URL})
  --twin <slug>         Deal Digital Twin slug (default: auto-discovered from /)
  --out <dir>           Screenshot output directory (default: ${DEFAULT_OUT_DIR})
  --skip-stream-mock    Skip mocked Deep Research SSE state-machine checks
  -h, --help            Show this help`);
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code, text) => (useColor ? `\u001b[${code}m${text}\u001b[0m` : text);
const bold = (text) => paint("1", text);
const dim = (text) => paint("2", text);
const green = (text) => paint("32", text);
const red = (text) => paint("31", text);
const yellow = (text) => paint("33", text);

class Reporter {
  constructor() {
    this.passed = 0;
    this.failed = 0;
    this.skipped = 0;
    this.failures = [];
  }

  section(title) {
    console.log(`\n${bold(title)}`);
  }

  info(line) {
    console.log(`  ${dim(line)}`);
  }

  pass(id, label, detail = "") {
    this.passed += 1;
    const suffix = detail ? ` ${dim("—")} ${detail}` : "";
    console.log(`  ${green("PASS")} [${id}] ${label}${suffix}`);
  }

  fail(id, label, detail = "") {
    this.failed += 1;
    this.failures.push({ id, label, detail });
    const suffix = detail ? ` ${dim("—")} ${detail}` : "";
    console.log(`  ${red("FAIL")} [${id}] ${label}${suffix}`);
  }

  skip(id, label, detail = "") {
    this.skipped += 1;
    const suffix = detail ? ` ${dim("—")} ${detail}` : "";
    console.log(`  ${yellow("SKIP")} [${id}] ${label}${suffix}`);
  }

  /** Records PASS/FAIL from a boolean condition. */
  check(id, label, ok, passDetail, failDetail = passDetail) {
    if (ok) {
      this.pass(id, label, passDetail);
    } else {
      this.fail(id, label, failDetail);
    }
    return ok;
  }

  printSummary() {
    console.log(`\n${bold("Summary")}`);
    console.log(
      `  ${green(`${this.passed} passed`)}, ${this.failed > 0 ? red(`${this.failed} failed`) : `${this.failed} failed`}, ${this.skipped} skipped`,
    );
    if (this.failures.length > 0) {
      console.log(`\n${red(bold("Failures"))}`);
      for (const failure of this.failures) {
        console.log(`  ${red("•")} [${failure.id}] ${failure.label}${failure.detail ? ` — ${failure.detail}` : ""}`);
      }
    }
    console.log(`\n${bold("RESULT:")} ${this.failed === 0 ? green("PASS") : red("FAIL")}`);
  }
}

const truncate = (text, max = 140) => {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

const normalizeWhitespace = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

// Mirrors apps/web/src/components/twins/formatters.ts so checks probe rendered output.
const formatPercentProbe = (probability) => {
  const clamped = Math.max(0, Math.min(1, probability));
  return `${Math.round(clamped * 100)}%`;
};
const formatSignedDeltaProbe = (delta) => {
  const pct = delta * 100;
  if (Math.abs(pct) < 0.05) return "0.0%";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
};

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

async function settle(page, graceMs = SETTLE_GRACE_MS) {
  await page.waitForLoadState("networkidle", { timeout: SETTLE_NETWORK_IDLE_MS }).catch(() => {});
  if (graceMs > 0) await page.waitForTimeout(graceMs);
}

async function navigate(page, url) {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
  await settle(page);
  return response;
}

function coreRoutes(slug) {
  return ["/", `/twins/${slug}`, "/screen", "/radar", "/evals"];
}

function isBenignConsoleError(text, url) {
  if (/Download the React DevTools/i.test(text)) return true;
  if (/favicon\.ico/i.test(text) || /favicon\.ico/i.test(url)) return true;
  return false;
}

function attachErrorCollector(page) {
  const state = { pageErrors: [], consoleErrors: [] };

  page.on("pageerror", (error) => {
    state.pageErrors.push({ message: error?.message ?? String(error) });
  });

  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const url = message.location?.()?.url ?? "";
    if (isBenignConsoleError(text, url)) return;
    state.consoleErrors.push({ text, url });
  });

  return {
    state,
    reset() {
      state.pageErrors.length = 0;
      state.consoleErrors.length = 0;
    },
    describeErrors() {
      const parts = [];
      for (const error of state.pageErrors.slice(0, 2)) {
        parts.push(`pageerror: ${truncate(error.message.split("\n")[0], 110)}`);
      }
      for (const error of state.consoleErrors.slice(0, 2)) {
        parts.push(`console: ${truncate(error.text, 110)}`);
      }
      const hidden = state.pageErrors.length + state.consoleErrors.length - parts.length;
      const suffix = hidden > 0 ? ` (+${hidden} more)` : "";
      return parts.length > 0 ? ` · ${parts.join(" · ")}${suffix}` : "";
    },
  };
}

// ---------------------------------------------------------------------------
// Twin discovery & data
// ---------------------------------------------------------------------------

async function fetchTwinDetail(baseUrl, slug) {
  const response = await fetch(`${baseUrl}/api/twins/${encodeURIComponent(slug)}`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`GET /api/twins/${slug} returned HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * Auto-discovers a twin from the twin links on `/`. Follows the first link, but if that twin
 * lacks the data required by the URL-state checks (2+ hypotheses, 1+ event), scans the remaining
 * links for the first suitable twin — still deterministic and showcase-order based.
 */
async function discoverTwin(page, baseUrl) {
  await navigate(page, `${baseUrl}/`);

  const hrefs = await page.evaluate(() => {
    const scope = document.querySelector("main") ?? document.body;
    const seen = new Set();
    const list = [];
    for (const anchor of scope.querySelectorAll('a[href^="/twins/"]')) {
      const href = anchor.getAttribute("href") ?? "";
      const match = /^\/twins\/([^/?#]+)/.exec(href);
      if (!match) continue;
      const slug = decodeURIComponent(match[1]);
      if (seen.has(slug)) continue;
      seen.add(slug);
      list.push(slug);
    }
    return list;
  });

  if (hrefs.length === 0) {
    throw new Error("No /twins/<slug> links found on / — is the app running and seeded?");
  }

  const candidates = [];
  for (const slug of hrefs.slice(0, 8)) {
    try {
      const detail = await fetchTwinDetail(baseUrl, slug);
      candidates.push({ slug, detail });
    } catch {
      candidates.push({ slug, detail: null });
    }
  }

  const preferred = candidates.find(
    ({ detail }) =>
      (detail?.hypotheses?.length ?? 0) >= 2 && (detail?.events?.length ?? 0) >= 1,
  );
  const chosen = preferred ?? candidates[0];
  return {
    slug: chosen.slug,
    detail: chosen.detail,
    note:
      chosen === candidates[0]
        ? "first twin link on /"
        : `first twin link on / with 2+ hypotheses & 1+ event (of ${candidates.length} checked)`,
  };
}

async function ensureTwinDetail(ctx) {
  if (ctx.twinDetail) return ctx.twinDetail;
  ctx.twinDetail = await fetchTwinDetail(ctx.baseUrl, ctx.slug);
  return ctx.twinDetail;
}

// ---------------------------------------------------------------------------
// Mock SSE server (deterministic Deep Research streaming)
// ---------------------------------------------------------------------------

const PHASE_MESSAGES = {
  initializing: "Preparing deep research queries...",
  searching: "Searching public filings and market reports...",
  sources_found: "Found 4 public sources",
  triaging: "Evaluating underwriting hypotheses...",
};

const DEEP_RESEARCH_ERROR_MESSAGE =
  "Parallel search request failed. Retry the deep research refresh.";

const SUMMARY_PROBE = "South End Class-A concessions pressure Phase 1 lease-up";
const RECOMMENDED_ACTION =
  "Tighten Phase 1 lease-up assumptions by 15% and require a 1.20x DSCR before releasing the next equity tranche.";
const RICH_SUMMARY_MARKDOWN = [
  `**${SUMMARY_PROBE}.** Public filings confirm 3,200+ competing Class-A units delivering within 1.5 miles of the asset, compressing near-term rent growth.`,
  "",
  "- **Concessions:** Effective free rent now averages 1.8 months on competing lease-ups.",
  "- **Permit timing:** The June 30, 2026 Tier 1 permit cutoff remains an execution risk for Phase 2.",
  "- **Rent trajectory:** Net effective rents are tracking 4.2% below the underwriting base case.",
  "",
  "### Recommended next steps",
  "Re-underwrite Phase 1 lease-up pace by 15% and stress-test DSCR at a 1.15x covenant.",
].join("\n");

const MOCK_SOURCES = [
  {
    url: "https://example.org/charlotte-permits",
    title: "Mecklenburg County Permit Portal",
    excerpt: "Multifamily permit filings show 3,200+ units under construction within 1.5 miles.",
  },
  {
    url: "https://example.org/reit-earnings",
    title: "Q3 Sunbelt Multifamily REIT Earnings",
    excerpt: "Class-A concessions averaged 1.8 months across South End comparables.",
  },
  {
    url: "https://example.org/rent-survey",
    title: "South End Rent Survey",
    excerpt: "Net effective rents declined 4.2% year over year.",
  },
  {
    url: "https://example.org/city-council",
    title: "City Council Rezoning Agenda",
    excerpt: "Two additional Class-A projects approved along the Lynx Blue Line.",
  },
];

/**
 * Builds a realistic `DeepResearchResponse` SSE `result` payload from the live twin detail,
 * including rich markdown, a recommended action, and hypothesis deltas that mutate the twin.
 */
function buildResearchPayload(twin) {
  const now = new Date().toISOString();
  const hypotheses = twin.hypotheses ?? [];

  const deltas = hypotheses.slice(0, 2).map((hypothesis, index) => {
    const previous = typeof hypothesis.current_prob === "number" ? hypothesis.current_prob : 0.5;
    const step = index === 0 ? -0.14 : 0.08;
    const next = Math.max(0.02, Math.min(0.98, Number((previous + step).toFixed(2))));
    const threshold =
      typeof hypothesis.breach_threshold === "number" ? hypothesis.breach_threshold : 0.5;
    const breached =
      hypothesis.direction === "above" ? next >= threshold : next <= threshold;
    return {
      hypothesis_id: hypothesis.id,
      hypothesis_title: hypothesis.title ?? `Hypothesis ${index + 1}`,
      previous_prob: previous,
      new_prob: next,
      delta: Number((next - previous).toFixed(2)),
      status: breached ? "breached" : "monitoring",
    };
  });

  const updatedTwin = JSON.parse(JSON.stringify(twin));
  updatedTwin.updated_at = now;
  for (const delta of deltas) {
    const target = (updatedTwin.hypotheses ?? []).find((h) => h.id === delta.hypothesis_id);
    if (!target) continue;
    target.current_prob = delta.new_prob;
    target.status = delta.status;
    target.updated_at = now;
  }

  const event = {
    id: randomUUID(),
    monitor_id: null,
    severity: "alert",
    source: "deep_research",
    title: `Deep Research Refresh: ${twin.name}`,
    summary:
      "Mock deep research event: competing Class-A supply and permit timing pressure Phase 1 lease-up.",
    citations: MOCK_SOURCES,
    triage_status: "triaged",
    occurred_at: now,
    recommended_action: RECOMMENDED_ACTION,
    hypothesis_deltas: deltas,
  };

  updatedTwin.events = [event, ...(updatedTwin.events ?? [])];

  return {
    payload: {
      twin_slug: twin.slug,
      event,
      decision: {
        severity: "alert",
        summary: RICH_SUMMARY_MARKDOWN,
        recommended_action: RECOMMENDED_ACTION,
        material_impact: true,
        hypothesis_updates: deltas.map((delta) => ({
          hypothesis_id: delta.hypothesis_id,
          new_prob: delta.new_prob,
          rationale: "Mock triage probability update.",
        })),
      },
      agent_run_id: randomUUID(),
      search_result_count: MOCK_SOURCES.length,
      updated_hypotheses: deltas.length,
      breached_hypotheses: deltas.filter((delta) => delta.status === "breached").length,
      twin: updatedTwin,
    },
    deltas,
  };
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function createMockSseServer() {
  /** gateId -> { spec, gate, releaseGate, phases, resolvePhases, phasesResolved } */
  const entries = new Map();
  let baseUrl = "";

  async function runScenario(entry, writeEvent, closedPromise, isClosed) {
    const { spec } = entry;
    const messages = spec.phaseMessages;
    const signalPhases = () => {
      if (entry.phasesResolved) return;
      entry.phasesResolved = true;
      entry.resolvePhases();
    };

    if (spec.kind === "full") {
      writeEvent("phase", { phase: "initializing", message: messages.initializing });
      await sleep(120);
      if (isClosed()) return;
      writeEvent("phase", {
        phase: "searching",
        message: messages.searching,
        queries: ["south end multifamily permits", "sunbelt class-a concessions"],
      });
      await sleep(320);
      if (isClosed()) return;
      writeEvent("phase", {
        phase: "sources_found",
        message: messages.sources_found,
        source_count: spec.sources.length,
        sources: spec.sources.map(({ title, url }) => ({ title, url })),
      });
      await sleep(320);
      if (isClosed()) return;
      writeEvent("phase", { phase: "triaging", message: messages.triaging });
      signalPhases();
      // Park here until the verifier releases the gate (lets it inspect the running state).
      await Promise.race([entry.gate, closedPromise]);
      if (isClosed()) return;
      writeEvent("result", spec.payload);
      await sleep(60);
      if (isClosed()) return;
      writeEvent("done", {
        agent_run_id: spec.payload.agent_run_id,
        event_id: spec.payload.event.id,
      });
      return;
    }

    if (spec.kind === "slow") {
      writeEvent("phase", { phase: "initializing", message: messages.initializing });
      await sleep(150);
      if (isClosed()) return;
      writeEvent("phase", { phase: "searching", message: messages.searching });
      signalPhases();
      // Hold the stream open until the client cancels (or the verifier releases the gate).
      await Promise.race([entry.gate, closedPromise]);
      return;
    }

    if (spec.kind === "error") {
      writeEvent("phase", { phase: "initializing", message: messages.initializing });
      await sleep(150);
      if (isClosed()) return;
      writeEvent("error", { code: spec.code, message: spec.message, event_id: null });
      return;
    }
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      if (!res.writableEnded) res.end();
    });
  });

  async function handleRequest(req, res) {
    const origin = req.headers.origin;
    const corsHeaders = origin
      ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true" }
      : {};

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        ...corsHeaders,
        "Access-Control-Allow-Headers": "content-type, authorization",
        "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      });
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const gateId = url.searchParams.get("gate") ?? "";
    const entry = entries.get(gateId);
    if (url.pathname !== "/stream" || !entry) {
      res.writeHead(404, { ...corsHeaders, "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "verify-ui mock: unknown gate" }));
      return;
    }

    res.writeHead(200, {
      ...corsHeaders,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    let closed = false;
    const closedPromise = new Promise((resolve) => {
      res.on("close", () => {
        closed = true;
        resolve();
      });
    });
    const writeEvent = (event, data) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      await runScenario(entry, writeEvent, closedPromise, () => closed);
    } finally {
      if (!closed && !res.writableEnded) res.end();
    }
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    get baseUrl() {
      return baseUrl;
    },
    register(gateId, spec) {
      let releaseGate;
      const gate = new Promise((resolve) => {
        releaseGate = resolve;
      });
      let resolvePhases;
      const phases = new Promise((resolve) => {
        resolvePhases = resolve;
      });
      entries.set(gateId, {
        spec,
        gate,
        releaseGate,
        phases,
        resolvePhases,
        phasesResolved: false,
      });
      return { gateId, phases };
    },
    release(gateId) {
      entries.get(gateId)?.releaseGate();
    },
    async close() {
      for (const entry of entries.values()) entry.releaseGate();
      entries.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// ---------------------------------------------------------------------------
// Check 1 — Core routes health
// ---------------------------------------------------------------------------

async function checkRouteHealth(ctx) {
  const { page, report } = ctx;
  report.section("[1/8] Core routes health (HTTP < 400 · zero pageerror / console errors)");
  await page.setViewportSize(VIEWPORTS.desktop);

  let index = 0;
  for (const route of coreRoutes(ctx.slug)) {
    index += 1;
    const id = `1.${index}`;
    ctx.errors.reset();
    let status = 0;
    let navError = null;
    try {
      const response = await navigate(page, `${ctx.baseUrl}${route}`);
      if (response) {
        status = response.status();
      } else {
        navError = "no navigation response";
      }
    } catch (error) {
      navError = error.message;
    }
    await page.waitForTimeout(150);

    const pageErrors = ctx.errors.state.pageErrors.length;
    const consoleErrors = ctx.errors.state.consoleErrors.length;
    const ok = !navError && status > 0 && status < 400 && pageErrors === 0 && consoleErrors === 0;

    if (navError) {
      report.fail(id, `route ${route}`, `navigation error: ${truncate(navError)}`);
      continue;
    }
    const detail = `HTTP ${status} · pageerrors ${pageErrors} · console errors ${consoleErrors}${ctx.errors.describeErrors()}`;
    report.check(id, `route ${route}`, ok, detail);
  }
}

// ---------------------------------------------------------------------------
// Check 2 — Zero horizontal overflow
// ---------------------------------------------------------------------------

async function measureOverflow(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const innerWidth = window.innerWidth;
    const info = { scrollWidth: doc.scrollWidth, innerWidth, offenders: [] };
    if (info.scrollWidth > innerWidth) {
      for (const el of document.querySelectorAll("body *")) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.right <= innerWidth + 1) continue;
        const style = getComputedStyle(el);
        if (style.position === "fixed" && rect.right <= innerWidth + 1) continue;
        info.offenders.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className ?? "").slice(0, 70),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
        });
        if (info.offenders.length >= 3) break;
      }
    }
    return info;
  });
}

async function checkHorizontalOverflow(ctx) {
  const { page, report } = ctx;
  report.section("[2/8] Zero horizontal overflow across viewports & routes");
  const routes = coreRoutes(ctx.slug);
  let index = 0;

  for (const viewport of Object.values(VIEWPORTS)) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const route of routes) {
      index += 1;
      const id = `2.${index}`;
      await navigate(page, `${ctx.baseUrl}${route}`);
      const info = await measureOverflow(page);
      const ok = info.scrollWidth <= info.innerWidth;
      const label = `${viewport.name} ${route}`;
      const passDetail = `scrollWidth ${info.scrollWidth} <= innerWidth ${info.innerWidth}`;
      let failDetail = `scrollWidth ${info.scrollWidth} > innerWidth ${info.innerWidth}`;
      if (info.offenders.length > 0) {
        const worst = info.offenders[0];
        failDetail += ` · widest offender <${worst.tag} class="${worst.cls}"> right ${worst.right}px width ${worst.width}px`;
      }
      report.check(id, label, ok, passDetail, failDetail);
    }
  }
}

// ---------------------------------------------------------------------------
// Check 3 — Mobile nav fit
// ---------------------------------------------------------------------------

async function checkMobileNavFit(ctx) {
  const { page, report } = ctx;
  const viewport = VIEWPORTS.mobile;
  report.section(`[3/8] Mobile nav fit (${viewport.width}×${viewport.height})`);
  await page.setViewportSize({ width: viewport.width, height: viewport.height });

  let index = 0;
  for (const route of coreRoutes(ctx.slug)) {
    index += 1;
    const id = `3.${index}`;
    await navigate(page, `${ctx.baseUrl}${route}`);

    const info = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Mobile navigation"]');
      if (!nav) return { found: false, links: [] };
      const links = [...nav.querySelectorAll("a")].map((anchor) => {
        const rect = anchor.getBoundingClientRect();
        return {
          text: (anchor.textContent ?? "").trim().slice(0, 16),
          right: Math.round(rect.right * 100) / 100,
          width: Math.round(rect.width * 100) / 100,
        };
      });
      return { found: true, links };
    });

    if (!info.found) {
      report.fail(id, `mobile nav ${route}`, 'nav[aria-label="Mobile navigation"] not found');
      continue;
    }
    if (info.links.length === 0) {
      report.fail(id, `mobile nav ${route}`, "navigation contains zero links");
      continue;
    }

    const maxRight = Math.max(...info.links.map((link) => link.right));
    const minWidth = Math.min(...info.links.map((link) => link.width));
    const overflowing = info.links.filter((link) => link.right > 390.001);
    const tooNarrow = info.links.filter((link) => link.width <= 30);
    const ok = overflowing.length === 0 && tooNarrow.length === 0;

    const detail = `links ${info.links.length} · max right ${maxRight}px (<= 390) · min width ${minWidth}px (> 30)`;
    let failDetail = detail;
    if (overflowing.length > 0) {
      failDetail += ` · overflowing: ${overflowing.map((l) => `${l.text || "link"} right ${l.right}px`).join(", ")}`;
    }
    if (tooNarrow.length > 0) {
      failDetail += ` · too narrow: ${tooNarrow.map((l) => `${l.text || "link"} width ${l.width}px`).join(", ")}`;
    }
    report.check(id, `mobile nav ${route}`, ok, detail, failDetail);
  }
}

// ---------------------------------------------------------------------------
// Check 4 — Above-the-fold utility on twin page (1280×800)
// ---------------------------------------------------------------------------

async function checkAboveTheFold(ctx) {
  const { page, report } = ctx;
  const viewport = VIEWPORTS.laptop;
  report.section(`[4/8] Above-the-fold utility — "Hypothesis Breach Gauges" (${viewport.width}×${viewport.height})`);
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await navigate(page, `${ctx.baseUrl}/twins/${ctx.slug}`);

  const heading = page.getByRole("heading", { name: "Hypothesis Breach Gauges" }).first();
  let box = null;
  let visible = false;
  try {
    await heading.waitFor({ state: "visible", timeout: 8_000 });
    visible = await heading.isVisible();
    box = await heading.boundingBox();
  } catch {
    visible = false;
  }

  if (!visible || !box) {
    report.fail("4.1", "Hypothesis Breach Gauges above the fold", "heading not found or not visible");
    return;
  }
  const top = Math.round(box.y);
  const ok = top < viewport.height && top + box.height > 0;
  const detail = `heading top ${top}px (< ${viewport.height}px) · height ${Math.round(box.height)}px`;
  report.check(
    "4.1",
    "Hypothesis Breach Gauges above the fold",
    ok,
    detail,
    `${detail} — heading is pushed below the fold`,
  );
}

// ---------------------------------------------------------------------------
// Check 5 — No nested scroll trap around the Live Event Timeline (1440×900)
// ---------------------------------------------------------------------------

async function checkNoNestedScrollTrap(ctx) {
  const { page, report } = ctx;
  const viewport = VIEWPORTS.desktop;
  report.section(`[5/8] No nested scroll trap clipping the Live Event Timeline (${viewport.width}×${viewport.height})`);
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await navigate(page, `${ctx.baseUrl}/twins/${ctx.slug}`);

  const info = await page.evaluate(() => {
    const main = document.querySelector("main") ?? document.body;
    const candidates = [...main.querySelectorAll("*")].filter((el) => {
      if (el.closest("script,style")) return false;
      const text = el.textContent ?? "";
      if (!text.includes("Live Event Timeline")) return false;
      return ![...el.children].some((child) =>
        (child.textContent ?? "").includes("Live Event Timeline"),
      );
    });
    const anchor = candidates[candidates.length - 1] ?? null;
    if (!anchor) return { found: false };

    const scrollables = [];
    let ancestorsChecked = 0;
    let current = anchor;
    while (current && current !== document.body) {
      ancestorsChecked += 1;
      const style = getComputedStyle(current);
      const overflowY = style.overflowY;
      if (overflowY === "auto" || overflowY === "scroll") {
        scrollables.push({
          tag: current.tagName.toLowerCase(),
          cls: String(current.className ?? "").replace(/\s+/g, " ").slice(0, 110),
          overflowY,
          position: style.position,
          scrollHeight: current.scrollHeight,
          clientHeight: current.clientHeight,
          clipped: current.scrollHeight > current.clientHeight + 1,
        });
      }
      current = current.parentElement;
    }
    return { found: true, ancestorsChecked, scrollables };
  });

  if (!info.found) {
    report.fail("5.1", "Live Event Timeline scroll containment", "timeline heading not found in DOM");
    return;
  }

  const ok = info.scrollables.length === 0;
  const passDetail = `Live Event Timeline found · ${info.ancestorsChecked} ancestors checked · no overflow-y auto/scroll ancestors`;
  let failDetail = passDetail;
  if (!ok) {
    const trap = info.scrollables[0];
    failDetail =
      `nested scroll trap: ancestor <${trap.tag} class="${trap.cls}"> overflow-y:${trap.overflowY}` +
      `${trap.position === "sticky" ? " sticky" : ""} · scrollHeight ${trap.scrollHeight} vs clientHeight ${trap.clientHeight}` +
      `${trap.clipped ? " (clipping)" : ""}`;
  }
  report.check("5.1", "Live Event Timeline scroll containment", ok, passDetail, failDetail);
}

// ---------------------------------------------------------------------------
// Check 6 — Deep Research SSE state machine (mocked, zero paid credits)
// ---------------------------------------------------------------------------

function liveProgressCard(page) {
  // The live progress card is the app's [role="status"] region that owns the Stop button.
  // Scoped to <main> so Playwright never pierces into Next.js dev-overlay shadow DOM roles.
  return page
    .locator('main [role="status"]')
    .filter({ has: page.locator('button:has-text("Stop")') })
    .first();
}

async function configureExitSafeStreamRoute(ctx) {
  const handler = async (route) => {
    const mode = ctx.streamMode;
    if (mode.kind === "auth_401") {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          detail: "Paid trigger locked. Enter a valid Shadowbook access code and retry.",
        }),
      });
      return;
    }
    if (mode.kind === "sse" && ctx.mockServer) {
      const target = `${ctx.mockServer.baseUrl}/stream?gate=${encodeURIComponent(mode.gateId)}`;
      await route.continue({ url: target });
      return;
    }
    // Safety net: never let a Deep Research request reach the paid backend from this script.
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ detail: "verify-ui: unexpected deep-research stream request (mock not configured)." }),
    });
  };
  await ctx.page.route(RESEARCH_STREAM_GLOB, handler);
  return handler;
}

function registerSseScenario(ctx, spec) {
  ctx.gateCounter += 1;
  const gateId = `verify-gate-${ctx.gateCounter}`;
  const registration = ctx.mockServer.register(gateId, spec);
  ctx.streamMode = { kind: "sse", gateId };
  return registration;
}

async function reloadTwinFresh(ctx) {
  await navigate(ctx.page, `${ctx.baseUrl}/twins/${ctx.slug}`);
  await ctx.page
    .getByRole("button", { name: /Run Deep Research/i })
    .first()
    .waitFor({ state: "visible", timeout: 15_000 });
}

async function installStageSampler(page) {
  await page.evaluate(() => {
    const target = window;
    if (target.__verifyStageTimer) clearInterval(target.__verifyStageTimer);
    target.__verifyStages = [];
    target.__verifyStageTimer = setInterval(() => {
      const cards = [...document.querySelectorAll('main [role="status"]')];
      const progress =
        cards.find((el) => /live deep research progress/i.test(el.getAttribute("aria-label") ?? "")) ??
        cards.find((el) => !/run summary/i.test(el.getAttribute("aria-label") ?? ""));
      if (!progress) return;
      const text = (progress.innerText ?? "").replace(/\s+/g, " ").trim();
      if (text && target.__verifyStages[target.__verifyStages.length - 1] !== text) {
        target.__verifyStages.push(text);
      }
    }, 50);
  });
}

async function readStageSamples(page) {
  return page.evaluate(() => {
    if (window.__verifyStageTimer) clearInterval(window.__verifyStageTimer);
    window.__verifyStageTimer = null;
    return window.__verifyStages ?? [];
  });
}

async function checkDeepResearchStream(ctx) {
  const { page, report } = ctx;
  report.section("[6/8] Deep Research SSE state machine (mocked — zero paid credits)");

  if (ctx.skipStreamMock) {
    report.skip("6", "Deep Research SSE state machine", "--skip-stream-mock");
    return;
  }

  let twin;
  try {
    twin = await ensureTwinDetail(ctx);
  } catch (error) {
    report.fail("6.0", "twin detail for research payload", truncate(error.message));
    return;
  }

  await page.setViewportSize(VIEWPORTS.desktop);
  ctx.mockServer = await createMockSseServer();
  ctx.streamMode = { kind: "none" };
  const routeHandler = await configureExitSafeStreamRoute(ctx);

  const phaseMessages = {
    ...PHASE_MESSAGES,
    sources_found: `Found ${MOCK_SOURCES.length} public sources`,
    triaging: `Evaluating ${twin.hypotheses?.length ?? 0} underwriting hypotheses...`,
  };

  try {
    // ---- Scenario A: running -> completed -------------------------------
    await reloadTwinFresh(ctx);
    await installStageSampler(page);

    const { payload, deltas } = buildResearchPayload(twin);
    const fullSpec = {
      kind: "full",
      phaseMessages,
      sources: MOCK_SOURCES,
      queries: ["south end multifamily permits", "sunbelt class-a concessions"],
      payload,
    };
    const fullRun = registerSseScenario(ctx, fullSpec);

    await page.getByRole("button", { name: /Run Deep Research/i }).first().click();

    try {
      await withTimeout(fullRun.phases, 10_000, "SSE phases (initializing→triaging)");
    } catch (error) {
      report.fail("6.0", "mock SSE stream delivered phases", truncate(error.message));
    }

    await page
      .waitForFunction(
        (message) => {
          const cards = [...document.querySelectorAll('main [role="status"]')];
          return cards.some((card) => (card.innerText ?? "").includes(message));
        },
        phaseMessages.triaging,
        { timeout: 8_000 },
      )
      .catch(() => {});
    await page.waitForTimeout(130);

    const progress = liveProgressCard(page);
    const progressVisible = await progress.isVisible().catch(() => false);
    const progressText = progressVisible ? normalizeWhitespace(await progress.innerText()) : "";
    const hasStageText = progressText.includes(normalizeWhitespace(phaseMessages.triaging));
    report.check(
      "6.1",
      "running state — live progress card [role=status] with stage text",
      progressVisible && hasStageText,
      `card visible · stage "${truncate(phaseMessages.triaging, 60)}"`,
      progressVisible
        ? `card visible but missing triaging stage text (got "${truncate(progressText, 90)}")`
        : "no [role=status] progress card with Stop button rendered",
    );

    const samples = await readStageSamples(page);
    const expectedOrder = ["initializing", "searching", "sources_found", "triaging"];
    const observedOrder = [];
    for (const text of samples) {
      for (const stage of expectedOrder) {
        if (observedOrder.includes(stage)) continue;
        if (text.includes(normalizeWhitespace(phaseMessages[stage]))) observedOrder.push(stage);
      }
    }
    const progressionOk = observedOrder.join(",") === expectedOrder.join(",");
    report.check(
      "6.2",
      "running state — stream stage progression",
      progressionOk,
      `observed ${observedOrder.join(" → ")}`,
      `expected ${expectedOrder.join(" → ")} · observed ${observedOrder.join(" → ") || "(none)"}`,
    );

    const stopInCard = await progress
      .getByRole("button", { name: /stop/i })
      .first()
      .isVisible()
      .catch(() => false);
    report.check("6.3", "running state — Stop button in live progress card", stopInCard, "Stop button visible");

    const runningShot = await ctx.capture(page, "twin-1440-research-running.png");
    report.check(
      "6.4",
      "screenshot twin-1440-research-running.png",
      runningShot.ok,
      runningShot.detail,
      runningShot.detail,
    );

    // Release the stream so the result + done events are emitted.
    ctx.mockServer.release(fullRun.gateId);

    let completedVisible = false;
    try {
      await page.waitForFunction(
        (probe) => {
          const main = document.querySelector("main") ?? document.body;
          return (main.innerText ?? "").includes(probe);
        },
        SUMMARY_PROBE,
        { timeout: 12_000 },
      );
      completedVisible = true;
    } catch {
      completedVisible = false;
    }

    const summaryInfo = await page.evaluate((probe) => {
      const main = document.querySelector("main") ?? document.body;
      const statuses = [...main.querySelectorAll('[role="status"]')];
      let scope = statuses.find((el) => (el.innerText ?? "").includes(probe)) ?? null;
      if (!scope) {
        const holders = [...main.querySelectorAll("*")].filter((el) =>
          (el.innerText ?? "").includes(probe),
        );
        scope = holders[holders.length - 1] ?? null;
        while (
          scope &&
          scope !== main &&
          !(scope.querySelector("strong") && scope.querySelectorAll("li").length >= 2)
        ) {
          scope = scope.parentElement;
        }
      }
      if (!scope) return { found: false };
      const text = (scope.innerText ?? "").replace(/\s+/g, " ").trim();
      return {
        found: true,
        strongCount: scope.querySelectorAll("strong").length,
        liCount: scope.querySelectorAll("li").length,
        text,
        hasRawBold: text.includes("**"),
        hasRawHeading: text.includes("###"),
        rawBoldSnippet: text.includes("**")
          ? text.slice(Math.max(0, text.indexOf("**") - 24), text.indexOf("**") + 44)
          : "",
        rawHeadingSnippet: text.includes("###")
          ? text.slice(Math.max(0, text.indexOf("###") - 24), text.indexOf("###") + 44)
          : "",
      };
    }, SUMMARY_PROBE);

    const liveCardCleared = (await liveProgressCard(page).count()) === 0;
    const markdownOk =
      completedVisible &&
      summaryInfo.found &&
      summaryInfo.strongCount >= 2 &&
      summaryInfo.liCount >= 2 &&
      liveCardCleared;
    report.check(
      "6.5",
      "completed state — <strong> + <li> rendered & live card cleared",
      markdownOk,
      `<strong> ${summaryInfo.strongCount ?? 0} · <li> ${summaryInfo.liCount ?? 0} · live progress card cleared`,
      completedVisible
        ? `summary found but markdown/live-card check failed (strong ${summaryInfo.strongCount ?? 0}, li ${summaryInfo.liCount ?? 0}, liveCardCleared ${liveCardCleared})`
        : "completed summary never rendered",
    );

    const rawMarkdownClean =
      summaryInfo.found && !summaryInfo.hasRawBold && !summaryInfo.hasRawHeading;
    let rawFailDetail = "summary scope not found";
    if (summaryInfo.found) {
      const bits = [];
      if (summaryInfo.hasRawBold) bits.push(`raw "**" visible near "${truncate(summaryInfo.rawBoldSnippet, 70)}"`);
      if (summaryInfo.hasRawHeading) bits.push(`raw "###" visible near "${truncate(summaryInfo.rawHeadingSnippet, 70)}"`);
      rawFailDetail = bits.join(" · ") || "raw markdown leak";
    }
    report.check(
      "6.6",
      "completed state — zero raw ** / ### visible in summary",
      rawMarkdownClean,
      "rendered markdown is clean (no raw ** or ###)",
      rawFailDetail,
    );

    const recommendedRendered = summaryInfo.found && summaryInfo.text.includes(RECOMMENDED_ACTION);
    const deltaProbes = deltas.map((delta) => {
      const signedDelta = formatSignedDeltaProbe(delta.delta);
      const nextProb = formatPercentProbe(delta.new_prob);
      const titleProbe = normalizeWhitespace(delta.hypothesis_title).slice(0, 28);
      return {
        signedDelta,
        nextProb,
        titleProbe,
        ok:
          summaryInfo.found &&
          summaryInfo.text.includes(`(${signedDelta})`) &&
          summaryInfo.text.includes(nextProb) &&
          (titleProbe === "" || summaryInfo.text.includes(titleProbe)),
      };
    });
    const missingDeltaProbes = deltaProbes
      .filter((probe) => !probe.ok)
      .map((probe) => `${probe.signedDelta}/${probe.nextProb}`);
    const deltasRendered =
      deltas.length === 0 || (summaryInfo.found && missingDeltaProbes.length === 0);
    report.check(
      "6.7",
      "completed state — recommended_action + hypothesis_deltas rendered",
      recommendedRendered && deltasRendered,
      `recommended action visible · ${deltas.length} hypothesis delta${deltas.length === 1 ? "" : "s"} surfaced`,
      `recommended=${recommendedRendered} · deltasRendered=${deltasRendered} (deltas: ${deltas.length}${missingDeltaProbes.length > 0 ? `, missing: ${missingDeltaProbes.join(", ")}` : ""})`,
    );

    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    const completedShot = await ctx.capture(page, "twin-1440-research-completed.png");
    report.check(
      "6.8",
      "screenshot twin-1440-research-completed.png",
      completedShot.ok,
      completedShot.detail,
      completedShot.detail,
    );

    // ---- Scenario B: cancel a slow stream --------------------------------
    ctx.errors.reset();
    ctx.streamMode = { kind: "none" };
    await reloadTwinFresh(ctx);
    const slowSpec = { kind: "slow", phaseMessages };
    const slowRun = registerSseScenario(ctx, slowSpec);

    await page.getByRole("button", { name: /Run Deep Research/i }).first().click();
    const slowProgress = liveProgressCard(page);
    const slowProgressVisible = await slowProgress
      .waitFor({ state: "visible", timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    await withTimeout(slowRun.phases, 8_000, "slow stream phases").catch(() => {});

    let cancelOk = false;
    let cancelDetail = "progress card never appeared for slow stream";
    if (slowProgressVisible) {
      await slowProgress.getByRole("button", { name: /stop/i }).first().click();
      ctx.mockServer.release(slowRun.gateId);
      await page
        .waitForFunction(
          () => /deep research cancelled/i.test(document.querySelector("main")?.innerText ?? ""),
          null,
          { timeout: 6_000 },
        )
        .catch(() => {});
      await page.waitForTimeout(200);

      const cancelledNotice = await page
        .getByText(/Deep research cancelled/i)
        .first()
        .isVisible()
        .catch(() => false);
      const liveGone = (await liveProgressCard(page).count()) === 0;
      const runReady = await page
        .getByRole("button", { name: /Run Deep Research/i })
        .first()
        .isVisible()
        .catch(() => false);
      const pageErrors = ctx.errors.state.pageErrors.length;
      cancelOk = cancelledNotice && liveGone && runReady && pageErrors === 0;
      cancelDetail = `cancelled notice ${cancelledNotice ? "visible" : "missing"} · live card ${liveGone ? "cleared" : "still present"} · Run button ${runReady ? "ready" : "missing"} · pageerrors ${pageErrors}`;
    }
    report.check("6.9", "cancel state — Stop aborts stream cleanly", cancelOk, cancelDetail);

    // ---- Scenario C: auth-locked (401) -----------------------------------
    ctx.errors.reset();
    ctx.streamMode = { kind: "auth_401" };
    await reloadTwinFresh(ctx);
    await page.getByRole("button", { name: /Run Deep Research/i }).first().click();

    await page
      .waitForFunction(
        () => /deep research is locked/i.test(document.querySelector("main")?.innerText ?? ""),
        null,
        { timeout: 6_000 },
      )
      .catch(() => {});
    await page.waitForTimeout(150);

    const lockedVisible = await page
      .getByText(/Deep research is locked/i)
      .first()
      .isVisible()
      .catch(() => false);
    const lockedRetryVisible = await page
      .locator("main")
      .getByRole("button", { name: /^Retry$/i })
      .first()
      .isVisible()
      .catch(() => false);
    const authPageErrors = ctx.errors.state.pageErrors.length;
    report.check(
      "6.10",
      "auth-locked (401) — locked notice + Retry button",
      lockedVisible && lockedRetryVisible && authPageErrors === 0,
      "locked notice visible · Retry button visible",
      `locked notice ${lockedVisible ? "visible" : "missing"} · Retry ${lockedRetryVisible ? "visible" : "missing"} · pageerrors ${authPageErrors}`,
    );

    // ---- Scenario D: SSE error event -------------------------------------
    ctx.errors.reset();
    await reloadTwinFresh(ctx);
    registerSseScenario(ctx, {
      kind: "error",
      phaseMessages,
      code: "search_failed",
      message: DEEP_RESEARCH_ERROR_MESSAGE,
    });
    await page.getByRole("button", { name: /Run Deep Research/i }).first().click();

    // Scope to <main>: Playwright pierces shadow DOM and Next.js dev overlay exposes its own
    // empty [role="alert"] node that must never be mistaken for the app error state.
    const alert = page.locator('main [role="alert"]').first();
    const alertVisible = await alert
      .waitFor({ state: "visible", timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    const alertText = alertVisible ? normalizeWhitespace(await alert.innerText()) : "";
    const alertRetryVisible = alertVisible
      ? await alert
          .getByRole("button", { name: /^Retry$/i })
          .first()
          .isVisible()
          .catch(() => false)
      : false;
    const errorPageErrors = ctx.errors.state.pageErrors.length;
    const alertHasMessage = alertText.includes(DEEP_RESEARCH_ERROR_MESSAGE);
    report.check(
      "6.11",
      "error state — SSE error event renders [role=alert] + Retry",
      alertVisible && alertHasMessage && alertRetryVisible && errorPageErrors === 0,
      `[role=alert] "${truncate(alertText, 70)}" · Retry button visible`,
      `alert ${alertVisible ? "visible" : "missing"} · message ${alertHasMessage ? "shown" : "missing"} · Retry ${alertRetryVisible ? "visible" : "missing"} · pageerrors ${errorPageErrors}`,
    );
  } finally {
    ctx.streamMode = { kind: "none" };
    await page.unroute(RESEARCH_STREAM_GLOB, routeHandler).catch(() => {});
    await ctx.mockServer.close().catch(() => {});
    ctx.mockServer = null;
  }
}

// ---------------------------------------------------------------------------
// Check 7 — URL state persistence
// ---------------------------------------------------------------------------

async function readHypothesisButtonStates(page) {
  return page.evaluate(() => {
    const section = document.querySelector('main section[aria-label*="hypothesis" i], section[aria-label*="hypothesis" i]');
    if (!section) return null;
    return [...section.querySelectorAll("button[aria-pressed]")].map((button, index) => ({
      index,
      pressed: button.getAttribute("aria-pressed") === "true",
      text: (button.innerText ?? "").replace(/\s+/g, " ").trim(),
    }));
  });
}

function getSearchParam(page, key) {
  return page.evaluate((name) => new URLSearchParams(window.location.search).get(name), key);
}

async function checkUrlStatePersistence(ctx) {
  const { page, report } = ctx;
  report.section("[7/8] URL state persistence (desktop filters + mobile workspace tab)");

  let twin;
  try {
    twin = await ensureTwinDetail(ctx);
  } catch (error) {
    report.fail("7.0", "twin detail for URL-state checks", truncate(error.message));
    return;
  }

  const hypotheses = twin.hypotheses ?? [];
  const events = twin.events ?? [];

  // ---- Desktop: hypothesis + severity filter -----------------------------
  await page.setViewportSize(VIEWPORTS.desktop);
  await navigate(page, `${ctx.baseUrl}/twins/${ctx.slug}`);

  const buttonStates = await readHypothesisButtonStates(page);
  if (!buttonStates || buttonStates.length < 2) {
    report.fail(
      "7.1",
      "hypothesis selection persists via ?hyp=",
      `expected 2+ hypothesis buttons in gauges section, found ${buttonStates?.length ?? 0}`,
    );
  } else {
    // Match an unpressed gauge button to its hypothesis record by title (fallback: first unpressed).
    let targetIndex = buttonStates.findIndex((button) => !button.pressed);
    let targetHypothesis = hypotheses[targetIndex] ?? null;

    const normalize = (value) => normalizeWhitespace(value);
    for (const button of buttonStates) {
      if (button.pressed) continue;
      const matchIndex = hypotheses.findIndex((hypothesis) => {
        const probe = normalize(hypothesis.title ?? "").slice(0, 40);
        return probe.length > 0 && button.text.includes(probe);
      });
      if (matchIndex !== -1 && matchIndex !== targetIndex) {
        targetIndex = button.index;
        targetHypothesis = hypotheses[matchIndex];
        break;
      }
    }
    if (targetIndex === -1) targetIndex = 0;
    if (!targetHypothesis) targetHypothesis = hypotheses[targetIndex] ?? null;

    const gaugeButtons = page.locator('section[aria-label*="hypothesis" i] button[aria-pressed]');
    await gaugeButtons.nth(targetIndex).click();
    await page
      .waitForFunction(
        (hypId) => new URLSearchParams(window.location.search).get("hyp") === hypId,
        targetHypothesis?.id ?? "",
        { timeout: 4_000 },
      )
      .catch(() => {});
    const hypParam = await getSearchParam(page, "hyp");
    const hypPressed = await gaugeButtons.nth(targetIndex).getAttribute("aria-pressed");
    const hypOk = Boolean(hypParam) && (targetHypothesis ? hypParam === targetHypothesis.id : true);
    report.check(
      "7.1",
      "hypothesis selection syncs ?hyp= into URL",
      hypOk,
      `hyp=${truncate(hypParam, 16)} · aria-pressed=${hypPressed} · "${truncate(targetHypothesis?.title ?? "", 42)}"`,
      `expected hyp=${targetHypothesis?.id ?? "<hyp id>"} in URL, got "${hypParam ?? "(missing)"}"`,
    );

    // Severity filter chip (pick a non-"all" severity that exists on this twin).
    const allowedLevels = ["critical", "alert", "watch", "info"];
    const eventLevels = events
      .map((event) => String(event.severity ?? "").toLowerCase())
      .filter((level) => allowedLevels.includes(level));
    const level = allowedLevels.find((candidate) => eventLevels.includes(candidate)) ?? eventLevels[0];

    if (!level) {
      report.fail(
        "7.2",
        "severity filter syncs ?severity= into URL",
        "twin has no events with a severity filter chip",
      );
    } else {
      const chip = page.getByRole("button", { name: new RegExp(`^${level}\\b`, "i") }).first();
      const chipExists = (await chip.count()) > 0;
      if (!chipExists) {
        report.fail("7.2", "severity filter syncs ?severity= into URL", `no "${level}" severity chip found`);
      } else {
        await chip.click();
        await page
          .waitForFunction(
            (expected) => new URLSearchParams(window.location.search).get("severity") === expected,
            level,
            { timeout: 4_000 },
          )
          .catch(() => {});
        const severityParam = await getSearchParam(page, "severity");
        const chipPressed = await chip.getAttribute("aria-pressed");
        report.check(
          "7.2",
          "severity filter syncs ?severity= into URL",
          severityParam === level,
          `severity=${severityParam} · aria-pressed=${chipPressed}`,
          `expected severity=${level}, got "${severityParam ?? "(missing)"}"`,
        );

        // Reload and confirm both selections persist.
        await page.reload({ waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
        await settle(page);
        await page.waitForTimeout(200);

        const reloadedHyp = await getSearchParam(page, "hyp");
        const reloadedSeverity = await getSearchParam(page, "severity");
        const statesAfterReload = await readHypothesisButtonStates(page);
        const reloadedButton = statesAfterReload?.[targetIndex] ?? null;

        let buttonPressedAfterReload = Boolean(reloadedButton?.pressed);
        if (!buttonPressedAfterReload && targetHypothesis && statesAfterReload) {
          const probe = normalizeWhitespace(targetHypothesis.title ?? "").slice(0, 40);
          const matched = statesAfterReload.find((button) => button.text.includes(probe));
          buttonPressedAfterReload = Boolean(matched?.pressed);
        }

        const chipAfterReload = page
          .getByRole("button", { name: new RegExp(`^${level}\\b`, "i") })
          .first();
        const chipPressedAfterReload =
          (await chipAfterReload.count()) > 0
            ? (await chipAfterReload.getAttribute("aria-pressed")) === "true"
            : false;

        const persisted =
          reloadedHyp === hypParam && reloadedSeverity === level && buttonPressedAfterReload && chipPressedAfterReload;
        report.check(
          "7.3",
          "reload preserves hyp + severity selection",
          persisted,
          `hyp=${truncate(reloadedHyp, 16)} · severity=${reloadedSeverity} · gauge aria-pressed=${buttonPressedAfterReload} · chip aria-pressed=${chipPressedAfterReload}`,
          `hyp ${reloadedHyp === hypParam ? "ok" : `changed to "${reloadedHyp}"`} · severity "${reloadedSeverity}" · gauge pressed=${buttonPressedAfterReload} · chip pressed=${chipPressedAfterReload}`,
        );
      }
    }
  }

  // ---- Mobile: Events workspace tab --------------------------------------
  const mobile = VIEWPORTS.mobile;
  await page.setViewportSize({ width: mobile.width, height: mobile.height });
  await navigate(page, `${ctx.baseUrl}/twins/${ctx.slug}`);

  const tablist = page.getByRole("tablist", { name: "Workspace sections" });
  const eventsTab = page.getByRole("tab", { name: /^Events\b/i }).first();
  const tablistVisible = await tablist.isVisible().catch(() => false);
  const eventsTabVisible = tablistVisible ? await eventsTab.isVisible().catch(() => false) : false;

  if (!eventsTabVisible) {
    report.fail(
      "7.4",
      "mobile Events tab syncs ?tab=events into URL",
      tablistVisible ? "Events tab not found in tablist" : "workspace tablist not visible at 390px",
    );
  } else {
    await eventsTab.click();
    await page
      .waitForFunction(
        () => new URLSearchParams(window.location.search).get("tab") === "events",
        null,
        { timeout: 4_000 },
      )
      .catch(() => {});
    const tabParam = await getSearchParam(page, "tab");
    const selectedAfterClick = await eventsTab.getAttribute("aria-selected");
    report.check(
      "7.4",
      "mobile Events tab syncs ?tab=events into URL",
      tabParam === "events" && selectedAfterClick === "true",
      `tab=${tabParam} · aria-selected=${selectedAfterClick}`,
      `expected tab=events & aria-selected=true, got tab="${tabParam ?? "(missing)"}" aria-selected="${selectedAfterClick ?? "(none)"}"`,
    );

    await page.reload({ waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
    await settle(page);
    await page
      .waitForFunction(() => {
        const tabs = [...document.querySelectorAll('[role="tab"]')];
        const events = tabs.find((tab) => /^Events\b/i.test((tab.textContent ?? "").trim()));
        return events?.getAttribute("aria-selected") === "true";
      }, null, { timeout: 6_000 })
      .catch(() => {});
    await page.waitForTimeout(200);

    const tabAfterReload = await getSearchParam(page, "tab");
    const eventsTabAfterReload = page.getByRole("tab", { name: /^Events\b/i }).first();
    const selectedAfterReload = await eventsTabAfterReload.getAttribute("aria-selected");
    const timelineVisible = await page
      .getByText("Live Event Timeline", { exact: true })
      .first()
      .isVisible()
      .catch(() => false);
    const gaugesVisible = await page
      .locator('section[aria-label*="hypothesis" i]')
      .first()
      .isVisible()
      .catch(() => false);
    const persistedTab =
      tabAfterReload === "events" && selectedAfterReload === "true" && timelineVisible;
    report.check(
      "7.5",
      "reload preserves Events tab active",
      persistedTab,
      `tab=${tabAfterReload} · aria-selected=${selectedAfterReload} · timeline visible · hypotheses panel ${gaugesVisible ? "visible" : "hidden"}`,
      `tab="${tabAfterReload ?? "(missing)"}" · aria-selected=${selectedAfterReload} · timeline visible=${timelineVisible}`,
    );

    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    const eventsShot = await ctx.capture(page, "twin-390-events-tab.png");
    report.check(
      "7.6",
      "screenshot twin-390-events-tab.png",
      eventsShot.ok,
      eventsShot.detail,
      eventsShot.detail,
    );
  }
}

// ---------------------------------------------------------------------------
// Check 8 — Baseline screenshots
// ---------------------------------------------------------------------------

async function checkBaselineScreenshots(ctx) {
  const { page, report } = ctx;
  report.section("[8/8] Baseline screenshots");
  const twinUrl = `${ctx.baseUrl}/twins/${ctx.slug}`;

  const take = async (id, viewport, url, filename, { fullPage = false, waitFor } = {}) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await navigate(page, url);
    if (waitFor) {
      await waitFor().catch(() => {});
    }
    const shot = await ctx.capture(page, filename, { fullPage });
    report.check(id, `screenshot ${filename}`, shot.ok, shot.detail, shot.detail);
  };

  await take("8.1", VIEWPORTS.desktop, twinUrl, "twin-1440-fold.png", {
    waitFor: () =>
      page.getByRole("heading", { name: "Hypothesis Breach Gauges" }).first().waitFor({ timeout: 8_000 }),
  });
  // Full-page capture of the same page (no re-navigation needed to keep charts settled).
  const fullShot = await ctx.capture(page, "twin-1440-full.png", { fullPage: true });
  report.check("8.2", "screenshot twin-1440-full.png", fullShot.ok, fullShot.detail, fullShot.detail);

  await take("8.3", VIEWPORTS.laptop, twinUrl, "twin-1280-fold.png", {
    waitFor: () =>
      page.getByRole("heading", { name: "Hypothesis Breach Gauges" }).first().waitFor({ timeout: 8_000 }),
  });
  await take("8.4", VIEWPORTS.mobile, twinUrl, "twin-390-fold.png", {
    waitFor: () => page.getByRole("heading", { name: "Hypothesis Breach Gauges" }).first().waitFor({ timeout: 8_000 }),
  });
  await take("8.5", VIEWPORTS.desktop, `${ctx.baseUrl}/screen`, "screen-1440-fold.png", {
    waitFor: () => page.locator("main").waitFor({ timeout: 8_000 }),
  });

  // Ledger: every required screenshot (minus skipped research shots) must exist and be non-empty.
  const expected = ctx.skipStreamMock
    ? REQUIRED_SCREENSHOTS.filter((name) => !name.includes("research"))
    : REQUIRED_SCREENSHOTS;
  const missing = [];
  for (const name of expected) {
    try {
      const stat = await fs.stat(path.join(ctx.outDir, name));
      if (stat.size === 0) missing.push(`${name} (empty)`);
    } catch {
      missing.push(name);
    }
  }
  report.check(
    "8.6",
    "screenshot ledger complete",
    missing.length === 0,
    `${expected.length}/${expected.length} required screenshots saved to ${ctx.outDir}`,
    `missing: ${missing.join(", ")}`,
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${red("ERROR")} ${error.message}\n`);
    printHelp();
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    printHelp();
    return;
  }

  const report = new Reporter();

  const require = createRequire(WEB_PACKAGE_JSON);
  const { chromium } = require("@playwright/test");

  await fs.mkdir(args.outDir, { recursive: true });
  // Remove stale screenshots from earlier runs so the output directory reflects this run only.
  for (const name of REQUIRED_SCREENSHOTS) {
    await fs.rm(path.join(args.outDir, name), { force: true });
  }

  console.log(bold("Shadowbook UI Verification"));
  console.log(`  base url : ${args.baseUrl}`);
  console.log(`  out dir  : ${args.outDir}`);
  console.log(`  viewports: ${Object.values(VIEWPORTS).map((v) => `${v.name} ${v.width}×${v.height}`).join(" · ")}`);
  console.log(`  stream   : ${args.skipStreamMock ? "mock checks skipped (--skip-stream-mock)" : "mocked SSE (zero paid credits)"}`);

  const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  const context = await browser.newContext({
    viewport: VIEWPORTS.desktop,
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);

  const errors = attachErrorCollector(page);

  /** @type {Map<string, number>} */
  const screenshots = new Map();

  const ctx = {
    baseUrl: args.baseUrl,
    outDir: args.outDir,
    skipStreamMock: args.skipStreamMock,
    report,
    page,
    errors,
    slug: args.twin,
    twinDetail: null,
    mockServer: null,
    streamMode: { kind: "none" },
    gateCounter: 0,
    screenshots,
    async capture(targetPage, filename, { fullPage = false } = {}) {
      const file = path.join(args.outDir, filename);
      try {
        await targetPage.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
        await targetPage.evaluate(() => document.fonts?.ready).catch(() => {});
        await targetPage.waitForTimeout(150);
        await targetPage.screenshot({ path: file, fullPage });
        const stat = await fs.stat(file);
        screenshots.set(filename, stat.size);
        const viewport = targetPage.viewportSize();
        const dims = viewport ? `${viewport.width}×${viewport.height}` : "unknown";
        const bytes = `${(stat.size / 1024).toFixed(0)} KB`;
        return {
          ok: stat.size > 0,
          file,
          detail: `${dims}${fullPage ? " full-page" : ""} · ${bytes} · ${file}`,
        };
      } catch (error) {
        return { ok: false, file, detail: `screenshot failed: ${truncate(error.message)}` };
      }
    },
  };

  try {
    // Resolve the twin slug before running checks.
    try {
      if (args.twin) {
        ctx.slug = args.twin;
        try {
          ctx.twinDetail = await fetchTwinDetail(args.baseUrl, args.twin);
        } catch {
          ctx.twinDetail = null;
        }
      } else {
        const discovered = await discoverTwin(page, args.baseUrl);
        ctx.slug = discovered.slug;
        ctx.twinDetail = discovered.detail;
        report.info(`twin auto-discovered: ${discovered.slug} (${discovered.note})`);
      }
    } catch (error) {
      report.fail("0.1", "twin discovery", truncate(error.message));
      report.printSummary();
      process.exitCode = 1;
      return;
    }

    report.info(`twin under test: ${ctx.slug}`);

    await checkRouteHealth(ctx);
    await checkHorizontalOverflow(ctx);
    await checkMobileNavFit(ctx);
    await checkAboveTheFold(ctx);
    await checkNoNestedScrollTrap(ctx);
    await checkDeepResearchStream(ctx);
    await checkUrlStatePersistence(ctx);
    await checkBaselineScreenshots(ctx);
  } catch (error) {
    report.fail("0.0", "unexpected verification error", `${error?.message ?? error}`);
    console.error(error);
  } finally {
    if (ctx.mockServer) await ctx.mockServer.close().catch(() => {});
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  console.log(`\n${bold("Screenshots")} (${ctx.screenshots.size} captured in ${args.outDir})`);
  for (const [name, size] of ctx.screenshots) {
    console.log(`  ${dim("•")} ${name} ${dim(`(${(size / 1024).toFixed(0)} KB)`)}`);
  }

  report.printSummary();
  process.exitCode = report.failed > 0 ? 1 : 0;
}

main().catch((error) => {
  console.error(`${red("FATAL")} ${error?.stack ?? error}`);
  process.exitCode = 1;
});
