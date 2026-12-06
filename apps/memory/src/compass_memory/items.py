import re
from dataclasses import dataclass
from typing import Annotated, Literal
from uuid import UUID, uuid4

from psycopg import sql
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .database import connect

type MemoryType = Literal[
    "business_exception",
    "action_tracking",
    "user_preference",
    "decision_trace",
    "analytical_heuristic",
    "entity_alias",
]
type Level = Literal["user", "workspace"]
MID_TERM = {"business_exception", "action_tracking"}


@dataclass(frozen=True)
class Scope:
    tenant_id: str
    workspace_id: str
    user_id: str

    def params(self):
        return {"tenant": self.tenant_id, "workspace": self.workspace_id, "user": self.user_id}


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)


class NewItem(Body):
    item_id: Annotated[UUID, Field(strict=False)] | None = None
    content: str = Field(min_length=1, max_length=500)
    memory_type: MemoryType
    scope_level: Level
    valid_days: int | None = Field(default=None, ge=0, le=3650)
    entity_tags: list[Annotated[str, StringConstraints(min_length=1, max_length=64)]] = Field(
        default_factory=list, max_length=8
    )
    source_run_id: str | None = Field(default=None, min_length=1, max_length=128)


class Search(Body):
    created_by_me: bool = False
    query: str = Field(min_length=1, max_length=200)
    memory_type: MemoryType | Literal[""] = ""
    limit: int = Field(default=5, ge=1, le=10)


class Item(BaseModel):
    id: UUID
    content: str
    memory_type: MemoryType
    scope_level: Level
    valid_from: str
    valid_to: str
    entity_tags: list[str]


class Preload(BaseModel):
    user_preferences: list[Item]
    active_business_context: list[Item]


class Results(BaseModel):
    items: list[Item]
    match_stage: Literal["exact", "keywords", "recent", "none"]


class Saved(BaseModel):
    saved: bool = True
    memory_id: UUID
    valid_to: str
    default_ttl_applied: bool
    rejected_reason: str = ""


class Deleted(BaseModel):
    deleted_ids: list[UUID]
    deleted_count: int


# Reused in every read and the soft delete so time and scope boundaries stay identical.
VISIBLE = sql.SQL("""
    tenant_id = %(tenant)s AND workspace_id = %(workspace)s
    AND (scope_level = 'workspace' OR user_id = %(user)s)
    AND status = 'active' AND valid_from <= statement_timestamp()
    AND (valid_to IS NULL OR valid_to > statement_timestamp())
""")
COLUMNS = sql.SQL("id, content, memory_type, scope_level, valid_from, valid_to, entity_tags")


def as_item(row: dict) -> Item:
    return Item.model_validate(
        row
        | {
            "valid_from": row["valid_from"].isoformat(),
            "valid_to": row["valid_to"].isoformat() if row["valid_to"] else "",
        }
    )


def preload(scope: Scope) -> Preload:
    # Each bucket gets its own SQL LIMIT, using one snapshot and one query.
    query = sql.SQL("""
        SELECT * FROM
          (SELECT {}, false AS business FROM memory_items WHERE {} AND memory_type='user_preference'
           ORDER BY created_at DESC, id DESC LIMIT 8) preferences
        UNION ALL SELECT * FROM
          (SELECT {}, true AS business FROM memory_items WHERE {} AND memory_tier='mid_term'
           ORDER BY created_at DESC, id DESC LIMIT 8) business
        ORDER BY valid_from DESC, id DESC
    """).format(COLUMNS, VISIBLE, COLUMNS, VISIBLE)
    with connect() as db:
        rows = db.execute(query, scope.params()).fetchall()
    return Preload(
        user_preferences=[as_item(row) for row in rows if not row["business"]],
        active_business_context=[as_item(row) for row in rows if row["business"]],
    )


def keywords(query: str) -> list[str]:
    # Business names are often unsegmented Chinese. Bigrams also match entity-tag fragments.
    tokens = re.findall(r"[\u3400-\u9fff]+|[^\W_]+", query.casefold())
    words = []
    for token in tokens:
        if re.fullmatch(r"[\u3400-\u9fff]{3,}", token):
            words.extend(token[i : i + 2] for i in range(len(token) - 1))
        else:
            words.append(token)
    return list(dict.fromkeys(words))


def search(scope: Scope, request: Search) -> Results:
    query = sql.SQL("""
        WITH matches AS (
            SELECT {}, created_at, CASE
                WHEN strpos(lower(content), lower(%(query)s)) > 0 THEN 1
                WHEN EXISTS (
                    SELECT 1 FROM unnest(%(terms)s::text[]) term
                    WHERE strpos(lower(content), term) > 0 OR EXISTS (
                        SELECT 1 FROM jsonb_array_elements_text(entity_tags) tag
                        WHERE strpos(lower(tag), term) > 0
                    )
                ) THEN 2 ELSE 3 END AS priority
            FROM memory_items WHERE {} AND (%(kind)s='' OR memory_type=%(kind)s)
                AND (NOT %(created_by_me)s OR user_id=%(user)s)
        )
        SELECT * FROM matches WHERE priority=(SELECT min(priority) FROM matches)
        ORDER BY created_at DESC, id DESC LIMIT %(limit)s
    """).format(COLUMNS, VISIBLE)
    with connect() as db:
        rows = db.execute(
            query,
            scope.params()
            | {
                "query": request.query,
                "kind": request.memory_type,
                "terms": keywords(request.query),
                "created_by_me": request.created_by_me,
                "limit": request.limit,
            },
        ).fetchall()
    if not rows:
        return Results(items=[], match_stage="none")
    stage = rows[0]["priority"]
    return Results(
        items=[as_item(row) for row in rows],
        match_stage="exact" if stage == 1 else "keywords" if stage == 2 else "recent",
    )


class ItemConflict(Exception):
    """The id already belongs to another request."""


def save(scope: Scope, request: NewItem) -> Saved:
    mid_term = request.memory_type in MID_TERM
    default_ttl = mid_term and not request.valid_days
    params = scope.params() | {
        "id": request.item_id or uuid4(),
        "tier": "mid_term" if mid_term else "long_term",
        "level": request.scope_level,
        "type": request.memory_type,
        "content": request.content,
        "tags": Jsonb(request.entity_tags),
        "run": request.source_run_id,
        "days": 60 if default_ttl else request.valid_days or 0,
    }
    with connect() as db:
        row = db.execute(
            """
            INSERT INTO memory_items
                (id, tenant_id, workspace_id, user_id, scope_level, memory_type, memory_tier,
                 content, entity_tags, source_run_id, valid_to)
            VALUES (%(id)s,%(tenant)s,%(workspace)s,%(user)s,%(level)s,%(type)s,%(tier)s,
                %(content)s,%(tags)s,%(run)s, now() + (NULLIF(%(days)s,0) * interval '1 day'))
            ON CONFLICT (id) DO NOTHING RETURNING id, valid_to
        """,
            params,
        ).fetchone()
        if row is None:
            # A retried durable tool call can reuse its original ID only for the same live write.
            query = sql.SQL("""
                SELECT id, valid_to FROM memory_items
                WHERE {} AND user_id=%(user)s AND id=%(id)s AND scope_level=%(level)s
                    AND memory_type=%(type)s AND content=%(content)s AND entity_tags=%(tags)s
                    AND source_run_id IS NOT DISTINCT FROM %(run)s
                    AND valid_to IS NOT DISTINCT FROM
                        valid_from + (NULLIF(%(days)s, 0) * interval '1 day')
            """).format(VISIBLE)
            row = db.execute(query, params).fetchone()
            if row is None:
                raise ItemConflict
    return Saved(
        memory_id=row["id"],
        default_ttl_applied=default_ttl,
        valid_to=row["valid_to"].isoformat() if row["valid_to"] else "",
    )


def forget(scope: Scope, item_id: UUID) -> Deleted:
    query = sql.SQL("""
        UPDATE memory_items SET status='deleted', updated_at=now()
        WHERE {} AND user_id=%(user)s AND id=%(id)s RETURNING id
    """).format(VISIBLE)
    with connect() as db:
        rows = db.execute(query, scope.params() | {"id": item_id}).fetchall()
    return Deleted(deleted_count=len(rows), deleted_ids=[row["id"] for row in rows])
