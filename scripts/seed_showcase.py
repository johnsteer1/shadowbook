#!/usr/bin/env python3
"""Idempotent 100% public-data Showcase seeder for Shadowbook.

Usage:
    cd apps/api && uv run python ../../scripts/seed_showcase.py
"""

from __future__ import annotations

import asyncio
import sys
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

# Allow running directly from repo root or apps/api via uv run.
_REPO_ROOT = Path(__file__).resolve().parent.parent
_API_SRC = _REPO_ROOT / "apps" / "api" / "src"
if str(_API_SRC) not in sys.path:
    sys.path.insert(0, str(_API_SRC))

from shadowbook.db.models import (  # noqa: E402
    AgentRun,
    AltDataSnapshot,
    ApiUsageLedger,
    Event,
    Feedback,
    Hypothesis,
    HypothesisHistory,
    Monitor,
    PublicEntity,
    Twin,
)
from shadowbook.db.session import dispose_engine, get_session_factory  # noqa: E402
from shadowbook.schemas.screener import (  # noqa: E402
    ProposedHypothesis,
    PublicCitation,
    RedFlagItem,
    ScreenerReport,
    SuggestedMonitor,
)

_SEED_NS = uuid.UUID("a3f5c8e2-4b91-4d70-9c11-7e2b9104d5a8")
# Fixed advisory lock key dedicated to serializing concurrent showcase seeding on Postgres.
_SHOWCASE_SEED_LOCK_KEY = 738_219_402


def _det_uuid(key: str) -> uuid.UUID:
    """Return a deterministic UUIDv5 for idempotent seeding."""
    return uuid.uuid5(_SEED_NS, key)


@dataclass(slots=True)
class SeedSummary:
    """Summary of records created vs already present during a seed run."""

    twins_created: int = 0
    hypotheses_created: int = 0
    hypothesis_history_created: int = 0
    monitors_created: int = 0
    events_created: int = 0
    public_entities_created: int = 0
    alt_data_snapshots_created: int = 0
    agent_runs_created: int = 0
    api_usage_ledger_created: int = 0
    feedback_created: int = 0


PUBLIC_ENTITIES_DATA: list[dict[str, Any]] = [
    {
        "slug": "prologis-pld",
        "name": "Prologis, Inc.",
        "entity_type": "reit",
        "ticker": "PLD",
        "cik": "0001045609",
        "market": "Austin, TX",
        "website_url": "https://www.prologis.com",
        "attributes_json": {
            "sector": "Industrial",
            "sec_edgar_url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045609",
            "hq": "San Francisco, CA",
        },
    },
    {
        "slug": "digital-realty-dlr",
        "name": "Digital Realty Trust, Inc.",
        "entity_type": "reit",
        "ticker": "DLR",
        "cik": "0001297996",
        "market": "Northern Virginia",
        "website_url": "https://www.digitalrealty.com",
        "attributes_json": {
            "sector": "Data Center",
            "sec_edgar_url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001297996",
            "hq": "Austin, TX",
        },
    },
    {
        "slug": "avalonbay-avb",
        "name": "AvalonBay Communities, Inc.",
        "entity_type": "reit",
        "ticker": "AVB",
        "cik": "0000915912",
        "market": "Charlotte, NC",
        "website_url": "https://www.avalonbay.com",
        "attributes_json": {
            "sector": "Multifamily",
            "sec_edgar_url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000915912",
            "hq": "Arlington, VA",
        },
    },
    {
        "slug": "bxp-boston-properties",
        "name": "BXP, Inc.",
        "entity_type": "reit",
        "ticker": "BXP",
        "cik": "0001037540",
        "market": "New York, NY",
        "website_url": "https://www.bxp.com",
        "attributes_json": {
            "sector": "Office",
            "sec_edgar_url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001037540",
            "hq": "Boston, MA",
        },
    },
    {
        "slug": "kimco-realty-kim",
        "name": "Kimco Realty Corporation",
        "entity_type": "reit",
        "ticker": "KIM",
        "cik": "0000879101",
        "market": "Phoenix, AZ",
        "website_url": "https://www.kimcorealty.com",
        "attributes_json": {
            "sector": "Retail",
            "sec_edgar_url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000879101",
            "hq": "Jericho, NY",
        },
    },
]


SHOWCASE_TWINS_DATA: list[dict[str, Any]] = [
    {
        "slug": "sunbelt-multifamily-charlotte",
        "name": "South End Commons Multifamily",
        "asset_class": "Multifamily",
        "market": "Charlotte, NC",
        "submarket": "South End / Rail Trail",
        "status": "active",
        "thesis_summary": (
            "Public-permit tracked Class-A transit-oriented multifamily acquisition thesis along "
            "the LYNX Blue Line. Monitoring Mecklenburg County multifamily permit velocity, "
            "public REIT concession commentary (AVB/MAA), and municipal tax reassessment filings."
        ),
        "public_address": "1800 South Blvd, Charlotte, NC 28203",
        "public_source_urls": [
            "https://www.charlottenc.gov/Growth-and-Development/Planning-and-Development",
            "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000915912",
        ],
        "metadata_json": {
            "public_unit_estimate": 310,
            "reference_reit": "AVB",
            "signal_focus": ["permits", "sec_filings", "hiring_velocity"],
        },
        "hypotheses": [
            {
                "title": "South End Class-A multifamily starts decelerate below 2,500 units/yr",
                "description": "Mecklenburg County multifamily building permits drop as construction debt tightens.",
                "category": "supply",
                "current_prob": 0.34,
                "breach_threshold": 0.40,
                "direction": "below",
                "status": "breached",
                "evidence_summary": (
                    "Three additional mid-rise residential permits cleared Mecklenburg County "
                    "plan review in the past 45 days, keeping 12-month deliveries elevated."
                ),
                "trajectory": [
                    (75, 0.58, "Initial public permit backlog showed sharp Q4 slowdown."),
                    (55, 0.51, "Two site plan approvals filed along South Tryon corridor."),
                    (35, 0.43, "Mecklenburg County monthly permit log exceeded 280 Class-A units."),
                    (14, 0.34, "Third mid-rise permit issued; breach threshold crossed."),
                ],
            },
            {
                "title": "Public Sunbelt REIT blended lease spreads stabilize above +0.5%",
                "description": "AVB and Sunbelt peers report declining concession weeks on quarterly calls.",
                "category": "demand",
                "current_prob": 0.61,
                "breach_threshold": 0.45,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "Latest Form 10-Q disclosures show renewal spreads holding near +2.1% while "
                    "new-lease concessions remain localized to lease-up submarkets."
                ),
                "trajectory": [
                    (70, 0.52, "Baseline from Q3 REIT supplemental disclosures."),
                    (
                        48,
                        0.56,
                        "BLS Charlotte metro professional services hiring ticked up +2.4% YoY.",
                    ),
                    (28, 0.59, "AVB investor update cited firmer occupancy in Southeast core."),
                    (10, 0.61, "Renewal retention held steady in latest public operating update."),
                ],
            },
            {
                "title": "Mecklenburg County reassessment keeps effective tax growth under 8%",
                "description": "Public tax assessor equalization avoids sharp operating expense shock.",
                "category": "regulatory",
                "current_prob": 0.68,
                "breach_threshold": 0.40,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "County budget hearings signal revenue-neutral rate adjustment discussions."
                ),
                "trajectory": [
                    (65, 0.64, "Initial county budget docket published."),
                    (42, 0.66, "Preliminary tax rate guidance signaled moderated millage."),
                    (20, 0.68, "Board of Commissioners minutes confirmed phased review."),
                ],
            },
        ],
        "monitors": [
            {
                "parallel_monitor_id": "mon_showcase_charlotte_permits",
                "name": "Charlotte South End Multifamily Permits",
                "query": "Mecklenburg County multifamily building permit rezoning South End Charlotte",
                "frequency": "1d",
            },
            {
                "parallel_monitor_id": "mon_showcase_charlotte_reit",
                "name": "Sunbelt Multifamily REIT Concessions (AVB/MAA)",
                "query": "AvalonBay MAA Charlotte apartment rent concessions occupancy 10-Q",
                "frequency": "1w",
            },
        ],
        "events": [
            {
                "external_id": "evt_showcase_charlotte_1",
                "source": "parallel_monitor",
                "severity": "alert",
                "title": "320-unit South Tryon multifamily building permit approved",
                "summary": (
                    "Mecklenburg County land use portal logged a new commercial residential permit "
                    "0.6 miles from South End Commons, pushing 12-month competing deliveries higher."
                ),
                "triage_status": "triaged",
                "days_ago": 14,
                "citations": [
                    {
                        "title": "Mecklenburg County Permit & Land Use Portal",
                        "url": "https://www.charlottenc.gov/Growth-and-Development/Planning-and-Development",
                        "excerpt": "Commercial building permit approved for 320 multifamily units on South Tryon St.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_charlotte_2",
                "source": "sec_edgar",
                "severity": "info",
                "title": "AvalonBay (AVB) Form 10-Q cites firm Southeast renewal retention",
                "summary": (
                    "Public quarterly filing notes Southeast expansion markets absorbing peak "
                    "deliveries faster than expected with renewal spreads above 2%."
                ),
                "triage_status": "triaged",
                "days_ago": 10,
                "citations": [
                    {
                        "title": "SEC EDGAR — AvalonBay Communities Form 10-Q",
                        "url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000915912",
                        "excerpt": "Same-store residential renewal lease rate changes remained positive at 2.1%.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_charlotte_3",
                "source": "public_brief",
                "severity": "watch",
                "title": "Charlotte metro financial services job postings rise 4.1% QoQ",
                "summary": (
                    "Public labor and corporate expansion announcements support Class-A renter "
                    "household formation across Uptown and South End."
                ),
                "triage_status": "triaged",
                "days_ago": 4,
                "citations": [
                    {
                        "title": "BLS Charlotte-Concord-Gastonia Metro Area Summary",
                        "url": "https://www.bls.gov/eag/eag.nc_charlotte_msa.htm",
                        "excerpt": "Professional and business services payrolls expanded year-over-year.",
                    }
                ],
            },
        ],
    },
    {
        "slug": "austin-industrial-logistics",
        "name": "North Tech Corridor Logistics Hub",
        "asset_class": "Industrial",
        "market": "Austin, TX",
        "submarket": "Round Rock / I-35 North",
        "status": "active",
        "thesis_summary": (
            "Last-mile and semiconductor-adjacent shallow-bay industrial thesis along the I-35 "
            "North corridor. Tracks Travis & Williamson County industrial permits, PLD quarterly "
            "Texas leasing commentary, and semiconductor supplier hiring announcements."
        ),
        "public_address": "2400 N Interstate 35, Round Rock, TX 78681",
        "public_source_urls": [
            "https://www.austintexas.gov/department/development-services",
            "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045609",
        ],
        "metadata_json": {
            "public_sf_estimate": 420000,
            "reference_reit": "PLD",
            "signal_focus": ["permits", "zoning", "hiring_velocity"],
        },
        "hypotheses": [
            {
                "title": "North Austin speculative industrial pipeline stays below 7% of inventory",
                "description": "Construction starts moderate in Williamson & Travis counties.",
                "category": "supply",
                "current_prob": 0.66,
                "breach_threshold": 0.45,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "Speculative bulk-warehouse groundbreakings fell 31% YoY in public municipal "
                    "permit records, tightening 2026 shallow-bay availability."
                ),
                "trajectory": [
                    (80, 0.54, "Initial pipeline elevated after 2024 speculative wave."),
                    (58, 0.59, "City of Round Rock commercial permit log showed slower starts."),
                    (32, 0.63, "Two proposed bulk industrial sites deferred platting."),
                    (9, 0.66, "Q1 permit volume confirmed 31% YoY decline in new spec starts."),
                ],
            },
            {
                "title": "Semiconductor ecosystem tenants absorb 1.2M+ SF along I-35 North",
                "description": "Taylor/Round Rock fabrication suppliers expand regional warehouse footprints.",
                "category": "demand",
                "current_prob": 0.74,
                "breach_threshold": 0.50,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "Public economic development filings show three equipment suppliers expanding "
                    "hiring and logistics operations in Williamson County."
                ),
                "trajectory": [
                    (72, 0.65, "Baseline semiconductor supply-chain buildout schedule."),
                    (45, 0.69, "Williamson County economic development incentive docket updated."),
                    (
                        22,
                        0.72,
                        "Two tier-1 equipment suppliers posted 180+ technical logistics roles.",
                    ),
                    (
                        6,
                        0.74,
                        "Public press release confirmed new 210k SF regional distribution lease.",
                    ),
                ],
            },
            {
                "title": "Prologis (PLD) Texas market rent growth remains positive YoY",
                "description": "Public industrial REIT filings confirm resilient infill asking rents.",
                "category": "capital_markets",
                "current_prob": 0.69,
                "breach_threshold": 0.45,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "PLD SEC filings highlight steady mark-to-market lease spreads across Texas "
                    "infill logistics clusters."
                ),
                "trajectory": [
                    (68, 0.62, "Baseline from prior quarterly industrial supplemental."),
                    (40, 0.66, "PLD earnings release noted improved customer tour velocity."),
                    (15, 0.69, "Mark-to-market spreads remained healthy on renewals."),
                ],
            },
        ],
        "monitors": [
            {
                "parallel_monitor_id": "mon_showcase_austin_ind_permits",
                "name": "Williamson & Travis Industrial Permits",
                "query": "Round Rock Pflugerville Austin industrial warehouse building permit site plan",
                "frequency": "1d",
            },
            {
                "parallel_monitor_id": "mon_showcase_austin_semi",
                "name": "Central Texas Semiconductor Supplier Leases",
                "query": "Williamson County Taylor semiconductor supplier logistics lease expansion",
                "frequency": "1d",
            },
        ],
        "events": [
            {
                "external_id": "evt_showcase_austin_1",
                "source": "parallel_monitor",
                "severity": "info",
                "title": "Speculative warehouse permit filings fall 31% YoY in North Austin",
                "summary": (
                    "Public building permit logs across Round Rock and Pflugerville indicate "
                    "developers are pausing unleased 300k+ SF starts."
                ),
                "triage_status": "triaged",
                "days_ago": 9,
                "citations": [
                    {
                        "title": "City of Austin Development Services Public Permits",
                        "url": "https://www.austintexas.gov/department/development-services",
                        "excerpt": "Commercial industrial permit starts declined 31% compared with prior year.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_austin_2",
                "source": "sec_edgar",
                "severity": "info",
                "title": "Prologis (PLD) 10-K highlights resilient infill rent mark-to-market",
                "summary": (
                    "Annual filing underscores disciplined development starts and sustained "
                    "e-commerce and advanced manufacturing demand in Texas."
                ),
                "triage_status": "triaged",
                "days_ago": 15,
                "citations": [
                    {
                        "title": "SEC EDGAR — Prologis Form 10-K",
                        "url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045609",
                        "excerpt": "Net effective rent change on rollovers remained strongly positive.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_austin_3",
                "source": "parallel_monitor",
                "severity": "watch",
                "title": "Tier-1 semiconductor supplier announces 210,000 SF Williamson County lease",
                "summary": (
                    "Public economic development release details regional cleanroom parts "
                    "distribution expansion 4 miles north of the target corridor."
                ),
                "triage_status": "triaged",
                "days_ago": 6,
                "citations": [
                    {
                        "title": "Williamson County Economic Development Releases",
                        "url": "https://www.wilcotx.gov",
                        "excerpt": "Regional logistics hub will support Central Texas fabrication ramp.",
                    }
                ],
            },
        ],
    },
    {
        "slug": "nova-hyperscale-datacenter",
        "name": "Loudoun Power Corridor Campus",
        "asset_class": "Data Center",
        "market": "Northern Virginia",
        "submarket": "Ashburn / Data Center Alley",
        "status": "active",
        "thesis_summary": (
            "Powered-shell hyperscale data center thesis in Loudoun County tracking Dominion "
            "Energy transmission dockets at Virginia SCC, county comprehensive plan zoning "
            "amendments, and Digital Realty (DLR) Northern Virginia leasing spreads."
        ),
        "public_address": "21700 Filigree Ct, Ashburn, VA 20147",
        "public_source_urls": [
            "https://www.loudoun.gov/planning",
            "https://www.scc.virginia.gov",
            "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001297996",
        ],
        "metadata_json": {
            "public_mw_estimate": 48,
            "reference_reit": "DLR",
            "signal_focus": ["zoning", "sec_filings", "permits"],
        },
        "hypotheses": [
            {
                "title": "Dominion 500kV transmission upgrade stays within 6 months of SCC schedule",
                "description": "Virginia State Corporation Commission dockets show no major routing delay.",
                "category": "infrastructure",
                "current_prob": 0.48,
                "breach_threshold": 0.45,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "Public SCC docket filings introduced additional environmental comment periods, "
                    "narrowing schedule cushion near the 45% breach line."
                ),
                "trajectory": [
                    (78, 0.64, "Initial SCC certificate application accepted for review."),
                    (52, 0.59, "Utility engineering update flagged transformer lead times."),
                    (30, 0.53, "Public hearing generated routing amendment requests."),
                    (8, 0.48, "Extended comment window tightened energization margin."),
                ],
            },
            {
                "title": "Loudoun County zoning amendments preserve industrial by-right parcel status",
                "description": "Board of Supervisors votes do not retroactively revoke vested site approvals.",
                "category": "regulatory",
                "current_prob": 0.72,
                "breach_threshold": 0.50,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "Draft Loudoun County ordinance narrows new by-right zones while grandfathering "
                    "approved industrial park corridors."
                ),
                "trajectory": [
                    (74, 0.68, "Planning Commission initiated data center zoning review."),
                    (
                        46,
                        0.70,
                        "Staff report recommended grandfathering vested industrial parcels.",
                    ),
                    (
                        18,
                        0.72,
                        "Board of Supervisors work session echoed vested-rights protection.",
                    ),
                ],
            },
            {
                "title": "Northern Virginia wholesale colocation pricing holds above $155/kW/mo",
                "description": "DLR and EQIX SEC disclosures confirm tight vacancy (<2%) and firm pricing.",
                "category": "demand",
                "current_prob": 0.84,
                "breach_threshold": 0.60,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "Digital Realty quarterly filings report record AI & cloud backlog and "
                    "double-digit cash re-leasing spreads in Northern Virginia."
                ),
                "trajectory": [
                    (70, 0.78, "Baseline from Q3 wholesale colocation disclosures."),
                    (42, 0.81, "DLR reported record >1MW bookings with AI inference demand."),
                    (
                        12,
                        0.84,
                        "Submarket vacancy remained sub-2% with rising power scarcity premium.",
                    ),
                ],
            },
        ],
        "monitors": [
            {
                "parallel_monitor_id": "mon_showcase_nova_scc",
                "name": "Virginia SCC Transmission & Substation Dockets",
                "query": "Virginia SCC Dominion Energy Loudoun 500kV transmission substation data center",
                "frequency": "1d",
            },
            {
                "parallel_monitor_id": "mon_showcase_nova_zoning",
                "name": "Loudoun County Data Center Zoning Board",
                "query": "Loudoun County Board of Supervisors data center zoning ordinance amendment",
                "frequency": "1d",
            },
        ],
        "events": [
            {
                "external_id": "evt_showcase_nova_1",
                "source": "parallel_monitor",
                "severity": "watch",
                "title": "Virginia SCC extends public comment period on Loudoun 500kV line",
                "summary": (
                    "State Corporation Commission docket order adds 45 days of stakeholder review "
                    "on eastern Loudoun transmission corridor routing."
                ),
                "triage_status": "triaged",
                "days_ago": 8,
                "citations": [
                    {
                        "title": "Virginia State Corporation Commission Docket Search",
                        "url": "https://www.scc.virginia.gov",
                        "excerpt": "Commission granted 45-day extension for public routing testimony.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_nova_2",
                "source": "sec_edgar",
                "severity": "info",
                "title": "Digital Realty (DLR) 10-Q cites record hyperscale leasing backlog",
                "summary": (
                    "Quarterly SEC filing highlights strong Northern Virginia pricing power driven "
                    "by constrained utility interconnection capacity."
                ),
                "triage_status": "triaged",
                "days_ago": 12,
                "citations": [
                    {
                        "title": "SEC EDGAR — Digital Realty Trust Form 10-Q",
                        "url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001297996",
                        "excerpt": "Signed leases representing annualized GAAP rental revenue reached record highs.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_nova_3",
                "source": "parallel_monitor",
                "severity": "info",
                "title": "Loudoun Planning Commission confirms vested-rights clause in zoning draft",
                "summary": (
                    "Updated ordinance language restricts future residential-adjacent parcels while "
                    "preserving existing Data Center Alley industrial designations."
                ),
                "triage_status": "triaged",
                "days_ago": 18,
                "citations": [
                    {
                        "title": "Loudoun County Planning & Zoning Agendas",
                        "url": "https://www.loudoun.gov/planning",
                        "excerpt": "Draft amendment preserves previously approved industrial park entitlements.",
                    }
                ],
            },
        ],
    },
    {
        "slug": "manhattan-office-conversion",
        "name": "Midtown East Tower Adaptive Reuse",
        "asset_class": "Office",
        "market": "New York, NY",
        "submarket": "Midtown East / Grand Central",
        "status": "active",
        "thesis_summary": (
            "Distressed Class-B/A- office-to-residential adaptive reuse thesis near Grand Central "
            "tracking NYC City of Yes zoning text amendments, 467-m tax abatement eligibility, "
            "Manhattan CMBS special servicing transfers, and BXP trophy leasing benchmarks."
        ),
        "public_address": "420 Lexington Ave, New York, NY 10170",
        "public_source_urls": [
            "https://www.nyc.gov/site/planning/index.page",
            "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001037540",
        ],
        "metadata_json": {
            "public_sf_estimate": 610000,
            "reference_reit": "BXP",
            "signal_focus": ["cmbs_distress", "zoning", "sec_filings"],
        },
        "hypotheses": [
            {
                "title": "NYC 467-m abatement and City of Yes rules unlock conversion feasibility",
                "description": "Final municipal rulemaking allows post-1961 office floorplates to qualify.",
                "category": "regulatory",
                "current_prob": 0.76,
                "breach_threshold": 0.50,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "NYC Department of City Planning guidance expanded eligible conversion vintage "
                    "windows across Midtown East."
                ),
                "trajectory": [
                    (82, 0.58, "State budget introduced 467-m residential conversion framework."),
                    (55, 0.65, "City Council land use subcommittee advanced City of Yes text."),
                    (28, 0.72, "DOB published updated light-and-air conversion standards."),
                    (7, 0.76, "HPD posted 467-m application portal guidance for Midtown parcels."),
                ],
            },
            {
                "title": "Midtown East legacy office CMBS distress stays contained below 14%",
                "description": "Special servicing transfers do not trigger a broader forced-sale wave.",
                "category": "capital_markets",
                "current_prob": 0.29,
                "breach_threshold": 0.35,
                "direction": "below",
                "status": "breached",
                "evidence_summary": (
                    "Two adjacent Midtown East conduit loans transferred to special servicing on "
                    "maturity default, pushing submarket distress metrics above threshold."
                ),
                "trajectory": [
                    (76, 0.49, "Initial maturity wall analysis flagged 2025-2026 conduit loans."),
                    (50, 0.42, "Major 1970s Third Ave office loan entered special servicing."),
                    (26, 0.36, "Appraisal reduction notices posted on two Midtown East trusts."),
                    (5, 0.29, "Second maturity default pushed CMBS special servicing above 14%."),
                ],
            },
            {
                "title": "BXP Park Avenue trophy rent spreads confirm bifurcation premium",
                "description": "Public REIT disclosures show Park/Madison trophy rents holding firm.",
                "category": "demand",
                "current_prob": 0.71,
                "breach_threshold": 0.45,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "BXP SEC filings report strong financial-services leasing velocity in "
                    "premier Grand Central-adjacent towers."
                ),
                "trajectory": [
                    (66, 0.64, "Prior quarter BXP NYC portfolio occupancy baseline."),
                    (36, 0.68, "Two multi-floor financial tenant renewals announced in Midtown."),
                    (
                        11,
                        0.71,
                        "BXP supplemental confirmed higher net effective rents on Park Ave.",
                    ),
                ],
            },
        ],
        "monitors": [
            {
                "parallel_monitor_id": "mon_showcase_nyc_cmbs",
                "name": "Manhattan Office CMBS Special Servicing & Notices",
                "query": "Midtown East Manhattan office CMBS special servicing maturity default appraisal reduction",
                "frequency": "1d",
            },
            {
                "parallel_monitor_id": "mon_showcase_nyc_467m",
                "name": "NYC 467-m & DOB Adaptive Reuse Filings",
                "query": "NYC HPD 467-m office to residential conversion DOB Midtown East",
                "frequency": "1w",
            },
        ],
        "events": [
            {
                "external_id": "evt_showcase_nyc_1",
                "source": "parallel_monitor",
                "severity": "alert",
                "title": "Adjacent Third Avenue office CMBS loan transfers to special servicing",
                "summary": (
                    "Public trustee remittance report shows $185M Midtown East office loan moved "
                    "to special servicing ahead of maturity after anchor tenant downsizing."
                ),
                "triage_status": "triaged",
                "days_ago": 5,
                "citations": [
                    {
                        "title": "SEC EDGAR — CMBS ABS-EE Monthly Remittance Filings",
                        "url": "https://www.sec.gov/edgar/searchedgar/companysearch",
                        "excerpt": "Loan transferred to special servicer due to imminent maturity default.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_nyc_2",
                "source": "parallel_monitor",
                "severity": "info",
                "title": "NYC HPD publishes updated 467-m conversion abatement rules",
                "summary": (
                    "Public guidance clarifies affordable housing tiers and 35-year tax benefit "
                    "schedules for commercial-to-residential conversions in Manhattan."
                ),
                "triage_status": "triaged",
                "days_ago": 7,
                "citations": [
                    {
                        "title": "NYC Department of City Planning — Housing & Conversions",
                        "url": "https://www.nyc.gov/site/planning/index.page",
                        "excerpt": "Expanded commercial conversion rules apply to pre-1991 office buildings.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_nyc_3",
                "source": "sec_edgar",
                "severity": "info",
                "title": "BXP Form 10-Q highlights flight-to-quality leasing in Midtown East",
                "summary": (
                    "Public quarterly filing notes sustained demand for amenitized towers near "
                    "Grand Central Terminal even as commodity Class-B vacancy remains elevated."
                ),
                "triage_status": "triaged",
                "days_ago": 11,
                "citations": [
                    {
                        "title": "SEC EDGAR — BXP, Inc. Form 10-Q",
                        "url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001037540",
                        "excerpt": "Manhattan premier workplace leasing volume outpaced broader CBD average.",
                    }
                ],
            },
        ],
    },
    {
        "slug": "phoenix-retail-power-center",
        "name": "Scottsdale Promenade Power Center",
        "asset_class": "Retail",
        "market": "Phoenix, AZ",
        "submarket": "North Scottsdale / Loop 101",
        "status": "active",
        "thesis_summary": (
            "Grocery- and off-price-anchored open-air retail power center thesis in North "
            "Scottsdale. Monitors municipal retail redevelopment permits, Kimco Realty (KIM) "
            "Sunbelt leasing spreads, and national big-box bankruptcy / store-closure filings."
        ),
        "public_address": "16243 N Scottsdale Rd, Scottsdale, AZ 85254",
        "public_source_urls": [
            "https://www.scottsdaleaz.gov/planning-development",
            "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000879101",
        ],
        "metadata_json": {
            "public_sf_estimate": 345000,
            "reference_reit": "KIM",
            "signal_focus": ["sec_filings", "permits", "cmbs_distress"],
        },
        "hypotheses": [
            {
                "title": "Open-air grocery-anchored occupancy in Phoenix stays above 95%",
                "description": "Minimal new retail supply supports high small-shop and anchor retention.",
                "category": "demand",
                "current_prob": 0.82,
                "breach_threshold": 0.60,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "Kimco (KIM) public filings report near-record 96%+ Sunbelt open-air occupancy "
                    "and strong releasing spreads on vacated junior-anchor boxes."
                ),
                "trajectory": [
                    (74, 0.76, "Baseline Phoenix retail vacancy at multi-decade low."),
                    (46, 0.79, "KIM Q4 supplemental showed +11% new-lease cash spreads."),
                    (
                        20,
                        0.81,
                        "City of Scottsdale permits showed zero competing power-center starts.",
                    ),
                    (4, 0.82, "Strong off-price and fitness tenant backfill demand verified."),
                ],
            },
            {
                "title": "Junior-anchor retail bankruptcy exposure remains under 6% of GLA",
                "description": "Public Chapter 11 store-closure lists avoid major North Scottsdale boxes.",
                "category": "tenant_credit",
                "current_prob": 0.67,
                "breach_threshold": 0.45,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "Recent national retail restructuring dockets listed limited Arizona closures, "
                    "with active backfill bids from specialty grocers."
                ),
                "trajectory": [
                    (
                        68,
                        0.70,
                        "Initial tenant credit screen flagged two watch-list national chains.",
                    ),
                    (38, 0.65, "One home-goods chain filed public store optimization notice."),
                    (14, 0.67, "Scottsdale location retained on profitable store list."),
                ],
            },
            {
                "title": "Scottsdale mixed-use infill approvals increase adjacent daytime traffic",
                "description": "Nearby residential and medical office permits boost center foot traffic.",
                "category": "market",
                "current_prob": 0.75,
                "breach_threshold": 0.50,
                "direction": "below",
                "status": "monitoring",
                "evidence_summary": (
                    "Scottsdale Planning Commission approved two nearby residential infill projects "
                    "within a 1.5-mile trade radius."
                ),
                "trajectory": [
                    (60, 0.69, "Initial North Scottsdale Corridor development docket."),
                    (30, 0.73, "Adjacent medical campus expansion permit issued."),
                    (10, 0.75, "Second multifamily infill site received final design approval."),
                ],
            },
        ],
        "monitors": [
            {
                "parallel_monitor_id": "mon_showcase_phx_retail",
                "name": "Phoenix Open-Air Retail & Store Closure Watch",
                "query": "Scottsdale Phoenix retail power center store closure bankruptcy Kimco leasing",
                "frequency": "1d",
            },
        ],
        "events": [
            {
                "external_id": "evt_showcase_phx_1",
                "source": "sec_edgar",
                "severity": "info",
                "title": "Kimco Realty (KIM) Form 10-K reports 96.3% portfolio occupancy",
                "summary": (
                    "Annual SEC disclosure cites near-zero new open-air retail construction and "
                    "double-digit cash leasing spreads across Sunbelt metros including Phoenix."
                ),
                "triage_status": "triaged",
                "days_ago": 13,
                "citations": [
                    {
                        "title": "SEC EDGAR — Kimco Realty Form 10-K",
                        "url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000879101",
                        "excerpt": "Pro-rata portfolio occupancy reached 96.3% with strong small-shop demand.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_phx_2",
                "source": "parallel_monitor",
                "severity": "info",
                "title": "City of Scottsdale approves 450-unit infill project adjacent to Loop 101",
                "summary": (
                    "Public planning commission minutes confirm approval of dense residential "
                    "project expanding the immediate trade-area household base."
                ),
                "triage_status": "triaged",
                "days_ago": 10,
                "citations": [
                    {
                        "title": "City of Scottsdale Planning & Development Cases",
                        "url": "https://www.scottsdaleaz.gov/planning-development",
                        "excerpt": "Development Review Board approved mixed-use residential phase near Frank Lloyd Wright Blvd.",
                    }
                ],
            },
            {
                "external_id": "evt_showcase_phx_3",
                "source": "parallel_monitor",
                "severity": "watch",
                "title": "National specialty retailer files store rationalization list; Scottsdale spared",
                "summary": (
                    "Public court docket lists 38 store closures nationwide; North Scottsdale "
                    "store remains open and outside rejected-lease schedule."
                ),
                "triage_status": "triaged",
                "days_ago": 4,
                "citations": [
                    {
                        "title": "Public Bankruptcy & Lease Rejection Docket Summary",
                        "url": "https://www.uscourts.gov/court-records",
                        "excerpt": "Arizona flagship stores excluded from initial lease rejection notice.",
                    }
                ],
            },
        ],
    },
]


# 5 signal types x 5 time points = 25 time-series snapshots powering the 5-signal Alt-Data Radar
ALT_DATA_SERIES: list[dict[str, Any]] = [
    {
        "signal_type": "permits",
        "twin_slug": "austin-industrial-logistics",
        "entity_slug": "prologis-pld",
        "market": "Austin, TX",
        "metric_name": "Monthly Industrial Building Permits (k SF)",
        "metric_unit": "k_sf",
        "baseline_value": 1200.0,
        "source_url": "https://www.austintexas.gov/department/development-services",
        "points": [(60, 1280.0), (45, 1140.0), (30, 980.0), (15, 890.0), (3, 825.0)],
    },
    {
        "signal_type": "zoning",
        "twin_slug": "nova-hyperscale-datacenter",
        "entity_slug": "digital-realty-dlr",
        "market": "Northern Virginia",
        "metric_name": "Active Data Center Zoning & Substation Dockets",
        "metric_unit": "count",
        "baseline_value": 14.0,
        "source_url": "https://www.loudoun.gov/planning",
        "points": [(60, 14.0), (45, 16.0), (30, 18.0), (15, 19.0), (3, 21.0)],
    },
    {
        "signal_type": "sec_filings",
        "twin_slug": "phoenix-retail-power-center",
        "entity_slug": "kimco-realty-kim",
        "market": "Phoenix, AZ",
        "metric_name": "Public REIT Cash Re-Leasing Spread (%)",
        "metric_unit": "pct",
        "baseline_value": 8.5,
        "source_url": "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000879101",
        "points": [(60, 8.8), (45, 9.4), (30, 10.1), (15, 10.8), (3, 11.4)],
    },
    {
        "signal_type": "hiring_velocity",
        "twin_slug": "sunbelt-multifamily-charlotte",
        "entity_slug": "avalonbay-avb",
        "market": "Charlotte, NC",
        "metric_name": "Metro Professional & Tech Job Postings Index",
        "metric_unit": "index",
        "baseline_value": 100.0,
        "source_url": "https://www.bls.gov/eag/eag.nc_charlotte_msa.htm",
        "points": [(60, 101.2), (45, 102.5), (30, 103.8), (15, 104.9), (3, 106.4)],
    },
    {
        "signal_type": "cmbs_distress",
        "twin_slug": "manhattan-office-conversion",
        "entity_slug": "bxp-boston-properties",
        "market": "New York, NY",
        "metric_name": "CBD Office CMBS Special Servicing Rate (%)",
        "metric_unit": "pct",
        "baseline_value": 11.0,
        "source_url": "https://www.sec.gov/edgar/searchedgar/companysearch",
        "points": [(60, 11.4), (45, 12.2), (30, 13.1), (15, 13.8), (3, 14.6)],
    },
]


def _build_showcase_screener_runs(
    twin_map: dict[str, Twin],
    now: datetime,
) -> list[dict[str, Any]]:
    """Construct realistic completed public_screener, signal_triage, and brief_writer runs."""
    austin_report = ScreenerReport(
        deal_name="North Tech Corridor Logistics Hub",
        asset_class="Industrial",
        market="Austin, TX",
        submarket="Round Rock / I-35 North",
        verdict="proceed",
        conviction_score=76,
        thesis_summary=(
            "Public municipal permit logs across Travis and Williamson counties show speculative "
            "bulk-warehouse groundbreakings fell 31% YoY while semiconductor supply-chain leasing "
            "accelerated near Taylor and Round Rock. Infill shallow-bay fundamentals look constructive "
            "provided asking rents are underwritten conservatively against remaining 2024 deliveries."
        ),
        red_flags=[
            RedFlagItem(
                severity="medium",
                title="Residual 2024 speculative bulk vacancy along I-35 South",
                detail=(
                    "Public brokerage summaries note elevated submarket vacancy in >400k SF "
                    "single-tenant boxes, creating near-term concession competition."
                ),
                citation_url="https://www.austintexas.gov/department/development-services",
            ),
            RedFlagItem(
                severity="low",
                title="Property tax reassessment lag on newly stabilized industrial parks",
                detail=(
                    "Williamson County appraisal district schedules reflect higher industrial "
                    "land assessments following semiconductor corridor announcements."
                ),
                citation_url="https://www.wilcotx.gov",
            ),
        ],
        proposed_hypotheses=[
            ProposedHypothesis(
                title="North Austin speculative industrial pipeline stays below 7% of inventory",
                category="supply",
                initial_prob=0.66,
                breach_threshold=0.45,
                direction="below",
                rationale="Permit starts declined sharply in the trailing two quarters.",
            ),
            ProposedHypothesis(
                title="Semiconductor ecosystem tenants absorb 1.2M+ SF along I-35 North",
                category="demand",
                initial_prob=0.74,
                breach_threshold=0.50,
                direction="below",
                rationale="Multiple tier-1 fab suppliers announced regional warehouse expansions.",
            ),
        ],
        suggested_monitors=[
            SuggestedMonitor(
                name="Williamson & Travis Industrial Permits",
                query="Round Rock Pflugerville Austin industrial warehouse building permit site plan",
                frequency="1d",
            ),
        ],
        public_citations=[
            PublicCitation(
                title="City of Austin Development Services Public Permits",
                url="https://www.austintexas.gov/department/development-services",
                excerpt="Commercial industrial starts slowed 31% YoY across the north corridor.",
            ),
            PublicCitation(
                title="SEC EDGAR — Prologis Form 10-K",
                url="https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045609",
                excerpt="Texas infill logistics mark-to-market lease spreads remained positive.",
            ),
        ],
    )

    nova_report = ScreenerReport(
        deal_name="Loudoun Power Corridor Campus",
        asset_class="Data Center",
        market="Northern Virginia",
        submarket="Ashburn / Data Center Alley",
        verdict="caution",
        conviction_score=64,
        thesis_summary=(
            "Hyperscale leasing demand and wholesale pricing (> $155/kW/mo) remain exceptionally "
            "tight in Ashburn as confirmed by Digital Realty (DLR) SEC filings, but Dominion Energy "
            "500kV transmission timelines at the Virginia SCC present material schedule risk that "
            "warrants milestone-gated land closing."
        ),
        red_flags=[
            RedFlagItem(
                severity="high",
                title="Virginia SCC transmission docket comment extension",
                detail=(
                    "Additional stakeholder hearings on eastern Loudoun 500kV routing could push "
                    "substation energization timelines by 6-12 months."
                ),
                citation_url="https://www.scc.virginia.gov",
            ),
            RedFlagItem(
                severity="medium",
                title="County zoning scrutiny on residential-adjacent data center parcels",
                detail=(
                    "Loudoun County Board of Supervisors is narrowing by-right industrial zones, "
                    "making vested site approvals critical."
                ),
                citation_url="https://www.loudoun.gov/planning",
            ),
        ],
        proposed_hypotheses=[
            ProposedHypothesis(
                title="Dominion 500kV transmission upgrade stays within 6 months of SCC schedule",
                category="infrastructure",
                initial_prob=0.48,
                breach_threshold=0.45,
                direction="below",
                rationale="Energization timing directly governs development yield on cost.",
            ),
            ProposedHypothesis(
                title="Northern Virginia wholesale colocation pricing holds above $155/kW/mo",
                category="demand",
                initial_prob=0.84,
                breach_threshold=0.60,
                direction="below",
                rationale="Sub-2% vacancy and AI inference backlog support sustained pricing.",
            ),
        ],
        suggested_monitors=[
            SuggestedMonitor(
                name="Virginia SCC Transmission Dockets",
                query="Virginia SCC Dominion Energy Loudoun 500kV transmission substation",
                frequency="1d",
            ),
        ],
        public_citations=[
            PublicCitation(
                title="Virginia State Corporation Commission Docket Search",
                url="https://www.scc.virginia.gov",
                excerpt="Commission extended public routing testimony window by 45 days.",
            ),
            PublicCitation(
                title="SEC EDGAR — Digital Realty Trust Form 10-Q",
                url="https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001297996",
                excerpt="Record hyperscale backlog backed by Northern Virginia capacity scarcity.",
            ),
        ],
    )

    nyc_report = ScreenerReport(
        deal_name="Midtown East Tower Adaptive Reuse",
        asset_class="Office",
        market="New York, NY",
        submarket="Midtown East / Grand Central",
        verdict="caution",
        conviction_score=52,
        thesis_summary=(
            "NYC's 467-m tax abatement and City of Yes zoning text amendments meaningfully improve "
            "residential conversion economics near Grand Central, but accelerating Midtown East "
            "CMBS special servicing transfers signal further basis repricing ahead. Wait for "
            "lender-driven reset below $325/SF."
        ),
        red_flags=[
            RedFlagItem(
                severity="high",
                title="Midtown East office CMBS special servicing rate crossed 14%",
                detail=(
                    "Recent maturity defaults on vintage 1970s Third Avenue towers indicate "
                    "distressed price discovery is still underway."
                ),
                citation_url="https://www.sec.gov/edgar/searchedgar/companysearch",
            ),
            RedFlagItem(
                severity="medium",
                title="Deep floorplate daylighting and mechanical retrofit cost",
                detail=(
                    "Post-war office floorplates require light-court cuts and plumbing risers "
                    "that pressure hard-cost budgets."
                ),
                citation_url="https://www.nyc.gov/site/planning/index.page",
            ),
        ],
        proposed_hypotheses=[
            ProposedHypothesis(
                title="NYC 467-m abatement and City of Yes rules unlock conversion feasibility",
                category="regulatory",
                initial_prob=0.76,
                breach_threshold=0.50,
                direction="below",
                rationale="35-year tax abatement is essential to clear residential yield hurdle.",
            ),
            ProposedHypothesis(
                title="Midtown East legacy office CMBS distress stays contained below 14%",
                category="capital_markets",
                initial_prob=0.29,
                breach_threshold=0.35,
                direction="below",
                rationale="Already breached following latest Third Avenue servicing transfer.",
            ),
        ],
        suggested_monitors=[
            SuggestedMonitor(
                name="Manhattan Office CMBS Special Servicing",
                query="Midtown East Manhattan office CMBS special servicing maturity default",
                frequency="1d",
            ),
        ],
        public_citations=[
            PublicCitation(
                title="NYC Department of City Planning — Housing & Conversions",
                url="https://www.nyc.gov/site/planning/index.page",
                excerpt="City of Yes and 467-m expand adaptive reuse eligibility across Midtown.",
            ),
            PublicCitation(
                title="SEC EDGAR — BXP, Inc. Form 10-Q",
                url="https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001037540",
                excerpt="Premier Park Avenue leasing remains bifurcated from commodity Class-B stock.",
            ),
        ],
    )

    return [
        {
            "seed_key": "run_screener_austin",
            "twin_id": twin_map["austin-industrial-logistics"].id,
            "agent_name": "public_screener",
            "model_name": "openrouter:google/gemini-4-neon",
            "status": "completed",
            "input_summary": "[Industrial] North Tech Corridor Logistics Hub (Austin, TX)",
            "output_json": austin_report.model_dump(mode="json"),
            "input_tokens": 4120,
            "output_tokens": 1340,
            "estimated_cost_usd": 0.01185,
            "latency_ms": 14200,
            "started_at": now - timedelta(days=2, hours=4),
        },
        {
            "seed_key": "run_screener_nova",
            "twin_id": twin_map["nova-hyperscale-datacenter"].id,
            "agent_name": "public_screener",
            "model_name": "openrouter:google/gemini-4-neon",
            "status": "completed",
            "input_summary": "[Data Center] Loudoun Power Corridor Campus (Northern Virginia)",
            "output_json": nova_report.model_dump(mode="json"),
            "input_tokens": 4680,
            "output_tokens": 1520,
            "estimated_cost_usd": 0.01345,
            "latency_ms": 16800,
            "started_at": now - timedelta(days=1, hours=11),
        },
        {
            "seed_key": "run_screener_nyc",
            "twin_id": twin_map["manhattan-office-conversion"].id,
            "agent_name": "public_screener",
            "model_name": "openrouter:google/gemini-4-neon",
            "status": "completed",
            "input_summary": "[Office] Midtown East Tower Adaptive Reuse (New York, NY)",
            "output_json": nyc_report.model_dump(mode="json"),
            "input_tokens": 4390,
            "output_tokens": 1410,
            "estimated_cost_usd": 0.01254,
            "latency_ms": 15100,
            "started_at": now - timedelta(hours=9),
        },
        {
            "seed_key": "run_triage_charlotte_permit",
            "twin_id": twin_map["sunbelt-multifamily-charlotte"].id,
            "agent_name": "signal_triage",
            "model_name": "openrouter:deepseek/deepseek-v4.1-flash-1214",
            "status": "completed",
            "input_summary": "Triage: 320-unit South Tryon multifamily building permit approved",
            "output_json": {
                "severity": "alert",
                "hypothesis_delta": -0.09,
                "breached": True,
                "summary": "Competing supply permit pushed supply-deceleration hypothesis below 40%.",
            },
            "input_tokens": 1820,
            "output_tokens": 410,
            "estimated_cost_usd": 0.00061,
            "latency_ms": 2350,
            "started_at": now - timedelta(days=3, hours=2),
        },
        {
            "seed_key": "run_brief_nyc_cmbs",
            "twin_id": twin_map["manhattan-office-conversion"].id,
            "agent_name": "brief_writer",
            "model_name": "openrouter:google/gemini-4-neon",
            "status": "completed",
            "input_summary": "IC Breach Brief: Midtown East office CMBS special servicing transfer",
            "output_json": {
                "headline": "Midtown East CMBS Distress Crosses 14% Threshold",
                "recommendation": "Hold acquisition bid pending distressed lender repricing.",
            },
            "input_tokens": 3100,
            "output_tokens": 980,
            "estimated_cost_usd": 0.008775,
            "latency_ms": 8450,
            "started_at": now - timedelta(hours=18),
        },
    ]


async def seed_showcase_data(db: AsyncSession) -> SeedSummary:
    """Idempotently seed 5 Showcase Twins, entities, alt-data series, runs, ledger, and feedback."""
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        await db.execute(
            text("SELECT pg_advisory_xact_lock(:key)"),
            {"key": _SHOWCASE_SEED_LOCK_KEY},
        )

    summary = SeedSummary()
    now = datetime.now(tz=UTC)

    # 1. Public Entities (keyed by unique slug)
    entity_map: dict[str, PublicEntity] = {}
    for ent_data in PUBLIC_ENTITIES_DATA:
        existing_ent = (
            await db.execute(select(PublicEntity).where(PublicEntity.slug == ent_data["slug"]))
        ).scalar_one_or_none()
        if existing_ent is None:
            existing_ent = PublicEntity(
                id=_det_uuid(f"entity:{ent_data['slug']}"),
                **ent_data,
            )
            db.add(existing_ent)
            await db.flush()
            summary.public_entities_created += 1
        entity_map[ent_data["slug"]] = existing_ent

    # 2. Showcase Twins + Hypotheses + HypothesisHistory + Monitors + Events
    twin_map: dict[str, Twin] = {}
    event_map: dict[str, Event] = {}

    for twin_data in SHOWCASE_TWINS_DATA:
        slug = twin_data["slug"]
        twin = (await db.execute(select(Twin).where(Twin.slug == slug))).scalar_one_or_none()
        if twin is None:
            twin = Twin(
                id=_det_uuid(f"twin:{slug}"),
                slug=slug,
                name=twin_data["name"],
                asset_class=twin_data["asset_class"],
                market=twin_data["market"],
                submarket=twin_data["submarket"],
                status=twin_data["status"],
                is_showcase=True,
                thesis_summary=twin_data["thesis_summary"],
                public_address=twin_data["public_address"],
                public_source_urls=twin_data["public_source_urls"],
                metadata_json=twin_data["metadata_json"],
            )
            db.add(twin)
            await db.flush()
            summary.twins_created += 1
        twin_map[slug] = twin

        # Monitors (keyed by unique parallel_monitor_id)
        monitor_id_first: uuid.UUID | None = None
        for mon_data in twin_data["monitors"]:
            pm_id = mon_data["parallel_monitor_id"]
            mon = (
                await db.execute(select(Monitor).where(Monitor.parallel_monitor_id == pm_id))
            ).scalar_one_or_none()
            if mon is None:
                mon = Monitor(
                    id=_det_uuid(f"monitor:{pm_id}"),
                    twin_id=twin.id,
                    parallel_monitor_id=pm_id,
                    name=mon_data["name"],
                    query=mon_data["query"],
                    monitor_type="event_stream",
                    frequency=mon_data["frequency"],
                    status="active",
                    last_triggered_at=now - timedelta(days=2),
                    config_json={"showcase_seeded": True},
                )
                db.add(mon)
                await db.flush()
                summary.monitors_created += 1
            if monitor_id_first is None:
                monitor_id_first = mon.id

        # Events (keyed by unique external_id)
        for evt_data in twin_data["events"]:
            ext_id = evt_data["external_id"]
            evt = (
                await db.execute(select(Event).where(Event.external_id == ext_id))
            ).scalar_one_or_none()
            if evt is None:
                occurred_at = now - timedelta(days=int(evt_data["days_ago"]))
                evt = Event(
                    id=_det_uuid(f"event:{ext_id}"),
                    twin_id=twin.id,
                    monitor_id=monitor_id_first
                    if evt_data["source"] == "parallel_monitor"
                    else None,
                    external_id=ext_id,
                    source=evt_data["source"],
                    severity=evt_data["severity"],
                    title=evt_data["title"],
                    summary=evt_data["summary"],
                    raw_payload={"showcase_seeded": True, "external_id": ext_id},
                    citations=evt_data["citations"],
                    triage_status=evt_data["triage_status"],
                    occurred_at=occurred_at,
                )
                db.add(evt)
                await db.flush()
                summary.events_created += 1
            event_map[ext_id] = evt

        # Hypotheses (keyed by (twin_id, title)) + deterministic HypothesisHistory
        for hyp_data in twin_data["hypotheses"]:
            hyp = (
                await db.execute(
                    select(Hypothesis).where(
                        Hypothesis.twin_id == twin.id,
                        Hypothesis.title == hyp_data["title"],
                    )
                )
            ).scalar_one_or_none()
            if hyp is None:
                hyp = Hypothesis(
                    id=_det_uuid(f"hyp:{slug}:{hyp_data['title']}"),
                    twin_id=twin.id,
                    title=hyp_data["title"],
                    description=hyp_data["description"],
                    category=hyp_data["category"],
                    current_prob=hyp_data["current_prob"],
                    breach_threshold=hyp_data["breach_threshold"],
                    direction=hyp_data["direction"],
                    status=hyp_data["status"],
                    evidence_summary=hyp_data["evidence_summary"],
                )
                db.add(hyp)
                await db.flush()
                summary.hypotheses_created += 1

            trajectory: list[tuple[int, float, str]] = hyp_data["trajectory"]
            prev_prob = trajectory[0][1]
            for idx, (days_ago, new_prob, rationale) in enumerate(trajectory):
                hist_id = _det_uuid(f"hyp_hist:{slug}:{hyp_data['title']}:{idx}")
                existing_hist = await db.get(HypothesisHistory, hist_id)
                if existing_hist is None:
                    delta = round(new_prob - prev_prob, 4)
                    db.add(
                        HypothesisHistory(
                            id=hist_id,
                            hypothesis_id=hyp.id,
                            previous_prob=prev_prob,
                            new_prob=new_prob,
                            delta=delta,
                            rationale=rationale,
                            citations=[],
                            recorded_at=now - timedelta(days=days_ago),
                        )
                    )
                    summary.hypothesis_history_created += 1
                prev_prob = new_prob
            await db.flush()

    # 3. Time-series AltDataSnapshots across all 5 signal types
    for series in ALT_DATA_SERIES:
        twin = twin_map[series["twin_slug"]]
        entity = entity_map[series["entity_slug"]]
        baseline = float(series["baseline_value"])
        for days_ago, value in series["points"]:
            snap_id = _det_uuid(
                f"alt:{series['signal_type']}:{series['market']}:{series['metric_name']}:{days_ago}"
            )
            if await db.get(AltDataSnapshot, snap_id) is None:
                delta_pct = round(((value - baseline) / baseline) * 100.0, 2) if baseline else 0.0
                db.add(
                    AltDataSnapshot(
                        id=snap_id,
                        twin_id=twin.id,
                        entity_id=entity.id,
                        signal_type=series["signal_type"],
                        market=series["market"],
                        metric_name=series["metric_name"],
                        metric_value=value,
                        metric_unit=series["metric_unit"],
                        baseline_value=baseline,
                        delta_pct=delta_pct,
                        source_url=series["source_url"],
                        evidence_json={
                            "showcase_seeded": True,
                            "ticker": entity.ticker,
                            "days_ago": days_ago,
                        },
                        captured_at=now - timedelta(days=days_ago),
                    )
                )
                summary.alt_data_snapshots_created += 1
    await db.flush()

    # 4. Sample AgentRuns + matching ApiUsageLedger rows
    run_map: dict[str, AgentRun] = {}
    for run_data in _build_showcase_screener_runs(twin_map, now):
        seed_key = run_data["seed_key"]
        run_id = _det_uuid(f"agent_run:{seed_key}")
        existing_run = await db.get(AgentRun, run_id)
        if existing_run is None:
            started_at: datetime = run_data["started_at"]
            existing_run = AgentRun(
                id=run_id,
                twin_id=run_data["twin_id"],
                agent_name=run_data["agent_name"],
                model_name=run_data["model_name"],
                status=run_data["status"],
                input_summary=run_data["input_summary"],
                output_json=run_data["output_json"],
                messages_json=[],
                input_tokens=run_data["input_tokens"],
                output_tokens=run_data["output_tokens"],
                estimated_cost_usd=run_data["estimated_cost_usd"],
                latency_ms=run_data["latency_ms"],
                started_at=started_at,
                completed_at=started_at + timedelta(milliseconds=run_data["latency_ms"]),
            )
            db.add(existing_run)
            await db.flush()
            summary.agent_runs_created += 1
        run_map[seed_key] = existing_run

        # OpenRouter ledger entry for this run
        llm_ledger_id = _det_uuid(f"ledger_llm:{seed_key}")
        if await db.get(ApiUsageLedger, llm_ledger_id) is None:
            db.add(
                ApiUsageLedger(
                    id=llm_ledger_id,
                    service="openrouter",
                    endpoint=f"agent/{run_data['agent_name']}",
                    model_or_sku=run_data["model_name"],
                    twin_id=run_data["twin_id"],
                    agent_run_id=existing_run.id,
                    units=float(run_data["input_tokens"] + run_data["output_tokens"]),
                    estimated_cost_usd=run_data["estimated_cost_usd"],
                    latency_ms=run_data["latency_ms"],
                    status_code=200,
                    metadata_json={
                        "showcase_seeded": True,
                        "input_tokens": run_data["input_tokens"],
                        "output_tokens": run_data["output_tokens"],
                    },
                    recorded_at=run_data["started_at"],
                )
            )
            summary.api_usage_ledger_created += 1

    # Parallel API usage ledger entries for unit economics & /evals telemetry
    parallel_ledger_rows: list[dict[str, Any]] = [
        {
            "key": "par_search_austin",
            "endpoint": "/v1/search",
            "sku": "search:fast",
            "twin_id": twin_map["austin-industrial-logistics"].id,
            "agent_run_id": run_map["run_screener_austin"].id,
            "units": 1.0,
            "cost": 0.004,
            "latency_ms": 840,
            "hours_ago": 52,
        },
        {
            "key": "par_extract_austin",
            "endpoint": "/v1/extract",
            "sku": "extract:fast",
            "twin_id": twin_map["austin-industrial-logistics"].id,
            "agent_run_id": run_map["run_screener_austin"].id,
            "units": 2.0,
            "cost": 0.010,
            "latency_ms": 1180,
            "hours_ago": 52,
        },
        {
            "key": "par_search_nova",
            "endpoint": "/v1/search",
            "sku": "search:fast",
            "twin_id": twin_map["nova-hyperscale-datacenter"].id,
            "agent_run_id": run_map["run_screener_nova"].id,
            "units": 1.0,
            "cost": 0.004,
            "latency_ms": 910,
            "hours_ago": 35,
        },
        {
            "key": "par_task_nyc",
            "endpoint": "/v1/tasks/runs",
            "sku": "task:lite",
            "twin_id": twin_map["manhattan-office-conversion"].id,
            "agent_run_id": run_map["run_screener_nyc"].id,
            "units": 1.0,
            "cost": 0.020,
            "latency_ms": 1620,
            "hours_ago": 9,
        },
        {
            "key": "par_monitor_charlotte",
            "endpoint": "/v1/monitors",
            "sku": "monitor:create",
            "twin_id": twin_map["sunbelt-multifamily-charlotte"].id,
            "agent_run_id": None,
            "units": 1.0,
            "cost": 0.010,
            "latency_ms": 620,
            "hours_ago": 72,
        },
    ]
    for row in parallel_ledger_rows:
        ledger_id = _det_uuid(f"ledger_parallel:{row['key']}")
        if await db.get(ApiUsageLedger, ledger_id) is None:
            db.add(
                ApiUsageLedger(
                    id=ledger_id,
                    service="parallel",
                    endpoint=row["endpoint"],
                    model_or_sku=row["sku"],
                    twin_id=row["twin_id"],
                    agent_run_id=row["agent_run_id"],
                    units=row["units"],
                    estimated_cost_usd=row["cost"],
                    latency_ms=row["latency_ms"],
                    status_code=200,
                    metadata_json={"showcase_seeded": True, "state": "completed"},
                    recorded_at=now - timedelta(hours=row["hours_ago"]),
                )
            )
            summary.api_usage_ledger_created += 1

    # 5. Human Calibration Feedback rows for /evals precision metrics
    feedback_rows: list[dict[str, Any]] = [
        {
            "key": "fb_charlotte_permit",
            "twin_id": twin_map["sunbelt-multifamily-charlotte"].id,
            "event_id": event_map["evt_showcase_charlotte_1"].id,
            "agent_run_id": run_map["run_triage_charlotte_permit"].id,
            "rating": "useful",
            "comment": "Caught the competing 320-unit South Tryon permit ahead of quarterly brokerage report.",
            "channel": "web",
            "actor_label": "Acquisitions Analyst",
            "hours_ago": 48,
        },
        {
            "key": "fb_nyc_cmbs",
            "twin_id": twin_map["manhattan-office-conversion"].id,
            "event_id": event_map["evt_showcase_nyc_1"].id,
            "agent_run_id": run_map["run_brief_nyc_cmbs"].id,
            "rating": "useful",
            "comment": "Clear citation to trustee remittance filing; directly informed IC pricing grid.",
            "channel": "web",
            "actor_label": "Credit Committee",
            "hours_ago": 16,
        },
        {
            "key": "fb_austin_screen",
            "twin_id": twin_map["austin-industrial-logistics"].id,
            "event_id": event_map["evt_showcase_austin_1"].id,
            "agent_run_id": run_map["run_screener_austin"].id,
            "rating": "useful",
            "comment": "Accurate supply deceleration thesis with verifiable municipal permit links.",
            "channel": "web",
            "actor_label": "Industrial Portfolio Lead",
            "hours_ago": 40,
        },
        {
            "key": "fb_phx_noise",
            "twin_id": twin_map["phoenix-retail-power-center"].id,
            "event_id": event_map["evt_showcase_phx_3"].id,
            "agent_run_id": None,
            "rating": "noisy",
            "comment": "Store was excluded from rejection schedule; downgrade from watch to info.",
            "channel": "web",
            "actor_label": "Retail Asset Manager",
            "hours_ago": 24,
        },
    ]
    for fb in feedback_rows:
        fb_id = _det_uuid(f"feedback:{fb['key']}")
        if await db.get(Feedback, fb_id) is None:
            db.add(
                Feedback(
                    id=fb_id,
                    twin_id=fb["twin_id"],
                    event_id=fb["event_id"],
                    agent_run_id=fb["agent_run_id"],
                    rating=fb["rating"],
                    comment=fb["comment"],
                    channel=fb["channel"],
                    actor_label=fb["actor_label"],
                    created_at=now - timedelta(hours=fb["hours_ago"]),
                )
            )
            summary.feedback_created += 1

    await db.flush()
    return summary


async def main() -> None:
    """Connect to configured DB, run idempotent showcase seed, and commit."""
    factory = get_session_factory()
    try:
        async with factory() as session:
            summary = await seed_showcase_data(session)
            await session.commit()
        print(
            "Shadowbook showcase seed complete: "
            f"twins=+{summary.twins_created}, "
            f"hypotheses=+{summary.hypotheses_created}, "
            f"history=+{summary.hypothesis_history_created}, "
            f"monitors=+{summary.monitors_created}, "
            f"events=+{summary.events_created}, "
            f"entities=+{summary.public_entities_created}, "
            f"alt_data=+{summary.alt_data_snapshots_created}, "
            f"agent_runs=+{summary.agent_runs_created}, "
            f"ledger=+{summary.api_usage_ledger_created}, "
            f"feedback=+{summary.feedback_created}"
        )
    finally:
        await dispose_engine()


if __name__ == "__main__":
    asyncio.run(main())
