import asyncio

import httpx
import pytest

from maigret.result import MaigretCheckResult, MaigretCheckStatus

from app import main


@pytest.fixture
def anyio_backend():
    return "asyncio"


def client():
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test")


class FakeSite:
    def __init__(self, tags):
        self.tags = tags


def found(name, url, tags=(), status=MaigretCheckStatus.CLAIMED):
    return name, {"site": FakeSite(list(tags)), "url_user": url, "status": MaigretCheckResult("u", name, url, status)}


@pytest.mark.anyio
@pytest.mark.parametrize("body", [
    {"username": "ab"},
    {"username": "a" * 65},
    {"username": "bad name"},
    {"username": "x/../y"},
    {"username": "<script>"},
    {"username": "ok_user", "extra": 1},
    {"username": 123},
    {},
])
async def test_invalid_input_is_rejected_without_echo(body, monkeypatch):
    called = []
    monkeypatch.setattr(main, "run_search", lambda u: called.append(u))
    async with client() as c:
        r = await c.post("/lookup", json=body)
    assert r.status_code == 400
    assert r.json() == {"detail": "invalid username"}
    assert called == []


@pytest.mark.anyio
async def test_valid_lookup_returns_found_sites(monkeypatch):
    async def fake(username):
        assert username == "john.doe-1"
        return [{"site": "GitHub", "url": "https://github.com/john.doe-1", "tags": ["coding"]}]
    monkeypatch.setattr(main, "run_search", fake)
    async with client() as c:
        r = await c.post("/lookup", json={"username": "john.doe-1"})
    assert r.status_code == 200
    assert r.json()["found"][0]["site"] == "GitHub"


@pytest.mark.anyio
async def test_only_one_lookup_at_a_time(monkeypatch):
    release = asyncio.Event()
    started = asyncio.Event()

    async def slow(_username):
        started.set()
        await release.wait()
        return []
    monkeypatch.setattr(main, "run_search", slow)
    async with client() as c:
        first = asyncio.create_task(c.post("/lookup", json={"username": "first_user"}))
        await asyncio.wait_for(started.wait(), timeout=5)
        second = await asyncio.wait_for(c.post("/lookup", json={"username": "second_user"}), timeout=5)
        assert second.status_code == 429
        assert second.json() == {"detail": "busy"}
        release.set()
        assert (await asyncio.wait_for(first, timeout=5)).status_code == 200
        third = await c.post("/lookup", json={"username": "third_user"})
        assert third.status_code == 200


@pytest.mark.anyio
async def test_hard_timeout(monkeypatch):
    async def hang(_username):
        await asyncio.sleep(5)
    monkeypatch.setattr(main, "run_search", hang)
    monkeypatch.setattr(main, "LOOKUP_TIMEOUT_S", 0.05)
    async with client() as c:
        r = await c.post("/lookup", json={"username": "slow_user"})
    assert r.status_code == 504
    assert not main._lock.locked()


def test_filter_drops_sensitive_tags_bad_urls_and_not_found():
    results = dict([
        found("GitHub", "https://github.com/u", ["coding"]),
        found("Dating", "https://dating.example/u", ["dating"]),
        found("Adult", "https://adult.example/u", ["Porn"]),
        found("Js", "javascript:alert(1)", ["social"]),
        found("Creds", "https://user:pw@example.com/u", ["social"]),
        found("Missing", "https://missing.example/u", ["social"], MaigretCheckStatus.AVAILABLE),
    ])
    out = main.filter_results(results)
    assert [o["site"] for o in out] == ["GitHub"]


def test_bundled_sites_are_top_50_without_sensitive_tags():
    sites = main.load_sites()
    assert 0 < len(sites) <= 50
    excluded = set(main.EXCLUDED_TAGS)
    for site in sites.values():
        assert not excluded.intersection(t.lower() for t in site.tags)
        assert not site.disabled
