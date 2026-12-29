#!/usr/bin/env python3
"""Idempotent 100% public-data entity seed for Shadowbook.

Only verified public REIT entities with real SEC CIKs are seeded. Fabricated
showcase twins, hypotheses, monitors, events, alt-data snapshots, agent runs,
usage ledger rows, and feedback are intentionally never seeded.

Usage:
    uv run --project apps/api python scripts/seed_showcase.py
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

_SEED_NS = uuid.UUID("a3f5c8e2-4b91-4d70-9c11-7e2b9104d5a8")
# Fixed advisory lock key dedicated to serializing concurrent seeding on Postgres.
_SHOWCASE_SEED_LOCK_KEY = 738_219_402


def _det_uuid(key: str) -> uuid.UUID:
    """Return a deterministic UUIDv5 for idempotent seeding."""
    return uuid.uuid5(_SEED_NS, key)


@dataclass(slots=True)
class SeedSummary:
    """Summary of records created vs already present during a seed run."""

    public_entities_created: int = 0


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
            "sec_edgar_url": (
                "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany"
                "&CIK=0001045609"
            ),
            "hq": "San Francisco, CA",
        },
    },
    {
        "slug": "equinix-eqix",
        "name": "Equinix, Inc.",
        "entity_type": "reit",
        "ticker": "EQIX",
        "cik": "0001101239",
        "market": "Northern Virginia",
        "website_url": "https://www.equinix.com",
        "attributes_json": {
            "sector": "Data Center",
            "sec_edgar_url": (
                "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany"
                "&CIK=0001101239"
            ),
            "hq": "Redwood City, CA",
        },
    },
    {
        "slug": "vivmark-residential-vmrk",
        "name": "Vivmark Residential",
        "entity_type": "reit",
        "ticker": "VMRK",
        "cik": "0000906107",
        "market": "Arlington, VA",
        "website_url": "https://www.vivmarkresidential.com",
        "attributes_json": {
            "sector": "Multifamily",
            "sec_edgar_url": (
                "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany"
                "&CIK=0000906107"
            ),
            "hq": "Arlington, VA / Chicago, IL",
        },
    },
    {
        "slug": "mid-america-apartment-maa",
        "name": "Mid-America Apartment Communities, Inc.",
        "entity_type": "reit",
        "ticker": "MAA",
        "cik": "0000912595",
        "market": "Sunbelt, US",
        "website_url": "https://www.maac.com",
        "attributes_json": {
            "sector": "Multifamily",
            "sec_edgar_url": (
                "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany"
                "&CIK=0000912595"
            ),
            "hq": "Germantown, TN",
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
            "sec_edgar_url": (
                "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany"
                "&CIK=0001037540"
            ),
            "hq": "Boston, MA",
        },
    },
    {
        "slug": "simon-property-group-spg",
        "name": "Simon Property Group, Inc.",
        "entity_type": "reit",
        "ticker": "SPG",
        "cik": "0001063761",
        "market": "Indianapolis, IN",
        "website_url": "https://www.simon.com",
        "attributes_json": {
            "sector": "Retail",
            "sec_edgar_url": (
                "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany"
                "&CIK=0001063761"
            ),
            "hq": "Indianapolis, IN",
        },
    },
]


async def seed_showcase_data(session: AsyncSession) -> SeedSummary:
    """Idempotently seed verified public REIT entities into the database."""
    from shadowbook.db.models import PublicEntity

    bind = session.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:key)"),
            {"key": _SHOWCASE_SEED_LOCK_KEY},
        )

    summary = SeedSummary()
    for ent_data in PUBLIC_ENTITIES_DATA:
        existing_ent = (
            await session.execute(
                select(PublicEntity).where(PublicEntity.slug == ent_data["slug"])
            )
        ).scalar_one_or_none()
        if existing_ent is None:
            session.add(
                PublicEntity(
                    id=_det_uuid(f"entity:{ent_data['slug']}"),
                    **ent_data,
                )
            )
            summary.public_entities_created += 1

    await session.flush()
    return summary


async def main() -> None:
    """Connect to configured DB, run idempotent public entity seed, and commit."""
    from shadowbook.db.session import dispose_engine, get_session_factory

    factory = get_session_factory()
    try:
        async with factory() as session:
            summary = await seed_showcase_data(session)
            await session.commit()
        print(
            "Shadowbook public entity seed complete: "
            f"public_entities=+{summary.public_entities_created}"
        )
    finally:
        await dispose_engine()


if __name__ == "__main__":
    asyncio.run(main())
