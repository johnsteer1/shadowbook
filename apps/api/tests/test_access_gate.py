"""Tests for how the paid-access gate behaves when misconfigured or under attack."""

from __future__ import annotations

import httpx
import pytest

from shadowbook.config import Settings

PROMOTE_BODY = {
    "name": "Houston Park",
    "asset_class": "Industrial",
    "market": "Houston, TX",
    "thesis_summary": "Public permit tracking.",
}


@pytest.mark.parametrize("blank_code", ["", "   "])
async def test_missing_access_code_locks_paid_triggers_in_production(
    api_client: httpx.AsyncClient, test_settings: Settings, blank_code: str
) -> None:
    test_settings.environment = "production"
    test_settings.app_access_code = blank_code

    unlock = await api_client.post("/api/auth/unlock", json={"access_code": " "})
    assert unlock.status_code == 503
    assert "set-cookie" not in unlock.headers

    status = await api_client.get("/api/auth/status")
    assert status.json() == {"unlocked": False, "gate_configured": False}

    for path, body in [
        ("/api/twins/promote", PROMOTE_BODY),
        ("/api/twins/any/deep-research", {}),
        ("/api/screen", {"prompt": "Industrial park in Houston"}),
    ]:
        res = await api_client.post(path, json=body)
        assert res.status_code == 503, path
        assert "APP_ACCESS_CODE" in res.json()["detail"]


async def test_missing_access_code_stays_open_for_local_development(
    api_client: httpx.AsyncClient, test_settings: Settings
) -> None:
    test_settings.environment = "development"
    test_settings.app_access_code = ""
    assert (await api_client.get("/api/auth/status")).json()["unlocked"] is True
    res = await api_client.post("/api/twins/promote", json=PROMOTE_BODY)
    assert res.status_code == 201


async def _guess(client: httpx.AsyncClient, forwarded_for: str, code: str = "wrong") -> int:
    res = await client.post(
        "/api/auth/unlock",
        json={"access_code": code},
        headers={"x-forwarded-for": forwarded_for},
    )
    return res.status_code


async def test_forged_forwarded_address_does_not_reset_the_unlock_limit(
    api_client: httpx.AsyncClient,
) -> None:
    """Via the web app: `<forged>, <real client>, <web app>`."""
    codes = [await _guess(api_client, f"10.0.0.{i}, 203.0.113.7, 198.51.100.1") for i in range(11)]
    assert codes == [403] * 10 + [429]

    # Someone else, coming through the same web app, is not locked out.
    other = await _guess(api_client, "203.0.113.8, 198.51.100.1", "test-secret-code")
    assert other == 200


async def test_total_unlock_limit_holds_when_every_attempt_looks_like_a_new_client(
    api_client: httpx.AsyncClient,
) -> None:
    """Direct to the API: the caller controls every hop except the last."""
    codes = [await _guess(api_client, f"10.0.0.{i}, 203.0.113.7") for i in range(51)]
    assert codes == [403] * 50 + [429]
