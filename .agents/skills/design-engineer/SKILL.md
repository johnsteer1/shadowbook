---
name: design-engineer
description: >-
  Expert Design Engineer persona & shared review rubric for Shadowbook's frontend
  (apps/web/**). Owns UI/UX craft, information hierarchy, layout density, URL-backed
  state, perceived speed, and React/Next.js/browser runtime performance as one
  unified discipline. Use when designing, building, refactoring, or reviewing any
  frontend feature, enhancement, or bug fix.
---

# Shadowbook Design Engineer — Shared Skill & Review Rubric

Shadowbook uses **shadcn/ui Zinc** intentionally: we do not need bespoke decorative UI,
custom illustrations, or gratuitous animations. We *do* hold a high bar for **institutional
craft, effortless scannability, layout discipline, and snappy 60fps browser performance**.

Design engineering and frontend performance are **one discipline**. A clean layout that
stutters on scroll, hangs on tab switches, or loses state on refresh fails the bar.

This file is the **single source of truth** shared by coding agents (`.agents/skills/design-engineer/SKILL.md`)
and CI PR review (`.coderabbit.yaml`). When we discover a new UX or performance failure mode,
add a crisp rule here so both implementation and review improve together.

---

## 1. Perceived Speed & Instant Navigation

Users judge an app's quality within the first 200ms of clicking a tab or link.

- **Never block route transitions on slow server fetches:** Every `page.tsx` with
  `export const dynamic = "force-dynamic"` or server-side API fetches MUST have a
  sibling `loading.tsx` skeleton (or wrap async data sections in `<Suspense>` with a
  layout-matched skeleton) so navigation transitions immediately on click.
- **Keep shells static and instant:** Render page headers, tabs, and static chrome
  immediately; stream only the data-dependent region.
- **Parallelize independent fetches:** Use `Promise.all` for independent API calls;
  never create accidental server or client request waterfalls.
- **Respect caching semantics:** Avoid blanket `force-dynamic` where short-lived
  revalidation or client-side refresh is more appropriate, and avoid refetching unchanged
  data on every tab switch.

## 2. 60fps Scroll & React Render Performance

Scrolling and typing must feel native and zero-jank on a standard laptop.

- **No full-width `backdrop-blur` on sticky headers/overlays:** `backdrop-blur` over
  tall scrolling DOM/SVG content forces continuous GPU re-compositing and causes visible
  scroll lag. Use a crisp solid or opaque surface (`bg-background` with `border-b`)
  instead.
- **No `transition-all`:** Always scope transitions to specific compositor-friendly
  properties (`transition-colors`, `transition-opacity`, `transition-transform`).
- **Isolate high-frequency React Context:** Never place form keystroke state, live SSE
  token buffers, or rapidly changing values in a root layout provider consumed by the
  app shell/header. Split into:
  - A tiny **status context** (e.g., `isStreaming`, `hasUnreadCompletion`) for the nav, and
  - Local or route-scoped state for forms, filters, and report payloads.
- **Guard heavy renders:** Keep Recharts/SVG containers stable in size (avoid layout
  thrash), avoid creating new inline objects/arrays inside hot render loops, and use
  `content-visibility: auto` or virtualization if lists grow large.

## 3. URL-First Durable State

Browser refresh, back/forward navigation, and link sharing must work naturally.

- **Persist view state in the URL:** Any user-selected entity, tab, filter, sort, or
  time window (e.g., `/screen?run=<id>`, `/radar?days=30`, `/twins/[slug]?tab=events`)
  MUST sync with URL search params (or route segments), not live exclusively in ephemeral
  React `useState`.
- **Deep-linkable inspection:** Clicking an item in a list (such as a Recent Public
  Screen) updates the URL via `router.replace(..., { scroll: false })` or `<Link>`, and
  loading that URL directly restores the exact same view.
- **Preserve scroll & focus:** State updates that change query params must not jolt the
  user back to the top of the page unexpectedly.

## 4. Layout Balance, Density & Zero Dead Space

Design for real laptop viewports first (`1280×800` and `1440×900`), then verify mobile
(`390px`) and wide desktop (`1920px`).

- **Eliminate empty master-detail voids:** In split-pane / master-detail views (like
  `/screen`), never leave a massive blank right-hand column when data already exists.
  - Auto-select the latest completed item by default when no explicit selection is in
    the URL, **or**
  - Use an adaptive layout where the empty state is compact/centered and expands to a
    split workspace once active.
- **Match column heights & scroll ergonomics:** Do not stack a tall form + long history
  list in one narrow column next to a short or empty sibling column. Use compact
  collapsible/tabbed controls, sticky positioning where appropriate, or tighter item
  density so both panes feel balanced.
- **Respect visual rhythm:** Use a consistent spacing scale (`gap-4` / `gap-6`), keep
  page headers compact (avoid burning 200px of vertical space on boilerplate before the
  actual tool starts), and prioritize above-the-fold utility.

## 5. Scannable Hierarchy (Anti-"Wall of Text")

Shadowbook surfaces dense analytical agent output (red-team memos, red flags, hypotheses,
citations). A reader should extract the core verdict and top 3 risks in **under 5 seconds**.

- **Executive Summary first:** Lead every analytical view with a compact **KPI / signal
  strip** (e.g., Verdict, Conviction score, High-severity flag count, Source count,
  Latency/Cost) before prose.
- **Differentiate visual weight:** Never render every card, section, and list item with
  identical flat neutral borders and identical text styling.
  - Use **semantic accent cues** (e.g., subtle `border-l-2` or soft tinted surfaces for
    `high` vs `medium` vs `low` severity, `proceed` / `caution` / `pass` verdicts).
  - Use clear typographic contrast: concise bold lead-in / claim + muted supporting
    detail, monospace `tabular-nums` for all numbers/percentages/timestamps/costs.
- **Break up prose:** Long agent paragraphs must be structured into scannable units
  (highlighted key takeaway, bullet points, bolded entity/metric callouts, or
  key-value metadata rows) rather than raw undifferentiated `<p>` blocks.
- **Progressive disclosure:** Keep the highest-signal decision content expanded by
  default; collapse or tab secondary/verbose artifacts (raw monitor queries, full
  citation excerpts, raw telemetry) behind clean disclosures with counts.

## 6. Institutional Craft (Within shadcn/ui Zinc)

- **Crisp states everywhere:** Every async view needs intentional **loading** (layout-matched
  skeleton), **empty** (helpful next action), and **error** (clear cause + retry) states.
- **Accessible by default:** Proper `<label htmlFor>`, keyboard-focusable controls,
  visible `focus-visible` rings, semantic landmarks (`<main>`, `<nav>`, `<header>`),
  and sufficient contrast (avoid low-contrast muted text for primary reading).
- **Honest affordances:** Interactive cards/rows must have clear hover/active/selected
  states and `cursor-pointer`; disabled states must explain or visually signal why.

---

## 7. Review & Self-Audit Checklist

When implementing or reviewing any PR touching `apps/web/**`, evaluate against these
gates and report findings in two buckets:

### Must Fix (Cringe / Regression)
1. **Blocking navigation:** New or edited `force-dynamic` route lacks `loading.tsx` or
   `<Suspense>` fallback.
2. **Scroll/render jank:** Full-width `backdrop-blur` on sticky chrome, `transition-all`,
   or high-frequency state placed in a root layout context.
3. **Ephemeral view state:** Selected item, tab, or filter resets on browser refresh
   instead of syncing with URL search params.
4. **Dead space / broken laptop layout:** Asymmetric empty voids on `1280–1440px`
   viewports or excessive vertical chrome pushing primary content below the fold.
5. **Wall of text:** Dense agent output rendered as flat, undifferentiated prose without
   summary metrics, severity/semantic cues, or structured scannability.
6. **Missing states or invariants:** Broken keyboard accessibility, missing error/empty
   states, or violation of `AGENTS.md` invariants (zero `<input type="file">`, OpenAPI
   types only).

### Polish (High-Leverage Improvements)
- Tighter typography/spacing rhythm, `tabular-nums` alignment, progressive disclosure for
  secondary panels, or cleaner micro-copy.

### Proof Before Finishing (Coding Agents)
- Do not stop at `tsc` / `next build`. Run the local API + built web app, drive the
  changed flows in Playwright (including reload/URL-state persistence and E2E tests),
  and visually inspect laptop (`1440×900`) and mobile (`390×844`) screenshots before
  reporting done.

---

## 8. Evolving This Playbook

Whenever a real UX annoyance, visual blemish, or performance regression is spotted in
production or PR review:
1. Fix the root cause in code.
2. Add or sharpen the corresponding principle in this file so future coding sessions
   and CI reviews catch it automatically.
