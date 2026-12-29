import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ArrowRight,
  Banknote,
  Bell,
  BookOpen,
  Briefcase,
  Building2,
  CheckCircle2,
  Compass,
  Crosshair,
  FileText,
  FlaskConical,
  Globe,
  Landmark,
  Link2,
  Lock,
  MapPin,
  Radar,
  Repeat,
  ShieldAlert,
  ShieldCheck,
  Target,
  Users,
  XCircle,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import type * as React from "react";

export const metadata: Metadata = {
  title: "Field Guide — Shadowbook",
  description:
    "How Shadowbook turns 100% public data into 60-second red-team screens, persistent Deal Digital Twins, falsifiable underwriting hypotheses, and always-on breach alerts.",
};

const SECTIONS = [
  { id: "screen-vs-twin", number: "01", label: "Screen vs. Twin" },
  { id: "workflow", number: "02", label: "How It Works" },
  { id: "ontology", number: "03", label: "Deal Ontology" },
  { id: "deal-types", number: "04", label: "v1 Deal Coverage" },
  { id: "glossary", number: "05", label: "REPE Glossary" },
  { id: "faq", number: "06", label: "FAQ" },
] as const;

const COMPARISON_ROWS = [
  {
    dimension: "Lifespan",
    screen: "One-shot run (~60 seconds). The memo is archived exactly as produced.",
    twin: "Persistent, always-on dossier that updates as new public signals arrive.",
  },
  {
    dimension: "Core question",
    screen: "“Should we spend more time here — and what could kill this deal?”",
    twin: "“Is our underwriting thesis still intact today?”",
  },
  {
    dimension: "Output",
    screen:
      "Adversarial public-data memo: verdict (proceed / caution / pass), conviction score (0–100), severity-ranked red flags, proposed hypotheses, suggested monitors.",
    twin: "Living hypothesis ledger: current probabilities (0.00–1.00), breach thresholds, evidence summaries, probability history, event timeline, and IC brief.",
  },
  {
    dimension: "Evidence",
    screen: "Public citations captured during the single run.",
    twin: "Compounding citations across triaged events — every revision cites new public evidence.",
  },
  {
    dimension: "State & audit",
    screen: "Immutable snapshot of one moment in time.",
    twin: "Versioned audit trail: every probability move is logged in hypothesis history.",
  },
  {
    dimension: "What it catches",
    screen: "Obvious deal-breakers before you spend diligence time.",
    twin: "Slow thesis drift: a submarket turning, a permit pipeline stalling, a loan rolling into special servicing.",
  },
] as const;

const WORKFLOW_STEPS = [
  {
    step: "1",
    title: "Structured Screen",
    tag: "~60 seconds",
    icon: ShieldAlert,
    accent: "border-l-amber-500",
    iconClass: "text-amber-600",
    description:
      "Describe a concrete, publicly documented deal — target, asset class, market, optional thesis angle and public URLs. The screener runs a bounded batch of public-web searches and returns an adversarial memo.",
    artifact: "Verdict · conviction 0–100 · red flags · proposed hypotheses · public citations",
  },
  {
    step: "2",
    title: "Promote to Twin",
    tag: "Persistent dossier",
    icon: Building2,
    accent: "border-l-zinc-400",
    iconClass: "text-zinc-600",
    description:
      "Pick the hypotheses and suggested monitors worth tracking. The screen is promoted into a persistent Deal Digital Twin — publicly readable at /twins/[slug] — with calibrated starting probabilities and breach thresholds.",
    artifact: "Named hypotheses · above / below thresholds · always-on monitor definitions",
  },
  {
    step: "3",
    title: "Always-On Monitor",
    tag: "Continuous public web",
    icon: Radar,
    accent: "border-l-zinc-400",
    iconClass: "text-zinc-600",
    description:
      "Public monitors run on their configured cadence (1h / 6h / 1d / 1w) across permits, zoning dockets, SEC filings, CMBS notices, hiring velocity, and local press — logging each matching signal to the twin's event timeline.",
    artifact: "Timestamped public events, each linked to its citation",
  },
  {
    step: "4",
    title: "Hypothesis Probability Update",
    tag: "Bayesian revision",
    icon: FlaskConical,
    accent: "border-l-emerald-500",
    iconClass: "text-emerald-600",
    description:
      "Incoming signals are triaged against active hypotheses. Only genuinely affected hypotheses are revised — each update carries a new probability, an evidence summary, and an immutable history point.",
    artifact: "Revised probability (0.00–1.00) with cited rationale",
  },
  {
    step: "5",
    title: "Breach Alert & IC Brief",
    tag: "Decision trigger",
    icon: Bell,
    accent: "border-l-red-500",
    iconClass: "text-red-600",
    description:
      "When a hypothesis crosses its breach threshold in the defined direction (above or below), the twin flags a breach and compiles an Investment Committee brief: thesis status, breached hypotheses, evidence, and recommended next actions.",
    artifact: "Breach status + IC brief (also deliverable as alerts and digests)",
  },
] as const;

const DEAL_TYPES = [
  {
    name: "Single-Asset Acquisition",
    focus: "Buying one operating property — office, multifamily, industrial, or retail.",
    hooks: "Deeds, tax rolls, permits, public listings, property-level CMBS data.",
  },
  {
    name: "Development / Land",
    focus: "Ground-up construction or an entitled land play.",
    hooks: "Permits, zoning dockets, site plans, utility interconnection queues.",
  },
  {
    name: "Adaptive Reuse / Conversion",
    focus: "Converting an existing building to a new use, e.g. office to residential.",
    hooks: "Zoning / landmark dockets, permits, abatement filings, housing agency records.",
  },
  {
    name: "Public REIT M&A / Take-Private",
    focus: "Acquiring or taking private a listed REIT or public real estate company.",
    hooks: "SEC / EDGAR filings, earnings calls, activist letters, proxy filings.",
  },
  {
    name: "Distressed Debt / CMBS",
    focus: "Buying, restructuring, or foreclosing on delinquent loans or CMBS notes.",
    hooks: "Special servicing notices, trustee filings, foreclosure dockets, loan tapes.",
  },
] as const;

const STRATEGIES = [
  {
    name: "Core",
    detail:
      "Stabilized assets, low leverage, steady income. Minimal capex; return is mostly cash yield.",
  },
  {
    name: "Core-Plus",
    detail:
      "Mostly stabilized with light lease-up, modest capex, or modest leverage. Yield plus modest growth.",
  },
  {
    name: "Value-Add",
    detail:
      "Active repositioning — lease-up, renovation, management turnaround. Return comes from NOI growth and re-rating.",
  },
  {
    name: "Opportunistic",
    detail:
      "Development, major conversion, distressed buys, heavy leverage. Highest risk; return depends on execution and exit timing.",
  },
  {
    name: "Credit / Debt",
    detail:
      "Lending or buying notes / CMBS. Return is coupon plus principal recovery, governed by collateral coverage rather than appreciation.",
  },
] as const;

const CAPITAL_ROLES = [
  {
    name: "Equity Buyer",
    icon: Briefcase,
    accent: "border-l-emerald-500",
    iconClass: "text-emerald-600",
    detail:
      "Owns the full upside and downside. Cares about basis, NOI growth, exit cap rate, and downside protection.",
  },
  {
    name: "Lender / Note Buyer",
    icon: Banknote,
    accent: "border-l-sky-500",
    iconClass: "text-sky-600",
    detail:
      "Paid first with capped upside. Cares about debt service coverage, collateral value, borrower distress, and recovery.",
  },
  {
    name: "JV Partner",
    icon: Users,
    accent: "border-l-zinc-400",
    iconClass: "text-zinc-600",
    detail:
      "Shares capital and control. Cares about alignment, promote waterfalls, capital calls, and governance.",
  },
  {
    name: "Skeptic / Short",
    icon: Crosshair,
    accent: "border-l-amber-500",
    iconClass: "text-amber-600",
    detail:
      "Wants the thesis to break. Cares about red flags, deteriorating fundamentals, comps, and distress signals.",
  },
] as const;

const HYPOTHESIS_TESTS = [
  {
    number: "1",
    title: "Decision-Relevant",
    icon: Target,
    detail:
      "If the answer would not change how you price, underwrite, or proceed, it is trivia — not a hypothesis.",
  },
  {
    number: "2",
    title: "Falsifiable",
    icon: FlaskConical,
    detail:
      "Names a concrete metric, threshold, and timeframe (“submarket vacancy above 22% by Q4 2026”), so it can resolve true or false.",
  },
  {
    number: "3",
    title: "Observable in Public Data",
    icon: Globe,
    detail:
      "Evidence must be discoverable in permits, filings, dockets, tax rolls, or public press — never private rent rolls or leaked documents.",
  },
  {
    number: "4",
    title: "Tied to Deal & Role",
    icon: Link2,
    detail:
      "Anchored to the specific asset and market — and to your seat, since the same fact cuts differently for a note buyer vs. an equity owner.",
  },
] as const;

const COVERAGE = [
  {
    name: "Single-Asset Acquisition",
    icon: Building2,
    focus: "One operating property — office, multifamily, industrial, or retail.",
    shows: [
      "Deed / transfer history and public tax assessments",
      "Municipal permits: roofs, façades, HVAC, tenant build-outs",
      "Public listing data and submarket comps",
      "REIT earnings commentary and property-level CMBS loan data",
      "Local press on anchor tenants and closures",
    ],
    cannot: [
      "Private rent rolls and tenant-by-tenant credit",
      "Non-public trailing operating statements (T-12s)",
      "Side letters, TI allowances, early termination rights",
      "Private lender covenants and equity waterfall terms",
    ],
  },
  {
    name: "Development / Land",
    icon: MapPin,
    focus: "Ground-up construction or an entitled land play.",
    shows: [
      "Building permits, plan approvals, and site-plan filings",
      "Zoning dockets, variances, and comprehensive-plan changes",
      "Utility interconnection queue status and capacity",
      "Public incentive packages and infrastructure commitments",
      "DOT / traffic, flood, and environmental records",
    ],
    cannot: [
      "Land-seller motivation and off-market price expectations",
      "Private pro formas and hard / soft cost bids",
      "Private capital stack, preferred equity, and mezzanine terms",
      "Unrecorded easements and private due-diligence findings",
    ],
  },
  {
    name: "Adaptive Reuse / Conversion",
    icon: Repeat,
    focus: "Converting an existing building to a new use, e.g. office to residential.",
    shows: [
      "Zoning, landmark, and planning commission dockets",
      "Building permits and construction filings",
      "Public tax abatement applications (e.g. NYC 467-m)",
      "Housing agency filings and affordability commitments",
      "Public incentive terms and local conversion policy",
    ],
    cannot: [
      "Actual as-is building condition and remediation costs",
      "Private structural, mechanical, and environmental reports",
      "Specific private conversion economics and financing terms",
      "Private leases, remaining terms, and termination options",
    ],
  },
  {
    name: "Public REIT M&A / Take-Private",
    icon: Landmark,
    focus: "Acquiring or taking private a listed REIT or public real estate company.",
    shows: [
      "SEC / EDGAR filings: 8-K, 10-K / 10-Q, DEFM14A, SC 13D / 13G",
      "Earnings call commentary, guidance, and same-store metrics",
      "Activist letters, proxy fights, and press coverage",
      "Public portfolio metrics: occupancy, NOI, disclosed cap rates",
      "Trading multiples: P/FFO and public NAV estimates",
    ],
    cannot: [
      "Private diligence findings and internal valuations",
      "Non-public management projections and budgets",
      "Unannounced bidder interest or board negotiations",
      "Asset-level private leases and debt covenants",
    ],
  },
  {
    name: "Distressed Debt / CMBS",
    icon: Banknote,
    focus: "Buying, restructuring, or foreclosing on delinquent loans or CMBS notes.",
    shows: [
      "CMBS special servicing, delinquency, and trustee notices",
      "Loan-level tape data and monthly remittance reports",
      "Foreclosure, lis pendens, and bankruptcy dockets",
      "Appraisal reduction / revaluation disclosures",
      "Public auction and bid results",
    ],
    cannot: [
      "Private borrower financials and actual property cash flows",
      "Full loan documents and non-public covenants",
      "Servicer resolution strategy and excluded assets",
      "Prices of privately negotiated note trades",
    ],
  },
] as const;

const GLOSSARY = [
  {
    term: "NOI",
    expansion: "Net Operating Income",
    definition:
      "Property revenue (rents, recoveries, other income) minus operating expenses (taxes, insurance, utilities, management, repairs) — before debt service and capex. The numerator of most CRE valuation math.",
  },
  {
    term: "Cap Rate",
    expansion: "Capitalization Rate",
    definition:
      "NOI divided by price or value: the unlevered yield an investor accepts on a property. Higher cap rate signals higher perceived risk or a lower price; cap-rate expansion is a valuation headwind for owners.",
  },
  {
    term: "Basis",
    expansion: "Cost Basis / per SF or Unit",
    definition:
      "Your all-in cost to acquire (plus capex), in total or per square foot / per unit. A low basis relative to replacement cost or peers signals margin and downside protection.",
  },
  {
    term: "LOI",
    expansion: "Letter of Intent",
    definition:
      "A typically non-binding term sheet covering price, diligence period, contingencies, and timeline before a definitive purchase contract. A public LOI signals momentum, not a closed deal.",
  },
  {
    term: "IC",
    expansion: "Investment Committee",
    definition:
      "The internal governance body that approves acquisitions, dispositions, and capital commitments. An IC brief distills thesis, risks, and mitigants into a go / no-go memo.",
  },
  {
    term: "CMBS Special Servicing",
    expansion: "Commercial Mortgage-Backed Securities",
    definition:
      "When a loan in a CMBS trust becomes troubled, it is transferred to a special servicer who works out or forecloses it. Special servicing notices disclose loan stress publicly and feed default and recovery analysis.",
  },
  {
    term: "Concessions",
    expansion: "Leasing giveaways",
    definition:
      "Landlord incentives such as free rent, reduced rent, or TI allowances used to attract or retain tenants. Rising concessions signal soft demand even when headline face rents hold.",
  },
  {
    term: "NNN",
    expansion: "Triple-Net Lease",
    definition:
      "A lease where the tenant reimburses property taxes, insurance, and maintenance (CAM), so the landlord nets cleaner, more bond-like cash flow. Common in retail and net-lease industrial and office.",
  },
  {
    term: "GLA",
    expansion: "Gross Leasable Area",
    definition:
      "The square footage tenants actually occupy and pay rent on — excluding common area, parking, and mechanical space. The denominator of per-SF underwriting: rent/SF, basis/SF.",
  },
  {
    term: "AMI",
    expansion: "Area Median Income",
    definition:
      "Median household income for a metro area, as defined by HUD. Used to set affordable-housing income limits and to govern incentive, abatement, and density-bonus programs.",
  },
  {
    term: "By-Right vs. Special Exception",
    expansion: "Entitlement path",
    definition:
      "By-right development complies with current zoning and proceeds without a discretionary vote. A special exception (or variance / rezoning) requires public hearings and discretionary approval — more time, cost, and political risk.",
  },
  {
    term: "467-m",
    expansion: "NYC Office-to-Residential Tax Abatement",
    definition:
      "New York City’s conversion tax abatement (enacted 2024): long-term property-tax exemptions for eligible office-to-residential conversions that set aside affordable units. Public filings reveal the pipeline; eligibility and abatement sizing still require private diligence.",
  },
  {
    term: "Revaluation",
    expansion: "Appraisal Reduction / Re-Appraisal",
    definition:
      "A fresh valuation of a property or CMBS collateral interest, often triggered by distress, lease rollover, or servicer action. Appraisal reductions raise loan LTV concerns and are a public disclosure event in CMBS trusts.",
  },
] as const;

const FAQS = [
  {
    question: "Why is Shadowbook 100% public data only?",
    answer:
      "So every screen, twin, and citation stays verifiable and shareable. Public-only removes the compliance and legal risk of handling non-public material, eliminates NDAs and private data rooms, and means anyone can open the cited URL and check the evidence. It also enforces honesty: when a thesis depends on private information, Shadowbook discloses the gap instead of pretending to know it.",
  },
  {
    question: "Why are there no file uploads (and why are email attachments rejected)?",
    answer:
      "Uploading rent rolls, T-12s, or loan documents would turn Shadowbook into a private document sink and inject confidential data into a public workspace. There are zero upload fields anywhere in the product, and inbound email attachments are always auto-rejected. If a document is already public, point the screener at its HTTP/HTTPS URL instead.",
  },
  {
    question: "How does Shadowbook differ from general AI chat (ChatGPT/Claude)?",
    answer:
      "General chat answers a prompt once and forgets it. Shadowbook applies a structured CRE ontology (deal type, strategy, capital role), searches public sources in a bounded batch, requires citations, and outputs adversarial red flags plus falsifiable hypotheses. Once promoted, those hypotheses are not forgotten either: always-on monitors keep triaging new public signals, revising probabilities, and flagging threshold breaches.",
  },
  {
    question: "How does Shadowbook differ from CoStar, Green Street, or Trepp?",
    answer:
      "Those are data and research platforms built on proprietary listings, transactions, and CMBS tapes — you query them manually. Shadowbook is a public-data agent that runs a repeatable red-team workflow over public web results, filings, permits, and dockets, and keeps an auditable hypothesis ledger over time. It does not replace those datasets; it automates the adversarial diligence loop around them.",
  },
  {
    question: "Why are all screens and twins publicly readable (no private accounts)?",
    answer:
      "The workspace is designed as a public, URL-addressable showcase: every screen run and Deal Digital Twin can be opened and audited without an account, and read-only views are open to everyone. Only paid triggers — running a new screen, promoting a screen to a twin, or deep research — require the shared access code.",
  },
  {
    question:
      "Why does Shadowbook reject bare market names like “Austin industrial” or bare tickers like “Prologis”?",
    answer:
      "A red-team memo needs something falsifiable to test. A bare market name or ticker describes a category, not a deal — there is no specific asset, basis, timing, or thesis angle, so the output collapses into generic commentary. Enter a concrete target instead, such as “420k SF Class-A industrial logistics park in North Austin, TX” or “Prologis (PLD) take-private of a Sun Belt logistics portfolio”, with an optional thesis angle and public URLs.",
  },
] as const;

function SectionHeading({
  number,
  title,
  description,
}: {
  number: string;
  title: string;
  description?: string;
}) {
  return (
    <div className="space-y-1 border-b border-border pb-2.5">
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
          {number}
        </span>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      </div>
      {description ? (
        <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground sm:text-sm">
          {description}
        </p>
      ) : null}
    </div>
  );
}

function Bullet({
  children,
  dotClass = "bg-muted-foreground/50",
}: {
  children: React.ReactNode;
  dotClass?: string;
}) {
  return (
    <li className="flex gap-2">
      <span className={`mt-1.5 h-1 w-1 shrink-0 rounded-full ${dotClass}`} />
      <span>{children}</span>
    </li>
  );
}

export default function GuidePage() {
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      {/* Compact page header */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <BookOpen className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
              Shadowbook Field Guide
            </h1>
            <Badge variant="outline" className="font-mono text-[10px] uppercase tracking-wider">
              100% Public Data
            </Badge>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground sm:text-sm">
            How a 60-second red-team screen becomes an always-on Deal Digital Twin — the deal
            ontology behind it, what public data can and cannot show, and plain-English CRE terms.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/screen"
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            Run a Screen
          </Link>
          <Link
            href="/"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
            Browse Twins
          </Link>
        </div>
      </header>

      {/* Public Workspace Notice */}
      <div
        role="note"
        aria-label="Public workspace notice"
        className="flex items-start gap-2.5 rounded-lg border border-amber-200 border-l-2 border-l-amber-500 bg-amber-50/60 px-3.5 py-2.5"
      >
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-900">
            Public Workspace Notice
          </p>
          <p className="text-xs leading-relaxed text-amber-950 sm:text-[13px]">
            100% public workspace — Shadowbook is strictly for publicly documented deals and
            hypothetical screening. All screens and twins are publicly readable. Never enter
            confidential off-market terms or private borrower/seller data.
          </p>
        </div>
      </div>

      {/* Mobile jump pills */}
      <nav aria-label="Guide sections" className="flex gap-1.5 overflow-x-auto pb-1 lg:hidden">
        {SECTIONS.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground/70">
              {section.number}
            </span>
            {section.label}
          </a>
        ))}
      </nav>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_13rem] lg:items-start lg:gap-8">
        <div className="min-w-0 space-y-9">
          {/* 1. Screen vs. Deal Digital Twin */}
          <section id="screen-vs-twin" className="scroll-mt-24 space-y-3 lg:scroll-mt-20">
            <SectionHeading
              number="01"
              title="Screen vs. Deal Digital Twin"
              description="Two artifacts, two jobs. The screen is an adversarial snapshot; the twin is a monitored thesis with a memory."
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <Card className="border-l-2 border-l-amber-500">
                <CardHeader className="p-4 pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="flex items-center gap-2 text-base">
                      <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                      60-Second Red-Team Screen
                    </CardTitle>
                    <Badge variant="warning" className="shrink-0 font-mono text-[10px] uppercase">
                      One-shot
                    </Badge>
                  </div>
                  <CardDescription className="text-xs">
                    A single adversarial pass over public data, before you commit diligence time.
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0">
                  <ul className="space-y-1.5 text-xs leading-relaxed text-muted-foreground">
                    <Bullet dotClass="bg-amber-500">
                      <strong className="font-medium text-foreground">
                        Verdict &amp; conviction
                      </strong>{" "}
                      — proceed / caution / pass plus a 0–100 conviction score.
                    </Bullet>
                    <Bullet dotClass="bg-amber-500">
                      <strong className="font-medium text-foreground">Red flags</strong> — ranked
                      high / medium / low, each with a public citation.
                    </Bullet>
                    <Bullet dotClass="bg-amber-500">
                      <strong className="font-medium text-foreground">Proposed hypotheses</strong> —
                      3–4 falsifiable theses with initial probabilities.
                    </Bullet>
                    <Bullet dotClass="bg-amber-500">
                      <strong className="font-medium text-foreground">Suggested monitors</strong> —
                      public-web queries worth watching if you promote the deal.
                    </Bullet>
                  </ul>
                </CardContent>
              </Card>

              <Card className="border-l-2 border-l-emerald-500">
                <CardHeader className="p-4 pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Building2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                      Deal Digital Twin
                    </CardTitle>
                    <Badge variant="success" className="shrink-0 font-mono text-[10px] uppercase">
                      Always-on
                    </Badge>
                  </div>
                  <CardDescription className="text-xs">
                    A persistent, publicly readable dossier that keeps testing the thesis.
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0">
                  <ul className="space-y-1.5 text-xs leading-relaxed text-muted-foreground">
                    <Bullet dotClass="bg-emerald-500">
                      <strong className="font-medium text-foreground">Hypothesis tracking</strong> —
                      probabilities (0.00–1.00) with breach thresholds and direction.
                    </Bullet>
                    <Bullet dotClass="bg-emerald-500">
                      <strong className="font-medium text-foreground">Always-on monitors</strong> —
                      scheduled public-web queries feeding an event timeline.
                    </Bullet>
                    <Bullet dotClass="bg-emerald-500">
                      <strong className="font-medium text-foreground">Event triage</strong> —
                      severity, materiality, and evidence summaries per signal.
                    </Bullet>
                    <Bullet dotClass="bg-emerald-500">
                      <strong className="font-medium text-foreground">
                        Breach alerts &amp; IC brief
                      </strong>{" "}
                      — flag when a thesis breaks, with the full audit trail.
                    </Bullet>
                  </ul>
                </CardContent>
              </Card>
            </div>

            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[600px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                      <th className="px-3.5 py-2 font-medium">Dimension</th>
                      <th className="px-3.5 py-2 font-medium">60-Second Screen</th>
                      <th className="px-3.5 py-2 font-medium">Deal Digital Twin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {COMPARISON_ROWS.map((row) => (
                      <tr key={row.dimension} className="align-top">
                        <th
                          scope="row"
                          className="whitespace-nowrap px-3.5 py-2.5 font-medium text-foreground"
                        >
                          {row.dimension}
                        </th>
                        <td className="px-3.5 py-2.5 leading-relaxed text-muted-foreground">
                          {row.screen}
                        </td>
                        <td className="px-3.5 py-2.5 leading-relaxed text-muted-foreground">
                          {row.twin}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </section>

          {/* 2. How Shadowbook Works End-to-End */}
          <section id="workflow" className="scroll-mt-24 space-y-3 lg:scroll-mt-20">
            <SectionHeading
              number="02"
              title="How Shadowbook Works End-to-End"
              description="Five steps from a one-shot screen to a living, monitored thesis."
            />

            <ol className="space-y-2.5">
              {WORKFLOW_STEPS.map((step) => {
                const Icon = step.icon;
                return (
                  <li
                    key={step.step}
                    className={`flex items-start gap-3 rounded-lg border border-border border-l-2 ${step.accent} bg-card p-3.5 shadow-xs sm:p-4`}
                  >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-xs font-semibold tabular-nums text-foreground">
                      {step.step}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <Icon
                          className={`h-3.5 w-3.5 shrink-0 ${step.iconClass}`}
                          aria-hidden="true"
                        />
                        <h3 className="text-sm font-semibold tracking-tight">{step.title}</h3>
                        <Badge
                          variant="outline"
                          className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground"
                        >
                          {step.tag}
                        </Badge>
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                        {step.description}
                      </p>
                      <p className="flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground">
                        <FileText className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>{step.artifact}</span>
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          {/* 3. Deal Ontology */}
          <section id="ontology" className="scroll-mt-24 space-y-4 lg:scroll-mt-20">
            <SectionHeading
              number="03"
              title="Deal Ontology"
              description="Every deal is framed on three axes — Deal Type, Strategy, and Capital Role. Together they tell the agent which public evidence matters and which direction helps or hurts."
            />

            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold tracking-tight">Deal Types</h3>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  5 in v1
                </span>
              </div>
              <Card className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                        <th className="px-3.5 py-2 font-medium">Deal Type</th>
                        <th className="px-3.5 py-2 font-medium">What it covers</th>
                        <th className="px-3.5 py-2 font-medium">Typical public hooks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {DEAL_TYPES.map((dealType) => (
                        <tr key={dealType.name} className="align-top">
                          <th
                            scope="row"
                            className="whitespace-nowrap px-3.5 py-2.5 font-medium text-foreground"
                          >
                            {dealType.name}
                          </th>
                          <td className="px-3.5 py-2.5 leading-relaxed text-muted-foreground">
                            {dealType.focus}
                          </td>
                          <td className="px-3.5 py-2.5 leading-relaxed text-muted-foreground">
                            {dealType.hooks}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>

            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold tracking-tight">Strategies</h3>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  5 in v1
                </span>
              </div>
              <Card className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                        <th className="px-3.5 py-2 font-medium">Strategy</th>
                        <th className="px-3.5 py-2 font-medium">
                          Return engine &amp; risk posture
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {STRATEGIES.map((strategy) => (
                        <tr key={strategy.name} className="align-top">
                          <th
                            scope="row"
                            className="whitespace-nowrap px-3.5 py-2.5 font-medium text-foreground"
                          >
                            {strategy.name}
                          </th>
                          <td className="px-3.5 py-2.5 leading-relaxed text-muted-foreground">
                            {strategy.detail}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>

            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold tracking-tight">Capital Roles</h3>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  4 in v1
                </span>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {CAPITAL_ROLES.map((role) => {
                  const Icon = role.icon;
                  return (
                    <div
                      key={role.name}
                      className={`rounded-lg border border-border border-l-2 ${role.accent} bg-card p-3.5 shadow-xs`}
                    >
                      <div className="flex items-center gap-2">
                        <Icon className={`h-4 w-4 shrink-0 ${role.iconClass}`} aria-hidden="true" />
                        <h4 className="text-sm font-semibold tracking-tight">{role.name}</h4>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {role.detail}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex items-start gap-2.5 rounded-lg border border-sky-200 border-l-2 border-l-sky-500 bg-sky-50/50 p-3.5">
              <Compass className="mt-0.5 h-4 w-4 shrink-0 text-sky-700" aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-semibold text-sky-950">
                  Why role &amp; strategy orient risk
                </p>
                <p className="text-xs leading-relaxed text-sky-950/90 sm:text-[13px]">
                  The same public fact is a tailwind for one seat and a headwind for another. Rising
                  CMBS distress is a{" "}
                  <strong className="font-semibold">tailwind for a distressed note buyer</strong> —
                  more supply, lower note prices, higher yields — and a{" "}
                  <strong className="font-semibold">headwind for a stabilized equity owner</strong>{" "}
                  — refinancing walls, mark-to-market pressure, and exit cap-rate expansion.
                  Strategy sharpens the lens further: a value-add operator watches permitting and
                  lease-up velocity, while a core owner watches tenant credit and rollover.
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold tracking-tight">
                The 4-Part Hypothesis Quality Test
              </h3>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {HYPOTHESIS_TESTS.map((test) => {
                  const Icon = test.icon;
                  return (
                    <div
                      key={test.number}
                      className="rounded-lg border border-border border-l-2 border-l-emerald-500 bg-card p-3.5 shadow-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-[10px] font-semibold tabular-nums text-muted-foreground">
                          {test.number}
                        </span>
                        <Icon className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                        <h4 className="text-sm font-semibold tracking-tight">{test.title}</h4>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {test.detail}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            <Card className="overflow-hidden">
              <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                <div className="space-y-1 p-3.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-red-900">
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-red-600" aria-hidden="true" />
                    Too vague to track
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    “Austin office demand is weak.”
                  </p>
                </div>
                <div className="space-y-1 p-3.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
                    <CheckCircle2
                      className="h-3.5 w-3.5 shrink-0 text-emerald-600"
                      aria-hidden="true"
                    />
                    Falsifiable &amp; observable
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    “Class B Austin CBD asking rent falls below $38/SF by Q3 2026” — observable in
                    public listing data and REIT commentary.
                  </p>
                </div>
              </div>
            </Card>
          </section>

          {/* 4. Supported v1 Deal Types: Public Data Coverage */}
          <section id="deal-types" className="scroll-mt-24 space-y-3 lg:scroll-mt-20">
            <SectionHeading
              number="04"
              title="Supported v1 Deal Types: Public Data Coverage"
              description="Each v1 deal type separates what public data shows well from what it cannot show. The gaps are where conviction is discounted and coverage limitations are disclosed."
            />

            <div className="space-y-2.5">
              {COVERAGE.map((item) => {
                const Icon = item.icon;
                return (
                  <Card key={item.name} className="overflow-hidden">
                    <CardHeader className="border-b border-border bg-muted/30 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <CardTitle className="flex items-center gap-2 text-sm">
                          <Icon
                            className="h-4 w-4 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          {item.name}
                        </CardTitle>
                        <Badge
                          variant="outline"
                          className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground"
                        >
                          v1
                        </Badge>
                      </div>
                      <CardDescription className="text-xs">{item.focus}</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-0 p-0 sm:grid-cols-2">
                      <div className="space-y-1.5 border-b border-border p-3.5 sm:border-r sm:border-b-0">
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-800">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          Public data shows well
                        </p>
                        <ul className="space-y-1 text-xs leading-relaxed text-muted-foreground">
                          {item.shows.map((line) => (
                            <Bullet key={line} dotClass="bg-emerald-500">
                              {line}
                            </Bullet>
                          ))}
                        </ul>
                      </div>
                      <div className="space-y-1.5 p-3.5">
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-800">
                          <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          Public data cannot show
                        </p>
                        <ul className="space-y-1 text-xs leading-relaxed text-muted-foreground">
                          {item.cannot.map((line) => (
                            <Bullet key={line} dotClass="bg-amber-500">
                              {line}
                            </Bullet>
                          ))}
                        </ul>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            <p className="rounded-md border border-dashed border-border bg-muted/30 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
              <strong className="font-medium text-foreground">No hidden gaps:</strong> when public
              sources cannot answer a question, the screener states the coverage limitation in the
              thesis summary and lowers the conviction score instead of fabricating evidence.
            </p>
          </section>

          {/* 5. Plain-English REPE Glossary */}
          <section id="glossary" className="scroll-mt-24 space-y-3 lg:scroll-mt-20">
            <SectionHeading
              number="05"
              title="Plain-English REPE Glossary"
              description="The 13 terms you need to read a red-team memo, a Deal Digital Twin, or an IC brief without a finance degree."
            />

            <dl className="grid gap-2.5 sm:grid-cols-2">
              {GLOSSARY.map((entry) => (
                <div
                  key={entry.term}
                  className="rounded-lg border border-border bg-card p-3.5 shadow-xs"
                >
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <dt className="text-sm font-semibold tracking-tight text-foreground">
                      {entry.term}
                    </dt>
                    <span className="text-[11px] text-muted-foreground">{entry.expansion}</span>
                  </div>
                  <dd className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {entry.definition}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          {/* 6. Frequently Asked Questions */}
          <section id="faq" className="scroll-mt-24 space-y-3 lg:scroll-mt-20">
            <SectionHeading
              number="06"
              title="Frequently Asked Questions"
              description="Design choices people ask about first — and why they exist."
            />

            <Card className="divide-y divide-border overflow-hidden">
              {FAQS.map((faq, index) => (
                <div key={faq.question} className="flex gap-3 p-3.5 sm:p-4">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-[10px] font-semibold tabular-nums text-muted-foreground">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <div className="min-w-0 space-y-1">
                    <h3 className="text-sm font-semibold tracking-tight">{faq.question}</h3>
                    <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                      {faq.answer}
                    </p>
                  </div>
                </div>
              ))}
            </Card>
          </section>

          {/* 7. Next Step CTA */}
          <section
            aria-label="Next step"
            className="rounded-lg border border-border border-l-2 border-l-primary bg-card p-4 shadow-xs sm:p-5"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <h2 className="text-base font-semibold tracking-tight">
                  Ready to put the guide to work?
                </h2>
                <p className="max-w-lg text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                  Run a 60-second public-data red-team screen on a concrete deal, or browse the
                  showcase Deal Digital Twins and their tracked hypotheses.
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:shrink-0 sm:flex-row">
                <Link
                  href="/screen"
                  className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                  Run a Public Deal Screen
                </Link>
                <Link
                  href="/"
                  className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                  Browse Deal Twins
                </Link>
              </div>
            </div>
          </section>
        </div>

        {/* Desktop sticky section TOC */}
        <aside className="hidden self-start lg:sticky lg:top-20 lg:block">
          <nav aria-label="On this page" className="rounded-lg border border-border bg-card p-3">
            <p className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              On this page
            </p>
            <ul className="space-y-0.5">
              {SECTIONS.map((section) => (
                <li key={section.id}>
                  <a
                    href={`#${section.id}`}
                    className="flex items-baseline gap-2 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground/70">
                      {section.number}
                    </span>
                    <span>{section.label}</span>
                  </a>
                </li>
              ))}
            </ul>
            <div className="mt-3 space-y-1.5 border-t border-border px-2 pt-2.5">
              <p className="text-[11px] leading-snug text-muted-foreground">
                Public data only. Every screen and twin is publicly readable.
              </p>
              <Link
                href="/screen"
                className="inline-flex items-center gap-1 text-xs font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Try the Screener
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            </div>
          </nav>
        </aside>
      </div>
    </div>
  );
}
