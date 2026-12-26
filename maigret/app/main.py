"""ShadowTrace Maigret wrapper.

POST /lookup {"username": "..."} -> {"found": [{"site", "url", "tags"}]}
- username must match ^[A-Za-z0-9._-]{3,64}$
- top 50 ranked sites of Maigret's bundled database (no auto-update), sensitive tags excluded
- hard timeout per lookup, at most one lookup at a time (429 "busy" otherwise)
- never logs usernames or results
"""

import asyncio
import logging
import os
import re
from typing import Any, Dict, List
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, field_validator

import maigret
from maigret.db_updater import BUNDLED_DB_PATH
from maigret.sites import MaigretDatabase

USERNAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,64}$")
TOP_SITES = 50
# Maigret 0.6.6 tag names (resources/data.json "tags"): intimate, health, belief, crime, location, anonymity networks
EXCLUDED_TAGS = [
    "porn", "erotic", "webcam", "dating",
    "medicine", "psychology", "religion", "esoteric",
    "gambling", "cybercriminal", "hacking", "firearms",
    "tor", "i2p", "geosocial", "torrent",
]
LOOKUP_TIMEOUT_S = float(os.environ.get("MAIGRET_LOOKUP_TIMEOUT_S", "50"))
SITE_TIMEOUT_S = float(os.environ.get("MAIGRET_SITE_TIMEOUT_S", "10"))

logger = logging.getLogger("maigret-wrapper")
logger.setLevel(logging.ERROR)
logging.getLogger("maigret").setLevel(logging.ERROR)

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
_lock = asyncio.Lock()
_sites: Dict[str, Any] | None = None


class LookupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str

    @field_validator("username")
    @classmethod
    def check_username(cls, v: str) -> str:
        if not USERNAME_RE.fullmatch(v):
            raise ValueError("invalid username")
        return v


@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, _exc: RequestValidationError) -> JSONResponse:
    # never echo the input back
    return JSONResponse(status_code=400, content={"detail": "invalid username"})


def load_sites() -> Dict[str, Any]:
    """Top 50 username sites, disabled and sensitive-tag sites excluded. Mirrors appended by Maigret are cut."""
    global _sites
    if _sites is None:
        db = MaigretDatabase().load_from_path(BUNDLED_DB_PATH)
        ranked = db.ranked_sites_dict(top=TOP_SITES, excluded_tags=EXCLUDED_TAGS, disabled=False, id_type="username")
        _sites = dict(list(ranked.items())[:TOP_SITES])
    return _sites


def _http_url(url: Any) -> str | None:
    if not isinstance(url, str) or len(url) > 2048:
        return None
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.netloc or "@" in parts.netloc:
        return None
    return url


def filter_results(results: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Found sites only, http(s) URLs only, sensitive tags dropped again (defence in depth)."""
    excluded = set(EXCLUDED_TAGS)
    out: List[Dict[str, Any]] = []
    for name, r in (results or {}).items():
        status = r.get("status") if isinstance(r, dict) else None
        if status is None or not getattr(status, "is_found", lambda: False)():
            continue
        site = r.get("site")
        tags = [str(t).lower() for t in (getattr(site, "tags", None) or [])]
        if excluded.intersection(tags):
            continue
        url = _http_url(r.get("url_user"))
        if not url:
            continue
        out.append({"site": str(name)[:100], "url": url, "tags": tags[:10]})
        if len(out) >= TOP_SITES:
            break
    return out


async def run_search(username: str) -> List[Dict[str, Any]]:
    results = await maigret.search(
        username=username,
        site_dict=load_sites(),
        logger=logger,
        timeout=SITE_TIMEOUT_S,
        no_progressbar=True,
        is_parsing_enabled=False,
        max_connections=20,
    )
    return filter_results(results)


@app.get("/health")
async def health() -> Dict[str, Any]:
    return {"status": "ok", "sites": len(load_sites())}


@app.post("/lookup")
async def lookup(body: LookupRequest) -> Dict[str, Any]:
    if _lock.locked():
        raise HTTPException(status_code=429, detail="busy")
    async with _lock:
        try:
            found = await asyncio.wait_for(run_search(body.username), timeout=LOOKUP_TIMEOUT_S)
        except asyncio.TimeoutError:
            raise HTTPException(status_code=504, detail="lookup timed out")
        except Exception:
            raise HTTPException(status_code=502, detail="lookup failed")
    return {"found": found}
