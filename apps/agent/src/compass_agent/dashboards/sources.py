"""Resolve producer-issued plans under current workspace credentials and Registry grants."""

import asyncio
from datetime import UTC, date, datetime, timedelta

import psycopg
from psycopg import sql

from compass_agent.context_runtime.source_access import recheck_enabled
from compass_agent.dashboards.access import metric_grant, sql_grant
from compass_agent.dashboards.replay import refresh_sql
from compass_agent.data_connections.connections import DataConnections
from compass_agent.data_connections.retail_access_refs import MAX_KEYS, reference, retail_projection
from compass_agent.data_connections.transport import read_database
from compass_agent.documents.client import verify
from compass_agent.models.errors import ModelError
from compass_agent.runtime.control import OwnerKey, RunRegistry
from compass_agent.runtime.private_state import digest
from compass_agent.semantic import client
from compass_agent.semantic.execution import calculate, choose_connection, json_value
from compass_agent.tools.builtin.database_query import _ALLOWED_RELATIONS
from compass_agent.tools.contracts import ToolRejected


def current_sources(store, tx, context, asset):
    """Read access metadata from Agent and Web; never replay a source query to render a card."""
    if not recheck_enabled(store):
        return set(asset.bindings_json["datasets"])
    targets = DataConnections(store.engine, store.source_settings).bindings_for_run(context.scope)
    current = {str(b.connection_id or b.workspace_id): b for b in targets}
    visible = set()
    decisions = {}
    granted = {}
    for key, binding in asset.bindings_json["datasets"].items():
        source = binding["source"]
        plan, witness = source["query"], source["witness"]
        connection = current.get(plan.get("connection_id"))
        if (
            not connection
            or connection.revision != plan.get("revision", witness.get("revision"))
            or (plan.get("role") and plan["role"] != connection.role)
        ):
            continue
        # Run-bound, personally authorized raw results have no transferable row-scope witness.
        if (
            witness.get("kind") in {"transient", "semantic_open"} or not witness
        ) and asset.created_by_user_id != context.actor_user_id:
            continue
        try:
            snap = source.get("search_snapshot") or plan.get("search_snapshot")
            if snap:
                kind = "detail" if plan["kind"] == "sql_query" else "semantic"
                if (
                    kind not in snap["kinds"]
                    or str(connection.connection_id or connection.workspace_id)
                    != snap.get("connectionId")
                    or connection.revision != snap.get("connectionRevision")
                ):
                    continue
                if kind not in decisions:
                    decisions[kind] = verify(
                        store.source_settings, context, asset.source_run_id, kinds=[kind]
                    )
                if not decisions[kind]:
                    continue
            ref = (binding["source_query_id"], digest(witness))
            if ref in granted:
                if granted[ref]:
                    visible.add(key)
                continue
            if plan["kind"] == "metric_query":
                ids = {k: plan[k] for k in ("asset_id", "version_id", "binding_id")}
                answer = client.request(
                    store.source_settings,
                    context,
                    asset.source_run_id,
                    "binding",
                    ids,
                    witness.get("pins"),
                )
                granted[ref] = choose_connection(
                    targets, answer["binding"]
                ) == connection and metric_grant(connection, context, answer["binding"], witness)
            else:
                granted[ref] = sql_grant(connection, plan, witness)
            if not granted[ref]:
                continue
        except (psycopg.Error, ToolRejected):
            continue
        except ModelError as exc:
            if exc.status >= 500:
                raise
            continue
        visible.add(key)
    return visible


def metric_windows(parameters, kind, start, end):
    """Keep a snapshot's original half-open period; daily cube buckets require one day each."""
    if kind == "snapshot_table":
        duration = date.fromisoformat(parameters["end"]) - date.fromisoformat(parameters["start"])
        if duration.days < 1:
            raise ValueError("请提供可刷新的指标统计窗口。")
        stop = end + timedelta(days=1)
        yield end, stop - duration, stop
        return
    day = start
    while day <= end:
        yield day, day, day + timedelta(days=1)
        day += timedelta(days=1)


def fetch_rows(store, context, asset, binding, start, end):
    plan = binding["source"]["query"]
    connections = DataConnections(store.engine, store.source_settings).bindings_for_run(
        context.scope
    )
    current = next(
        (b for b in connections if str(b.connection_id or b.workspace_id) == plan["connection_id"]),
        None,
    )
    if not current or (
        recheck_enabled(store)
        and current.revision != plan.get("revision", binding["source"]["witness"].get("revision"))
    ):
        raise ModelError("source_access_denied", 403)

    async def execute():
        control = RunRegistry().register(
            OwnerKey(context.actor_user_id, asset.tenant_id, asset.workspace_id), lifetime_s=30
        )
        if plan["kind"] == "metric_query":
            ids = {k: plan[k] for k in ("asset_id", "version_id", "binding_id")}
            result = await asyncio.to_thread(
                client.request,
                store.source_settings,
                context,
                asset.source_run_id,
                "binding",
                ids,
                binding["source"]["witness"].get("pins"),
            )
            reviewed = result["binding"]
            if choose_connection(connections, reviewed) != current:
                raise ModelError("source_access_denied", 403)
            rows = []
            current_scope = {}
            for day, begin, stop in metric_windows(plan["parameters"], binding["kind"], start, end):
                params = {
                    **plan["parameters"],
                    "start": begin.isoformat(),
                    "end": stop.isoformat(),
                    "as_of": datetime.now(UTC).isoformat(),
                }
                records, current_scope = await calculate(current, reviewed, params, control)
                for record in records:
                    detail = record.get("detail")
                    if not isinstance(detail, dict):
                        detail = {}
                    rows.append(
                        {
                            **record,
                            **{k: detail[k] for k in ("numerator", "denominator") if k in detail},
                            (binding.get("date_column") or "stat_date"): day.isoformat(),
                        }
                    )
            return rows, {**binding["source"]["witness"], "witness": current_scope}

        last_date = asset.spec_json.get("date_range", {}).get("end")
        query, relations = refresh_sql(
            plan["sql"], binding, start, end, date.fromisoformat(last_date) if last_date else None
        )

        async def read(cursor):
            await cursor.execute("SET LOCAL search_path=pg_catalog")
            if relations:
                await cursor.execute(_ALLOWED_RELATIONS, (relations,))
                if not set(relations) <= {row[0] for row in await cursor.fetchall()}:
                    raise ModelError("source_access_denied", 403)
            # Source SQL was recorded by database_query; date values and identifiers stay separate.
            from typing import LiteralString, cast

            statement = sql.SQL("SELECT * FROM ({}) AS materialized").format(
                sql.SQL(cast(LiteralString, query))
            )
            column = binding.get("date_column")
            if column and binding["kind"] == "snapshot_table":
                # A snapshot may constrain a source date without selecting it, e.g. a stock
                # ranking. Its inner predicate was already moved to the delivery window.
                # Inspect the authorized output shape before applying a projected-row filter.
                await cursor.execute(statement + sql.SQL(" LIMIT 0"))
                if column not in {field.name for field in cursor.description or ()}:
                    column = None
            if column:
                statement += sql.SQL(" WHERE {}::date BETWEEN {} AND {}").format(
                    sql.Identifier(column), sql.Literal(start), sql.Literal(end)
                )
            await cursor.execute(statement)
            names = [d.name for d in cursor.description or ()]
            rows = []
            while page := await cursor.fetchmany(1024):
                rows.extend(
                    {k: json_value(v) for k, v in zip(names, row, strict=True)} for row in page
                )
                if len(rows) > 100000:
                    raise ValueError(
                        "daily aggregation exceeds the configured source result capacity"
                    )
            witness = binding["source"]["witness"]
            if witness.get("kind") == "retail" and rows:
                # The cap bounds region keys, not returned facts. The witness may cover more
                # regions than this one day; any later permission reduction then fails closed.
                projection = await retail_projection(cursor, current, query)
                if projection:
                    key_sql = sql.SQL(cast(LiteralString, projection[0]))
                    await cursor.execute(
                        sql.SQL(
                            "SELECT relation,tenant,region FROM ({}) AS authorized LIMIT {}"
                        ).format(key_sql, sql.Literal(MAX_KEYS + 1))
                    )
                    keys = [
                        {"relation": r, "tenant": t, "region": g}
                        for r, t, g in await cursor.fetchall()
                    ]
                    new = reference(current, projection, keys)
                else:
                    new = {"kind": "transient"}
                if new["kind"] != "retail":
                    witness = {"kind": "tenant_wide"}
                else:
                    keys = {
                        (k["relation"], k["tenant"], k["region"]): k
                        for k in witness["keys"] + new["keys"]
                    }
                    witness = {**new, "keys": list(keys.values())}
            return rows, witness

        return await control.perform(
            lambda: read_database(current, control, read, repeatable_read=True), timeout_s=15
        )

    return asyncio.run(execute())
