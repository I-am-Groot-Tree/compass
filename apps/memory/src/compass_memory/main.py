import logging
import os
from secrets import compare_digest
from typing import Literal
from uuid import UUID

import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from . import items
from .database import REVISION, ConfigurationError, connect

app = FastAPI(title="Compass Memory", version="0.1.0")
INTERNAL = "/internal/v1/memory"
logger = logging.getLogger(__name__)


class Health(BaseModel):
    status: Literal["ok"] = "ok"
    service: Literal["compass-memory"] = "compass-memory"
    stage: Literal["foundation"] = "foundation"


@app.middleware("http")
async def authorize(request: Request, call_next):
    if request.url.path.startswith(INTERNAL + "/"):
        token = os.getenv("COMPASS_MEMORY_INTERNAL_TOKEN", "")
        supplied = request.headers.get("X-Compass-Internal-Token", "")
        if not token or not compare_digest(supplied.encode(), token.encode()):
            return JSONResponse({"detail": "Unauthorized"}, status_code=401)
        ids = [
            request.headers.get("X-Compass-" + name + "-Id", "").strip()
            for name in ("Tenant", "Workspace", "User")
        ]
        if any(not identifier or len(identifier) > 128 for identifier in ids):
            return JSONResponse({"detail": "Missing or invalid Memory scope"}, status_code=403)
        request.state.scope = items.Scope(*ids)
    return await call_next(request)


@app.exception_handler(psycopg.Error)
@app.exception_handler(ConfigurationError)
def unavailable(request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse({"detail": "Memory storage unavailable"}, status_code=503)


@app.get("/healthz")
def health() -> Health:
    return Health()


@app.get("/readyz")
def readiness() -> Health:
    with connect() as db:
        row = db.execute("""
            SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname='vector') AS vector,
                   to_regclass('public.memory_items') IS NOT NULL AS items,
                   (SELECT array_agg(version_num) FROM public.alembic_version) AS revisions
        """).fetchone()
        if not row or not row["vector"] or not row["items"] or row["revisions"] != [REVISION]:
            raise HTTPException(503, "Memory storage unavailable")
    return Health()


@app.get(INTERNAL + "/preload")
def preload(request: Request) -> items.Preload:
    return items.preload(request.state.scope)


@app.post(INTERNAL + "/search")
def search(body: items.Search, request: Request) -> items.Results:
    return items.search(request.state.scope, body)


@app.post(INTERNAL + "/items")
def save(body: items.NewItem, request: Request) -> items.Saved:
    try:
        result = items.save(request.state.scope, body)
    except items.ItemConflict as exc:
        raise HTTPException(409, "Conflicting Memory write") from exc
    logger.info("memory_saved id=%s type=%s", result.memory_id, body.memory_type)
    return result


@app.delete(INTERNAL + "/items/{item_id}")
def forget(item_id: UUID, request: Request) -> items.Deleted:
    result = items.forget(request.state.scope, item_id)
    if result.deleted_count:
        logger.info("memory_deleted id=%s", item_id)
    return result
