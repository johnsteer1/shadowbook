"""Tests for Radar, Evals & Unit Economics, and Permalink Briefs APIs."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta, timezone

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.api.routes.briefs import _as_utc as briefs_as_utc
from shadowbook.api.routes.evals import _as_utc as evals_as_utc
from shadowbook.api.routes.radar import _as_utc as radar_as_utc
from shadowbook.db.models import (
    AgentRun,
    AltDataSnapshot,
    ApiUsageLedger,
    Event,
    Feedback,
    Hypothesis,
    PublicEntity,
    Twin,
)


async def test_radar_empty_database_returns_five_tracks(api_client: httpx.AsyncClient) -> None:
    response = await api_client.get("/api/radar")
    assert response.status_code == 200
    payload = response.json()

    assert payload["days"] == 90
    assert payload["total_snapshots"] == 0
    assert len(payload["signals"]) == 5
    assert [s["signal_type"] for s in payload["signals"]] == [
        "permits",
        "zoning",
        "sec_filings",
        "hiring_velocity",
        "cmbs_distress",
    ]
    assert all(s["snapshot_count"] == 0 for s in payload["signals"])
    assert payload["series"] == []
    assert payload["recent_snapshots"] == []
    assert payload["public_entities"] == []


async def test_radar_aggregates_and_filters_five_tracks(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    now = datetime.now(tz=UTC)

    prologis = PublicEntity(
        slug="prologis-reit",
        name="Prologis Inc.",
        entity_type="reit",
        ticker="PLD",
        cik="0001045609",
        market="Dallas-Fort Worth",
        website_url="https://www.prologis.com",
    )
    phoenix_dev = PublicEntity(
        slug="phoenix-logistics-partners",
        name="Phoenix Logistics Partners",
        entity_type="developer",
        ticker=None,
        market="Phoenix",
        website_url="https://example.com/phoenix-logistics",
    )
    db_session.add_all([prologis, phoenix_dev])
    await db_session.flush()

    snapshots = [
        AltDataSnapshot(
            entity_id=prologis.id,
            signal_type="permits",
            market="Dallas-Fort Worth",
            metric_name="Industrial Building Permits (MSF)",
            metric_value=14.2,
            metric_unit="MSF",
            baseline_value=10.0,
            delta_pct=None,  # Should be derived as +42.0%
            source_url="https://dallascityhall.com/permits/2025-q1",
            captured_at=now - timedelta(days=2),
        ),
        AltDataSnapshot(
            entity_id=phoenix_dev.id,
            signal_type="permits",
            market="Phoenix",
            metric_name="Industrial Building Permits (MSF)",
            metric_value=8.5,
            metric_unit="MSF",
            baseline_value=10.0,
            delta_pct=-15.0,
            source_url="https://phoenix.gov/pdd/permits",
            captured_at=now - timedelta(days=12),
        ),
        AltDataSnapshot(
            entity_id=prologis.id,
            signal_type="zoning",
            market="Dallas-Fort Worth",
            metric_name="Industrial Rezoning Petitions",
            metric_value=19.0,
            metric_unit="filings",
            baseline_value=15.0,
            delta_pct=26.67,
            source_url="https://dallascityhall.com/zoning/docket",
            captured_at=now - timedelta(days=5),
        ),
        AltDataSnapshot(
            entity_id=prologis.id,
            signal_type="sec_filings",
            market="Dallas-Fort Worth",
            metric_name="Same-Store NOI Growth",
            metric_value=6.4,
            metric_unit="%",
            baseline_value=5.8,
            delta_pct=10.34,
            source_url="https://www.sec.gov/edgar/browse/?CIK=0001045609",
            captured_at=now - timedelta(days=3),
        ),
        AltDataSnapshot(
            entity_id=prologis.id,
            signal_type="hiring_velocity",
            market="Dallas-Fort Worth",
            metric_name="Logistics Operator Openings",
            metric_value=310.0,
            metric_unit="roles",
            baseline_value=250.0,
            delta_pct=24.0,
            source_url="https://www.prologis.com/careers",
            captured_at=now - timedelta(days=4),
        ),
        AltDataSnapshot(
            entity_id=None,
            signal_type="cmbs_distress",
            market="Phoenix",
            metric_name="Special Servicing Rate",
            metric_value=4.8,
            metric_unit="%",
            baseline_value=3.2,
            delta_pct=50.0,
            source_url="javascript:alert(1)",  # Must be sanitized to None
            captured_at=now - timedelta(days=1),
        ),
        # Outside default 90-day lookback window
        AltDataSnapshot(
            entity_id=prologis.id,
            signal_type="permits",
            market="Dallas-Fort Worth",
            metric_name="Industrial Building Permits (MSF)",
            metric_value=9.0,
            metric_unit="MSF",
            baseline_value=9.0,
            delta_pct=0.0,
            source_url="https://dallascityhall.com/permits/archive",
            captured_at=now - timedelta(days=120),
        ),
    ]
    db_session.add_all(snapshots)
    await db_session.commit()

    # Default 90-day overview
    response = await api_client.get("/api/radar")
    assert response.status_code == 200
    data = response.json()

    assert data["total_snapshots"] == 6
    assert data["available_markets"] == ["Dallas-Fort Worth", "Phoenix"]
    assert len(data["signals"]) == 5

    by_type = {item["signal_type"]: item for item in data["signals"]}
    assert by_type["permits"]["snapshot_count"] == 2
    assert by_type["permits"]["latest_value"] == 14.2
    assert by_type["permits"]["delta_pct"] == 42.0
    assert by_type["cmbs_distress"]["latest_source_url"] is None

    # Chronological series order
    dates = [pt["date"] for pt in data["series"]]
    assert dates == sorted(dates)
    assert len(data["public_entities"]) == 2

    # Signal-type filter
    permits_res = await api_client.get("/api/radar", params={"signal_type": "permits"})
    assert permits_res.status_code == 200
    permits_data = permits_res.json()
    assert permits_data["signal_type_filter"] == "permits"
    assert permits_data["total_snapshots"] == 2
    assert all(pt["signal_type"] == "permits" for pt in permits_data["series"])
    assert all(row["signal_type"] == "permits" for row in permits_data["recent_snapshots"])
    assert permits_data["recent_snapshots"][0]["entity_ticker"] == "PLD"
    # All 5 signal summary cards remain available for switching tracks
    assert len(permits_data["signals"]) == 5

    # Market filter
    dfw_res = await api_client.get("/api/radar", params={"market": "Dallas-Fort Worth"})
    assert dfw_res.status_code == 200
    dfw_data = dfw_res.json()
    assert dfw_data["market_filter"] == "Dallas-Fort Worth"
    assert dfw_data["total_snapshots"] == 4
    assert all(row["market"] == "Dallas-Fort Worth" for row in dfw_data["recent_snapshots"])
    assert [entity["slug"] for entity in dfw_data["public_entities"]] == ["prologis-reit"]
    assert dfw_data["public_entities"][0]["snapshot_count"] == 4


async def test_evals_summary_empty_and_seeded(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    empty_res = await api_client.get("/api/evals/summary")
    assert empty_res.status_code == 200
    empty_data = empty_res.json()
    assert empty_data["spend"]["total_spend_usd"] == 0.0
    assert empty_data["spend"]["parallel_daily_spend_cap_usd"] == 10.0
    assert empty_data["agents"]["total_runs"] == 0
    assert empty_data["calibration"]["precision_pct"] is None
    assert empty_data["calibration"]["signal_to_noise_ratio"] is None

    now = datetime.now(tz=UTC)
    two_days_ago = now - timedelta(days=2)

    ledger_entries = [
        ApiUsageLedger(
            service="parallel",
            endpoint="/v1/search",
            model_or_sku="parallel-search-pro",
            units=1.0,
            estimated_cost_usd=1.25,
            latency_ms=420,
            status_code=200,
            recorded_at=now - timedelta(hours=3),
        ),
        ApiUsageLedger(
            service="parallel",
            endpoint="/v1/tasks",
            model_or_sku="parallel-deep-research",
            units=1.0,
            estimated_cost_usd=0.75,
            latency_ms=800,
            status_code=200,
            recorded_at=now - timedelta(hours=6),
        ),
        ApiUsageLedger(
            service="parallel",
            endpoint="/v1/search",
            model_or_sku="parallel-search-pro",
            units=1.0,
            estimated_cost_usd=0.50,
            latency_ms=380,
            status_code=502,
            recorded_at=two_days_ago,
        ),
        ApiUsageLedger(
            service="openrouter",
            endpoint="/api/v1/chat/completions",
            model_or_sku="openrouter:google/gemini-4-neon",
            units=1.0,
            estimated_cost_usd=0.40,
            latency_ms=1200,
            status_code=200,
            recorded_at=now - timedelta(hours=2),
        ),
    ]
    db_session.add_all(ledger_entries)

    runs = [
        AgentRun(
            agent_name="screener_agent",
            model_name="openrouter:google/gemini-4-neon",
            status="completed",
            input_summary="Red-team screen: Dallas infill logistics park",
            messages_json=[{"role": "user", "content": "huge raw payload should not be returned"}],
            input_tokens=2000,
            output_tokens=1000,
            estimated_cost_usd=0.30,
            latency_ms=1500,
            started_at=now - timedelta(hours=2),
            completed_at=now - timedelta(hours=2) + timedelta(seconds=2),
        ),
        AgentRun(
            agent_name="triage_agent",
            model_name="openrouter:deepseek/deepseek-v4.1-flash-1214",
            status="failed",
            input_summary="Triage municipal permit alert",
            messages_json=[{"role": "system", "content": "raw trace"}],
            input_tokens=1000,
            output_tokens=200,
            estimated_cost_usd=0.10,
            latency_ms=500,
            error_message="Upstream rate limit",
            started_at=now - timedelta(hours=1),
            completed_at=now - timedelta(hours=1) + timedelta(seconds=1),
        ),
    ]
    db_session.add_all(runs)
    await db_session.flush()

    feedback_items = [
        Feedback(
            agent_run_id=runs[0].id,
            rating="critical_catch",
            comment="Caught unannounced adjacent zoning variance early.",
            channel="web",
            actor_label="IC Lead",
            created_at=now - timedelta(hours=1),
        ),
        Feedback(
            agent_run_id=runs[0].id,
            rating="useful",
            comment="Solid public permit citation.",
            channel="web",
            actor_label="Analyst",
            created_at=now - timedelta(hours=2),
        ),
        Feedback(
            agent_run_id=runs[1].id,
            rating="useful",
            comment="Clear threshold summary.",
            channel="teams",
            actor_label="PM",
            created_at=now - timedelta(hours=3),
        ),
        Feedback(
            agent_run_id=runs[1].id,
            rating="noise",
            comment="Duplicate municipal docket listing.",
            channel="web",
            actor_label="Analyst",
            created_at=now - timedelta(hours=4),
        ),
    ]
    db_session.add_all(feedback_items)
    await db_session.commit()

    response = await api_client.get("/api/evals/summary", params={"days": 30})
    assert response.status_code == 200
    payload = response.json()

    spend = payload["spend"]
    assert spend["total_spend_usd"] == 2.9
    assert spend["parallel_spend_usd"] == 2.5
    assert spend["openrouter_spend_usd"] == 0.4
    assert spend["parallel_spend_24h_usd"] == 2.0
    assert spend["parallel_daily_spend_cap_usd"] == 10.0
    assert spend["parallel_cap_utilization_pct"] == 20.0
    assert spend["total_calls"] == 4
    assert spend["error_count"] == 1
    assert spend["error_rate_pct"] == 25.0
    assert spend["avg_latency_ms"] == 700.0
    assert len(spend["daily_spend"]) >= 2

    agents = payload["agents"]
    assert agents["total_runs"] == 2
    assert agents["completed_runs"] == 1
    assert agents["failed_runs"] == 1
    assert agents["success_rate_pct"] == 50.0
    assert agents["avg_cost_per_run_usd"] == 0.2
    assert agents["avg_input_tokens"] == 1500.0
    assert agents["avg_output_tokens"] == 600.0
    assert agents["avg_total_tokens"] == 2100.0
    assert len(agents["recent_runs"]) == 2
    assert "messages_json" not in agents["recent_runs"][0]

    calibration = payload["calibration"]
    assert calibration["total_feedback"] == 4
    assert calibration["counts_by_rating"] == {
        "useful": 2,
        "critical_catch": 1,
        "noise": 1,
        "inaccurate": 0,
        "other": 0,
    }
    assert calibration["precision_pct"] == 75.0
    assert calibration["signal_to_noise_ratio"] == 3.0
    assert len(calibration["recent_feedback"]) == 4


async def test_permalink_briefs_resolution_and_404(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    now = datetime.now(tz=UTC)
    twin = Twin(
        slug="dfw-infill-logistics-park",
        name="DFW Infill Logistics Park",
        asset_class="Industrial Logistics",
        market="Dallas-Fort Worth",
        submarket="Great Southwest",
        status="active",
        is_showcase=True,
        thesis_summary="Last-mile infill industrial park benefiting from constrained zoning.",
        public_address="2400 Avenue E East, Arlington, TX",
        public_source_urls=[
            "https://www.arlingtontx.gov/city_hall/departments/planning",
            "javascript:void(0)",
        ],
    )
    db_session.add(twin)
    await db_session.flush()

    hyp_breached = Hypothesis(
        twin_id=twin.id,
        title="Competing Spec Industrial Supply Remains Below 3.5 MSF",
        description="Speculative completions within 5-mile radius stay muted.",
        category="supply",
        current_prob=0.28,
        breach_threshold=0.35,
        direction="below",
        status="breached",
        evidence_summary="Three new municipal permits totaled 4.1 MSF in Q1.",
    )
    hyp_healthy = Hypothesis(
        twin_id=twin.id,
        title="In-Place Rents Mark-to-Market Above 18%",
        description="Public REIT comps show positive leasing spreads.",
        category="rent_growth",
        current_prob=0.78,
        breach_threshold=0.45,
        direction="below",
        status="monitoring",
        evidence_summary="Prologis 10-K disclosures cite 22% cash re-leasing spreads in DFW.",
    )
    db_session.add_all([hyp_breached, hyp_healthy])

    event = Event(
        twin_id=twin.id,
        source="parallel_monitor",
        severity="critical",
        title="4.1 MSF Competing Spec Warehouse Permits Approved in Great Southwest",
        summary="City of Arlington approved three large-bay industrial building permits.",
        citations=[
            {
                "title": "Arlington Building Permit Docket Q1",
                "url": "https://www.arlingtontx.gov/permits/q1-docket",
                "publisher": "City of Arlington",
            }
        ],
        triage_status="triaged",
        occurred_at=now - timedelta(hours=6),
    )
    standalone_event = Event(
        twin_id=None,
        source="sec_edgar",
        severity="alert",
        title="National Industrial REIT Reports Rising Sublease Availability",
        summary="8-K filing notes 60bps uptick in Sunbelt sublease inventory.",
        citations=[
            {
                "title": "SEC Form 8-K Filing",
                "url": "https://www.sec.gov/Archives/edgar/data/1045609/8k.htm",
            }
        ],
        triage_status="triaged",
        occurred_at=now - timedelta(hours=3),
    )
    db_session.add_all([event, standalone_event])
    await db_session.commit()

    # 1. Resolve by Twin slug
    slug_res = await api_client.get("/api/briefs/dfw-infill-logistics-park")
    assert slug_res.status_code == 200
    slug_brief = slug_res.json()
    assert slug_brief["resolved_kind"] == "twin"
    assert slug_brief["twin_slug"] == "dfw-infill-logistics-park"
    assert slug_brief["title"] == "DFW Infill Logistics Park"
    assert len(slug_brief["hypotheses"]) == 2
    assert slug_brief["hypotheses"][0]["status"] == "breached"
    assert len(slug_brief["key_events"]) == 1
    assert slug_brief["public_source_urls"] == [
        "https://www.arlingtontx.gov/city_hall/departments/planning",
        "https://www.arlingtontx.gov/permits/q1-docket",
    ]
    assert "100% Public-Data Brief" in slug_brief["disclaimer"]

    # 2. Resolve by Twin UUID
    twin_uuid_res = await api_client.get(f"/api/briefs/{twin.id}")
    assert twin_uuid_res.status_code == 200
    assert twin_uuid_res.json()["resolved_kind"] == "twin"
    assert twin_uuid_res.json()["twin_slug"] == "dfw-infill-logistics-park"

    # 3. Resolve by Event UUID (linked to Twin)
    event_res = await api_client.get(f"/api/briefs/{event.id}")
    assert event_res.status_code == 200
    event_brief = event_res.json()
    assert event_brief["resolved_kind"] == "event"
    assert event_brief["event_id"] == str(event.id)
    assert event_brief["twin_slug"] == "dfw-infill-logistics-park"
    assert event_brief["title"] == event.title
    assert len(event_brief["hypotheses"]) == 2
    assert event_brief["key_events"][0]["id"] == str(event.id)

    # 4. Resolve by standalone Event UUID (no twin)
    standalone_res = await api_client.get(f"/api/briefs/{standalone_event.id}")
    assert standalone_res.status_code == 200
    standalone_brief = standalone_res.json()
    assert standalone_brief["resolved_kind"] == "event"
    assert standalone_brief["twin_slug"] is None
    assert standalone_brief["asset_class"] == "Public Market Signal"

    # 5. Unknown slug & unknown UUID -> 404
    not_found_slug = await api_client.get("/api/briefs/nonexistent-deal-slug")
    assert not_found_slug.status_code == 404

    not_found_uuid = await api_client.get(f"/api/briefs/{uuid.uuid4()}")
    assert not_found_uuid.status_code == 404


async def test_evals_excludes_auth_unlock_fail_counts_transport_failures_and_running_runs(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    now = datetime.now(tz=UTC)

    db_session.add_all(
        [
            # Successful Parallel call
            ApiUsageLedger(
                service="parallel",
                endpoint="/v1/search",
                model_or_sku="parallel-search-pro",
                units=1.0,
                estimated_cost_usd=1.00,
                latency_ms=300,
                status_code=200,
                metadata_json={"state": "completed"},
                recorded_at=now - timedelta(hours=1),
            ),
            # Parallel transport failure (status_code=0, metadata_json.state="failed")
            ApiUsageLedger(
                service="parallel",
                endpoint="/v1/search",
                model_or_sku="parallel-search-pro",
                units=1.0,
                estimated_cost_usd=0.50,
                latency_ms=100,
                status_code=0,
                metadata_json={"state": "failed", "error": "ConnectTimeout"},
                recorded_at=now - timedelta(minutes=30),
            ),
            # Auth unlock failure row — must be excluded from all evals spend & error metrics
            ApiUsageLedger(
                service="auth_unlock_fail",
                endpoint="/api/auth/unlock",
                model_or_sku="access_code",
                units=1.0,
                estimated_cost_usd=0.0,
                latency_ms=5,
                status_code=401,
                metadata_json={},
                recorded_at=now - timedelta(minutes=15),
            ),
        ]
    )

    db_session.add_all(
        [
            AgentRun(
                agent_name="screener_agent",
                model_name="openrouter:google/gemini-4-neon",
                status="completed",
                input_summary="Completed run 1",
                messages_json=[],
                input_tokens=1000,
                output_tokens=500,
                estimated_cost_usd=0.20,
                latency_ms=1200,
                started_at=now - timedelta(hours=3),
                completed_at=now - timedelta(hours=3) + timedelta(seconds=2),
            ),
            AgentRun(
                agent_name="screener_agent",
                model_name="openrouter:google/gemini-4-neon",
                status="completed",
                input_summary="Completed run 2",
                messages_json=[],
                input_tokens=1000,
                output_tokens=500,
                estimated_cost_usd=0.20,
                latency_ms=1200,
                started_at=now - timedelta(hours=2),
                completed_at=now - timedelta(hours=2) + timedelta(seconds=2),
            ),
            AgentRun(
                agent_name="triage_agent",
                model_name="openrouter:deepseek/deepseek-v4.1-flash-1214",
                status="failed",
                input_summary="Failed run",
                messages_json=[],
                input_tokens=500,
                output_tokens=100,
                estimated_cost_usd=0.05,
                latency_ms=400,
                error_message="Timeout",
                started_at=now - timedelta(hours=1),
                completed_at=now - timedelta(hours=1) + timedelta(seconds=1),
            ),
            # In-flight running run must not depress success_rate_pct
            AgentRun(
                agent_name="research_agent",
                model_name="openrouter:google/gemini-4-neon",
                status="running",
                input_summary="In-flight research run",
                messages_json=[],
                input_tokens=200,
                output_tokens=0,
                estimated_cost_usd=0.01,
                latency_ms=0,
                started_at=now - timedelta(minutes=2),
                completed_at=None,
            ),
        ]
    )
    await db_session.commit()

    response = await api_client.get("/api/evals/summary", params={"days": 30})
    assert response.status_code == 200
    payload = response.json()

    spend = payload["spend"]
    # Only the 2 parallel rows are counted; auth_unlock_fail is excluded
    assert spend["total_calls"] == 2
    assert spend["other_spend_usd"] == 0.0
    assert spend["parallel_spend_usd"] == 1.5
    assert spend["parallel_spend_24h_usd"] == 1.5
    # Transport failure (status_code=0, state=failed) increments error_count & error_rate_pct
    assert spend["error_count"] == 1
    assert spend["error_rate_pct"] == 50.0

    agents = payload["agents"]
    assert agents["total_runs"] == 4
    assert agents["completed_runs"] == 2
    assert agents["failed_runs"] == 1
    # Denominator is finished_runs (2 + 1 = 3), not total_runs (4)
    assert agents["success_rate_pct"] == 66.67


async def test_radar_entity_snapshot_count_respects_market_filter(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    now = datetime.now(tz=UTC)
    entity = PublicEntity(
        slug="national-industrial-reit",
        name="National Industrial REIT",
        entity_type="reit",
        ticker="NIR",
        market="Dallas-Fort Worth",
        website_url="https://example.com/nir",
    )
    db_session.add(entity)
    await db_session.flush()

    db_session.add_all(
        [
            AltDataSnapshot(
                entity_id=entity.id,
                signal_type="permits",
                market="Dallas-Fort Worth",
                metric_name="DFW Permits",
                metric_value=12.0,
                metric_unit="MSF",
                baseline_value=10.0,
                delta_pct=20.0,
                captured_at=now - timedelta(days=2),
            ),
            AltDataSnapshot(
                entity_id=entity.id,
                signal_type="zoning",
                market="Dallas-Fort Worth",
                metric_name="DFW Zoning",
                metric_value=5.0,
                metric_unit="filings",
                baseline_value=4.0,
                delta_pct=25.0,
                captured_at=now - timedelta(days=3),
            ),
            # Snapshot for the same entity in a DIFFERENT market
            AltDataSnapshot(
                entity_id=entity.id,
                signal_type="permits",
                market="Phoenix",
                metric_name="Phoenix Permits",
                metric_value=9.0,
                metric_unit="MSF",
                baseline_value=8.0,
                delta_pct=12.5,
                captured_at=now - timedelta(days=1),
            ),
        ]
    )
    await db_session.commit()

    # Unfiltered: entity has all 3 snapshots across markets
    all_res = await api_client.get("/api/radar")
    assert all_res.status_code == 200
    all_entities = {e["slug"]: e for e in all_res.json()["public_entities"]}
    assert all_entities["national-industrial-reit"]["snapshot_count"] == 3

    # Filtered to Dallas-Fort Worth: entity snapshot_count only counts the 2 DFW snapshots
    dfw_res = await api_client.get("/api/radar", params={"market": "Dallas-Fort Worth"})
    assert dfw_res.status_code == 200
    dfw_entities = {e["slug"]: e for e in dfw_res.json()["public_entities"]}
    assert dfw_entities["national-industrial-reit"]["snapshot_count"] == 2


async def test_briefs_bounds_events_query_to_top_12_and_normalizes_utc(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    now = datetime.now(tz=UTC)
    twin = Twin(
        slug="high-activity-twin",
        name="High Activity Twin",
        asset_class="Industrial",
        market="Phoenix",
        status="active",
        thesis_summary="Twin with more than 12 historical events.",
    )
    db_session.add(twin)
    await db_session.flush()

    for idx in range(15):
        db_session.add(
            Event(
                twin_id=twin.id,
                source="parallel_monitor",
                severity="info",
                title=f"Event #{idx:02d}",
                summary=f"Summary {idx}",
                citations=[],
                triage_status="triaged",
                occurred_at=now - timedelta(hours=idx),
            )
        )
    await db_session.commit()

    res = await api_client.get("/api/briefs/high-activity-twin")
    assert res.status_code == 200
    brief = res.json()
    assert len(brief["key_events"]) == 12
    assert [ev["title"] for ev in brief["key_events"]] == [f"Event #{idx:02d}" for idx in range(12)]

    # Verify _as_utc normalizes offset-aware non-UTC datetimes to UTC in all three routes
    plus_five = timezone(timedelta(hours=5))
    aware_dt = datetime(2026, 3, 15, 2, 30, 0, tzinfo=plus_five)
    expected_utc = datetime(2026, 3, 14, 21, 30, 0, tzinfo=UTC)
    for fn in (briefs_as_utc, radar_as_utc, evals_as_utc):
        normalized = fn(aware_dt)
        assert normalized == expected_utc
        assert normalized.tzinfo == UTC
