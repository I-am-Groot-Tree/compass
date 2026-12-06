"""Real PostgreSQL 17 verification in a fresh, uniquely named local test database."""

import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import unquote, urlsplit
from uuid import uuid4

import psycopg
import pytest
from compass_memory import items
from compass_memory.database import REVISION
from compass_memory.main import INTERNAL, app
from fastapi.testclient import TestClient
from psycopg import sql

APP = Path(__file__).resolve().parents[1]


def cli(*args, success=True):
    result = subprocess.run(
        [sys.executable, str(APP / "scripts/database.py"), *args], text=True, capture_output=True
    )
    assert (result.returncode == 0) is success, result.stdout + result.stderr
    return result.stdout.strip()


def dsn(name):
    return os.environ[name].replace("postgresql+psycopg://", "postgresql://", 1)


@pytest.fixture
def owned_database(monkeypatch):
    suffix = uuid4().hex[:10]
    for source, target in (
        ("MEMORY_TEST_ADMIN_URL", "MEMORY_PROVISION_DATABASE_URL"),
        ("MEMORY_TEST_MIGRATION_DATABASE_URL", "MEMORY_MIGRATION_DATABASE_URL"),
        ("MEMORY_TEST_DATABASE_URL", "MEMORY_DATABASE_URL"),
    ):
        if source not in os.environ:
            pytest.fail(f"Set {source} for the PostgreSQL 17 integration suite")
        url = urlsplit(dsn(source))
        if source != "MEMORY_TEST_ADMIN_URL":
            assert re.fullmatch(r"/compass_memory_test_[a-z0-9_]{1,30}", url.path)
            url = url._replace(path=url.path + "_" + suffix)
        monkeypatch.setenv(target, url.geturl())
    monkeypatch.setenv("COMPASS_MEMORY_INTERNAL_TOKEN", "integration-test")
    name = urlsplit(dsn("MEMORY_DATABASE_URL")).path[1:]
    with psycopg.connect(dsn("MEMORY_PROVISION_DATABASE_URL"), autocommit=True) as admin:
        assert admin.info.server_version // 10000 == 17
        assert not admin.execute("SELECT 1 FROM pg_database WHERE datname=%s", (name,)).fetchone()
        try:
            assert cli("provision") == "provisioned"
            yield
        finally:
            registered = admin.execute(
                "SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname=%s",
                (name,),
            ).fetchone()
            if registered == ("compass:memory/main",):
                admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(name)))


def schema_snapshot():
    with psycopg.connect(dsn("MEMORY_MIGRATION_DATABASE_URL")) as db:
        return [
            db.execute(query).fetchall()
            for query in (
                "SELECT table_name,column_name,udt_name,is_nullable,column_default "
                "FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2",
                "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE "
                "conrelid IN ('memory_items'::regclass, 'alembic_version'::regclass) ORDER BY 1",
                "SELECT indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY indexname",
                "SELECT format_type(atttypid,atttypmod) FROM pg_attribute "
                "WHERE attrelid='memory_items'::regclass AND attname='embedding'",
                "SELECT version_num FROM alembic_version",
            )
        ]


def test_migrations_sql_replay_recovery_and_runtime_grants(owned_database):
    client = TestClient(app)
    assert cli("provision") == "already_provisioned"
    assert client.get("/readyz").status_code == 503
    assert cli("migrate") == "applied"
    assert cli("migrate") == "already_applied"
    assert client.get("/readyz").json()["stage"] == "foundation"
    snapshot = schema_snapshot()
    assert snapshot[3] == [("vector(1536)",)]
    assert snapshot[4] == [(REVISION,)]
    with psycopg.connect(dsn("MEMORY_DATABASE_URL"), autocommit=True) as db:
        for query in (
            "CREATE TABLE denied(id int)",
            "CREATE TEMP TABLE denied(id int)",
            "CREATE SCHEMA denied",
            "UPDATE alembic_version SET version_num='other'",
            "DELETE FROM memory_items",
            "UPDATE memory_items SET user_id='other'",
        ):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                db.execute(query)
    cli("apply-sql", "--from", "0000", "--to", REVISION, success=False)
    assert cli("sql", "--check") == "verified"
    for args in [[], ["--from", "0000", "--to", REVISION]]:
        assert cli("downgrade") == "downgraded"
        assert client.get("/readyz").status_code == 503
        assert cli("apply-sql", *args) == "applied"
        assert schema_snapshot() == snapshot
    with psycopg.connect(dsn("MEMORY_MIGRATION_DATABASE_URL")) as db:
        db.execute("UPDATE alembic_version SET version_num='unexpected'")
    assert client.get("/readyz").status_code == 503
    cli("migrate", success=False)


def test_real_crud_scope_time_and_multilevel_search(owned_database, monkeypatch):
    cli("migrate")
    client = TestClient(app)
    owner = {
        "X-Compass-Internal-Token": "integration-test",
        "X-Compass-Tenant-Id": "A",
        "X-Compass-Workspace-Id": "W1",
        "X-Compass-User-Id": "alice",
    }
    peer = owner | {"X-Compass-User-Id": "bob"}
    other_scopes = [owner | {"X-Compass-Tenant-Id": "B"}, owner | {"X-Compass-Workspace-Id": "W2"}]

    def write(body, scope=owner):
        return client.post(INTERNAL + "/items", json=body, headers=scope)

    def load(scope=owner):
        response = client.get(INTERNAL + "/preload", headers=scope)
        assert response.status_code == 200, response.text
        return response.json()

    def search(query, scope=owner, **options):
        response = client.post(
            INTERNAL + "/search", headers=scope, json={"query": query, **options}
        )
        assert response.status_code == 200, response.text
        return response.json()

    def forget(memory_id, scope=owner):
        return client.delete(INTERNAL + "/items/" + memory_id, headers=scope).json()[
            "deleted_count"
        ]

    private = {
        "content": "记住我关注扣除退款后的净毛利口径",
        "scope_level": "user",
        "memory_type": "user_preference",
        "item_id": str(uuid4()),
        "source_run_id": "run-1",
    }
    shared = {
        "content": "华南仓搬迁",
        "scope_level": "workspace",
        "memory_type": "business_exception",
        "entity_tags": ["仓储物流"],
    }
    # An earlier transaction may lose the INSERT race. Its fresh lookup must see the later
    # winner according to the lookup statement's timestamp, even with valid_from=now().
    early = items.connect()
    early.execute("SELECT now()")
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(write, [private, private]))
    assert [reply.status_code for reply in replies] == [200, 200]
    first = replies[0].json()
    assert replies[1].json() == first
    assert first["saved"] and first["valid_to"] == ""
    with monkeypatch.context() as patch:
        patch.setattr(items, "connect", lambda: early)
        assert write(private).json() == first
    assert write(private | {"content": "其他内容"}).status_code == 409
    assert write(private, peer).status_code == 409
    second = write(shared).json()
    assert second["default_ttl_applied"]
    loaded = load()
    (item,) = loaded["active_business_context"]
    assert datetime.fromisoformat(item["valid_to"]) - datetime.fromisoformat(
        item["valid_from"]
    ) == timedelta(days=60)
    assert [p["id"] for p in loaded["user_preferences"]] == [first["memory_id"]]
    assert not load(peer)["user_preferences"]
    assert load(peer)["active_business_context"] == [item]
    for unauthorized in other_scopes:
        assert load(unauthorized) == {"user_preferences": [], "active_business_context": []}
        assert search(shared["content"], unauthorized)["items"] == []
        assert forget(second["memory_id"], unauthorized) == 0
    assert forget(second["memory_id"], peer) == 0
    assert search("净毛利")["match_stage"] == "exact"
    by_tags = search("物流拥堵如何处理")
    assert by_tags["match_stage"] == "keywords" and by_tags["items"][0]["id"] == second["memory_id"]
    assert search("完全不同领域")["match_stage"] == "recent"
    assert search("%")["match_stage"] == "recent"
    assert search(shared["content"], memory_type="decision_trace")["items"] == []
    with psycopg.connect(dsn("MEMORY_MIGRATION_DATABASE_URL")) as db:
        db.execute(
            "UPDATE memory_items SET valid_from=now()-interval '2 days',"
            "valid_to=now()-interval '1 day' WHERE id=%s",
            (second["memory_id"],),
        )
    assert not load()["active_business_context"]
    assert search("仓储", memory_type="business_exception")["items"] == []
    assert forget(first["memory_id"]) == 1 and forget(first["memory_id"]) == 0
    assert write(private).status_code == 409
    assert load() == {"user_preferences": [], "active_business_context": []}
    shared_id = write(shared).json()["memory_id"]
    peer_ids = [write(shared, peer).json()["memory_id"] for _ in range(3)]
    # The permission filter must precede ranking and LIMIT: peer's newer shared records would
    # otherwise hide this caller's only deletable match.
    assert {item["id"] for item in search("搬迁", limit=2)["items"]} <= set(peer_ids)
    matches = search("搬迁", created_by_me=True, limit=2)
    assert matches["match_stage"] == "exact" and [m["id"] for m in matches["items"]] == [shared_id]
    ambiguous = search("搬迁", peer, created_by_me=True, limit=2)
    assert len(ambiguous["items"]) == 2 and {i["id"] for i in ambiguous["items"]} <= set(peer_ids)
    assert forget(shared_id) == 1
    assert {m["id"] for m in load(peer)["active_business_context"]} == set(peer_ids)


def test_backup_downgrade_restore_and_missing_extension(owned_database):
    cli("migrate")
    url = urlsplit(dsn("MEMORY_MIGRATION_DATABASE_URL"))
    pg_env = os.environ | {
        "PGHOST": url.hostname or "",
        "PGPORT": str(url.port or 5432),
        "PGUSER": unquote(url.username or ""),
        "PGPASSWORD": unquote(url.password or ""),
        "PGDATABASE": url.path[1:],
    }
    item_id = uuid4()
    with psycopg.connect(dsn("MEMORY_MIGRATION_DATABASE_URL")) as db:
        db.execute(
            """
            INSERT INTO memory_items(id,tenant_id,workspace_id,user_id,scope_level,memory_type,
                                     memory_tier,content)
            VALUES (%s,'tenant','workspace','alice','user','decision_trace','long_term','复盘要点')
        """,
            (item_id,),
        )
    pg_command = []
    if container := os.environ.get("MEMORY_TEST_PG_CONTAINER"):
        pg_env.update(PGHOST="127.0.0.1", PGPORT="5432")
        pg_command = ["docker", "exec", "-i"]
        for name in ("PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"):
            pg_command.extend(["-e", name])
        pg_command.append(container)
    backup = subprocess.run(
        [*pg_command, "pg_dump", "-Fc", "--data-only", "-t", "public.memory_items"],
        stdout=subprocess.PIPE,
        env=pg_env,
        check=True,
    ).stdout
    assert cli("downgrade") == "downgraded"
    assert cli("migrate") == "applied"
    subprocess.run(
        [
            *pg_command,
            "pg_restore",
            "--exit-on-error",
            "--data-only",
            "--no-owner",
            "-d",
            pg_env["PGDATABASE"],
        ],
        input=backup,
        env=pg_env,
        check=True,
    )
    with psycopg.connect(dsn("MEMORY_DATABASE_URL")) as db:
        assert db.execute("SELECT id,content FROM memory_items").fetchall() == [
            (item_id, "复盘要点")
        ]
    # Exercise a missing pgvector extension independently of database/version availability.
    admin = urlsplit(dsn("MEMORY_PROVISION_DATABASE_URL"))._replace(path=url.path)
    with psycopg.connect(admin.geturl()) as db:
        db.execute("DROP EXTENSION vector CASCADE")
    assert TestClient(app).get("/readyz").status_code == 503
