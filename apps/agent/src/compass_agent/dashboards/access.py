"""Recheck data grants without rerunning an asset's business aggregation."""

import asyncio
from typing import LiteralString, cast

import psycopg
from psycopg import sql

from compass_agent.context_runtime.source_access import _current_relations
from compass_agent.data_connections.legacy import LegacyScopeCheck
from compass_agent.data_connections.retail_access_refs import RETAIL_POLICY, expected_policy
from compass_agent.runtime.control import OwnerKey, RunRegistry
from compass_agent.semantic.execution import calculate
from compass_agent.tools.builtin.database_query import parse_read_sql


def sql_grant(connection, plan, witness):
    kind = witness.get("kind")
    if kind not in {"retail", "metadata", "semantic_open", "transient", "tenant_wide"}:
        return False
    query, relations = parse_read_sql(plan["sql"])
    if kind == "retail":
        if not witness.get("keys") or not witness.get("columns"):
            return False
        return _current_relations(connection, [witness])
    # EXPLAIN without ANALYZE checks effective relation and column permissions, including the
    # cost column of an aggregate. No fact rows or historical SQL result are read.
    with psycopg.connect(
        connection.dsn.get_secret_value(),
        connect_timeout=3,
        options=(
            "-c default_transaction_read_only=on -c statement_timeout=3000 "
            "-c search_path=pg_catalog"
        ),
    ) as conn:
        if conn.execute("SELECT session_user, current_user").fetchone() != (
            connection.role,
            connection.role,
        ):
            return False
        conn.execute(sql.SQL("EXPLAIN ") + sql.SQL(cast(LiteralString, query)))
        for relation in relations:
            row = conn.execute(
                "SELECT relkind::text,row_security_active(oid) FROM pg_class "
                "WHERE oid=to_regclass(%s)",
                (relation,),
            ).fetchone()
            if not row or row[0] not in ("r", "p"):
                return False
            if not row[1]:
                # A diagnosed RLS-bound retail query must retain its row protection.
                if isinstance(connection.scope_check, LegacyScopeCheck):
                    return False
                continue
            if not isinstance(connection.scope_check, LegacyScopeCheck):
                # Custom policies can depend on mutable row grants outside the metadata catalog.
                return False
            if not any(
                conn.execute(RETAIL_POLICY, (expected_policy(region), relation)).fetchone()
                == (True,)
                for region in (False, True)
            ):
                return False
            tenant = connection.scope_check.tenant_id
            if conn.execute(
                "SELECT sec.allowed(%s::smallint,-1::bigint)", (tenant,)
            ).fetchone() != (True,):
                return False
    return True


def metric_grant(connection, context, reviewed, witness):
    expected = witness.get("witness") or {}
    if "policies" in expected:
        # A custom RLS expression can delegate to arbitrary data, without a transferable row grant.
        return False

    async def check():
        assert context.scope.kind == "tenant"
        control = RunRegistry().register(
            OwnerKey(context.actor_user_id, context.scope.tenant_id, context.scope.workspace_id),
            lifetime_s=8,
        )
        _, live = await calculate(connection, reviewed, {}, control, check_only=True)
        if live.get("tenant_id") != expected.get("tenant_id"):
            return False
        if live.get("all_regions"):
            return True
        return not expected.get("all_regions") and set(expected["region_ids"]) <= set(
            live["region_ids"]
        )

    return asyncio.run(check())
