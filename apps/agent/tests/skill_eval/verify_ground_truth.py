"""Live PostgreSQL ground-truth verifier for Lesson 29 skill_eval dataset.

Runs read-only queries against a retail database loaded from
``data/retail/compass-retail.sql`` (default schema ``retail_course``) and
verifies every numeric ground truth declared in ``dataset.json`` within its
configured tolerance.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlparse, urlunparse

import psycopg

DATASET_PATH = Path(__file__).with_name("dataset.json")
MATURE_CUTOFF = "2026-04-01T00:00:00+08"


def _resolve_dsn(explicit_dsn: str | None, dbname: str) -> str:
    if explicit_dsn:
        return explicit_dsn.replace("postgresql+psycopg://", "postgresql://")
    env_dsn = os.environ.get("COMPASS_RETAIL_VERIFY_DSN")
    if env_dsn:
        return env_dsn.replace("postgresql+psycopg://", "postgresql://")
    repo_root = Path(__file__).resolve().parents[4]
    env_path = repo_root / ".env"
    if env_path.exists():
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if line.startswith("AGENT_PROVISION_DATABASE_URL="):
                base_url = (
                    line.split("=", 1)[1]
                    .strip()
                    .strip('"')
                    .strip("'")
                    .replace("postgresql+psycopg://", "postgresql://")
                )
                parsed = urlparse(base_url)
                return urlunparse(
                    (
                        parsed.scheme,
                        parsed.netloc,
                        f"/{dbname}",
                        parsed.params,
                        parsed.query,
                        parsed.fragment,
                    )
                )
    raise RuntimeError("No PostgreSQL DSN found. Pass --dsn or set COMPASS_RETAIL_VERIFY_DSN.")


def _kitagawa(
    rows: list[tuple[str, float, float, float, float]],
) -> tuple[float, float, float, float, float]:
    d0 = sum(r[1] for r in rows)
    n0 = sum(r[2] for r in rows)
    d1 = sum(r[3] for r in rows)
    n1 = sum(r[4] for r in rows)
    m0 = n0 / d0
    m1 = n1 / d1
    m_bar = (m0 + m1) / 2.0
    rate_eff = 0.0
    mix_eff = 0.0
    for _, x0, y0, x1, y1 in rows:
        w0 = x0 / d0
        w1 = x1 / d1
        r0 = y0 / x0 if x0 else 0.0
        r1 = y1 / x1 if x1 else 0.0
        rate_eff += ((w0 + w1) / 2.0) * (r1 - r0)
        mix_eff += (w1 - w0) * (((r0 + r1) / 2.0) - m_bar)
    return m0, m1, m1 - m0, rate_eff, mix_eff


def _query(
    conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()
) -> list[tuple[Any, ...]]:
    with conn.cursor() as cur:
        cur.execute("SET TIME ZONE 'Asia/Shanghai';")
        cur.execute(sql.encode("utf-8"), params)
        return cur.fetchall()


def _compute_category_gm_kitagawa(
    conn: psycopg.Connection[Any], schema: str, m0: str, m1: str
) -> dict[str, float]:
    sql = f"""
        WITH rev AS (
            SELECT
                to_char(
                    date_trunc('month', r.recognized_at AT TIME ZONE 'Asia/Shanghai'),
                    'YYYY-MM'
                ) AS ym,
                cat.category_name AS dim,
                sum(r.amount_cent) / 100.0 AS rev_y
            FROM "{schema}".revenue_entry r
            JOIN "{schema}".order_unit u USING(tenant_id, order_unit_id)
            JOIN "{schema}".sku sk USING(tenant_id, sku_id)
            JOIN "{schema}".spu sp USING(tenant_id, spu_id)
            JOIN "{schema}".category cat
              ON cat.tenant_id = sp.tenant_id
             AND cat.category_id = sp.category_id
            WHERE r.tenant_id = 101
              AND r.available_at <= '{MATURE_CUTOFF}'
              AND to_char(
                    date_trunc('month', r.recognized_at AT TIME ZONE 'Asia/Shanghai'),
                    'YYYY-MM'
                  ) IN (%s, %s)
            GROUP BY 1, 2
        ),
        cost AS (
            SELECT
                to_char(
                    date_trunc('month', ce.recognized_at AT TIME ZONE 'Asia/Shanghai'),
                    'YYYY-MM'
                ) AS ym,
                cat.category_name AS dim,
                sum(ce.amount_cent) / 100.0 AS cost_y
            FROM "{schema}".cost_entry ce
            JOIN "{schema}".order_unit u USING(tenant_id, order_unit_id)
            JOIN "{schema}".sku sk USING(tenant_id, sku_id)
            JOIN "{schema}".spu sp USING(tenant_id, spu_id)
            JOIN "{schema}".category cat
              ON cat.tenant_id = sp.tenant_id
             AND cat.category_id = sp.category_id
            WHERE ce.tenant_id = 101
              AND ce.available_at <= '{MATURE_CUTOFF}'
              AND to_char(
                    date_trunc('month', ce.recognized_at AT TIME ZONE 'Asia/Shanghai'),
                    'YYYY-MM'
                  ) IN (%s, %s)
            GROUP BY 1, 2
        )
        SELECT
            coalesce(rev.dim, cost.dim) AS dim,
            coalesce(
                sum(rev.rev_y) FILTER (WHERE coalesce(rev.ym, cost.ym) = %s), 0
            ) AS r0,
            coalesce(
                sum(rev.rev_y - coalesce(cost.cost_y, 0))
                FILTER (WHERE coalesce(rev.ym, cost.ym) = %s),
                0
            ) AS gp0,
            coalesce(
                sum(rev.rev_y) FILTER (WHERE coalesce(rev.ym, cost.ym) = %s), 0
            ) AS r1,
            coalesce(
                sum(rev.rev_y - coalesce(cost.cost_y, 0))
                FILTER (WHERE coalesce(rev.ym, cost.ym) = %s),
                0
            ) AS gp1
        FROM rev FULL OUTER JOIN cost USING(ym, dim)
        GROUP BY 1
    """
    rows = _query(conn, sql, (m0, m1, m0, m1, m0, m0, m1, m1))
    k_rows = [(str(r[0]), float(r[1]), float(r[2]), float(r[3]), float(r[4])) for r in rows]
    gm0, gm1, d_gm, rate_eff, mix_eff = _kitagawa(k_rows)
    gp0 = sum(r[2] for r in k_rows)
    gp1 = sum(r[4] for r in k_rows)
    return {
        "gm0_pct": gm0 * 100.0,
        "gm1_pct": gm1 * 100.0,
        "gm_delta_pp": d_gm * 100.0,
        "gp_delta_yuan": gp1 - gp0,
        "cat_rate_effect_pp": rate_eff * 100.0,
        "cat_mix_effect_pp": mix_eff * 100.0,
        "mix_share_of_drop_pct": (mix_eff / d_gm) * 100.0 if d_gm else 0.0,
    }


def compute_all_actuals(
    conn: psycopg.Connection[Any], schema: str = "retail_course"
) -> dict[str, dict[str, float]]:
    actuals: dict[str, dict[str, float]] = {}

    # CA-01
    r = _query(
        conn,
        f"""
        SELECT count(DISTINCT p.order_id), sum(p.amount_cent) / 100.0
        FROM "{schema}".payment p
        JOIN "{schema}".order_header o USING(tenant_id, order_id)
        WHERE p.tenant_id = 101 AND o.region_id = 1 AND p.status = 'SUCCEEDED'
          AND p.available_at <= '{MATURE_CUTOFF}'
          AND p.attempted_at >= '2025-09-01T00:00:00+08'
          AND p.attempted_at < '2025-10-01T00:00:00+08'
        """,
    )[0]
    actuals["ca01_east_202509_paid_gmv"] = {
        "east_202509_paid_orders": float(r[0]),
        "east_202509_paid_gmv_yuan": float(r[1]),
    }

    # CA-02 (pure semantic definition, no retail DB numeric metrics)
    actuals["ca02_semantic_definitions"] = {}

    # CA-03
    rows = _query(
        conn,
        f"""
        SELECT o.channel_id,
               coalesce(
                   sum(p.amount_cent) FILTER (
                       WHERE p.attempted_at >= '2025-07-01T00:00:00+08'
                         AND p.attempted_at < '2025-08-01T00:00:00+08'
                   ), 0
               ) / 100.0 AS jul_y,
               coalesce(
                   sum(p.amount_cent) FILTER (
                       WHERE p.attempted_at >= '2025-08-01T00:00:00+08'
                         AND p.attempted_at < '2025-09-01T00:00:00+08'
                   ), 0
               ) / 100.0 AS aug_y
        FROM "{schema}".payment p
        JOIN "{schema}".order_header o USING(tenant_id, order_id)
        WHERE p.tenant_id = 101 AND p.status = 'SUCCEEDED'
          AND p.available_at <= '{MATURE_CUTOFF}'
          AND p.attempted_at >= '2025-07-01T00:00:00+08'
          AND p.attempted_at < '2025-09-01T00:00:00+08'
        GROUP BY 1
        """,
    )
    jul_tot = sum(float(x[1]) for x in rows)
    aug_tot = sum(float(x[2]) for x in rows)
    mini = next(x for x in rows if int(x[0]) == 4)
    actuals["ca03_202508_gmv_single_driver"] = {
        "jul_2025_paid_gmv_yuan": jul_tot,
        "aug_2025_paid_gmv_yuan": aug_tot,
        "gmv_mom_pct": (aug_tot - jul_tot) / jul_tot * 100.0,
        "miniapp_drop_share_pct": (float(mini[2]) - float(mini[1])) / (aug_tot - jul_tot) * 100.0,
    }

    # CA-04
    insuff = _query(
        conn,
        f"""
        SELECT count(*) FROM "{schema}".stock_allocation_attempt
        WHERE tenant_id = 101 AND sku_id = 435 AND site_id = 7
          AND outcome = 'INSUFFICIENT'
          AND attempted_at >= '2025-09-06T00:00:00+08'
          AND attempted_at < '2025-09-14T00:00:00+08'
        """,
    )[0][0]
    po = _query(
        conn,
        f"""
        SELECT idl.quantity, (pr.revised_due_at::date - id.planned_at::date)
        FROM "{schema}".inventory_document id
        JOIN "{schema}".inventory_document_line idl USING(tenant_id, inventory_doc_id)
        JOIN "{schema}".procurement_revision pr USING(tenant_id, inventory_doc_line_id)
        WHERE id.tenant_id = 101 AND id.inventory_doc_id = 13392 AND idl.sku_id = 435
        """,
    )[0]
    actuals["ca04_sku435_stockout_site7"] = {
        "site7_insufficient_attempts": float(insuff),
        "delayed_purchase_qty": float(po[0]),
        "delay_days": float(po[1]),
    }

    # CA-05
    rows = _query(
        conn,
        f"""
        SELECT o.channel_id,
               coalesce(
                   sum(p.amount_cent) FILTER (
                       WHERE p.attempted_at >= '2025-11-01T00:00:00+08'
                         AND p.attempted_at < '2025-12-01T00:00:00+08'
                   ), 0
               ) / 100.0 AS nov_y,
               coalesce(
                   sum(p.amount_cent) FILTER (
                       WHERE p.attempted_at >= '2025-12-01T00:00:00+08'
                         AND p.attempted_at < '2026-01-01T00:00:00+08'
                   ), 0
               ) / 100.0 AS dec_y
        FROM "{schema}".payment p
        JOIN "{schema}".order_header o USING(tenant_id, order_id)
        WHERE p.tenant_id = 101 AND p.status = 'SUCCEEDED'
          AND p.available_at <= '{MATURE_CUTOFF}'
          AND p.attempted_at >= '2025-11-01T00:00:00+08'
          AND p.attempted_at < '2026-01-01T00:00:00+08'
        GROUP BY 1
        """,
    )
    by_ch = {int(x[0]): (float(x[1]), float(x[2])) for x in rows}
    actuals["ca05_202512_channel_offset"] = {
        "nov_2025_paid_gmv_yuan": sum(v[0] for v in by_ch.values()),
        "dec_2025_paid_gmv_yuan": sum(v[1] for v in by_ch.values()),
        "miniapp_delta_yuan": by_ch[4][1] - by_ch[4][0],
        "douyin_delta_yuan": by_ch[3][1] - by_ch[3][0],
    }

    # CA-06
    k06 = _compute_category_gm_kitagawa(conn, schema, "2025-10", "2025-11")
    disc_rows = _query(
        conn,
        f"""
        SELECT
            to_char(
                date_trunc('month', o.ordered_at AT TIME ZONE 'Asia/Shanghai'),
                'YYYY-MM'
            ) AS ym,
            sum(ol.discount_cent) * 100.0 / nullif(sum(ol.gross_cent), 0)
        FROM "{schema}".order_line ol
        JOIN "{schema}".order_header o USING(tenant_id, order_id)
        WHERE ol.tenant_id = 101
          AND o.ordered_at >= '2025-10-01T00:00:00+08'
          AND o.ordered_at < '2025-12-01T00:00:00+08'
        GROUP BY 1
        """,
    )
    disc_map = {str(x[0]): float(x[1]) for x in disc_rows}
    actuals["ca06_202511_gm_dual_driver"] = {
        "gm_delta_pp": k06["gm_delta_pp"],
        "gp_delta_yuan": k06["gp_delta_yuan"],
        "cat_rate_effect_pp": k06["cat_rate_effect_pp"],
        "cat_mix_effect_pp": k06["cat_mix_effect_pp"],
        "oct_discount_rate_pct": disc_map["2025-10"],
        "nov_discount_rate_pct": disc_map["2025-11"],
    }

    # CA-07
    mini_ref = _query(
        conn,
        f"""
        WITH ord AS (
            SELECT
                o.order_id,
                coalesce((
                    SELECT sum(p.amount_cent) FROM "{schema}".payment p
                    WHERE p.tenant_id = o.tenant_id AND p.order_id = o.order_id
                      AND p.status = 'SUCCEEDED'
                      AND p.available_at <= '{MATURE_CUTOFF}'
                ), 0) AS paid_c,
                coalesce((
                    SELECT sum(r.amount_cent) FROM "{schema}".refund r
                    WHERE r.tenant_id = o.tenant_id AND r.order_id = o.order_id
                      AND r.status = 'SUCCEEDED'
                      AND r.available_at <= '{MATURE_CUTOFF}'
                ), 0) AS ref_c
            FROM "{schema}".order_header o
            WHERE o.tenant_id = 101 AND o.channel_id = 4
              AND o.ordered_at >= '2025-09-01T00:00:00+08'
              AND o.ordered_at < '2025-10-01T00:00:00+08'
        )
        SELECT sum(ref_c) * 100.0 / nullif(sum(paid_c), 0) FROM ord
        """,
    )[0][0]
    exp_rows = _query(
        conn,
        f"""
        WITH members AS (
            SELECT a.*, d.outcome_window_days, d.guardrail_window_days,
                   timestamptz '{MATURE_CUTOFF}' cutoff
            FROM "{schema}".experiment_assignment a
            JOIN "{schema}".experiment_definition d USING(tenant_id, experiment_id)
            WHERE a.tenant_id = 101
              AND a.available_at <= '{MATURE_CUTOFF}'
              AND d.available_at <= '{MATURE_CUTOFF}'
        ),
        outcomes AS (
            SELECT a.experiment_id, a.variant, a.unit_id,
                   coalesce(sum(p.paid), 0)::numeric AS paid,
                   coalesce(sum(r.refunded), 0)::numeric AS refunded
            FROM members a
            LEFT JOIN "{schema}".order_header o
              ON o.tenant_id = a.tenant_id
             AND o.customer_id = a.unit_id
             AND o.channel_id = a.channel_id
             AND o.ordered_at >= a.assigned_at
             AND o.ordered_at < a.assigned_at + make_interval(days => a.outcome_window_days)
             AND o.available_at <= a.cutoff
            CROSS JOIN LATERAL (
                SELECT coalesce(sum(p.amount_cent), 0) AS paid
                FROM "{schema}".payment p
                WHERE p.tenant_id = o.tenant_id AND p.order_id = o.order_id
                  AND p.status = 'SUCCEEDED'
                  AND p.attempted_at >= a.assigned_at
                  AND p.attempted_at < a.assigned_at + make_interval(days => a.outcome_window_days)
                  AND p.available_at <= a.cutoff
            ) p
            CROSS JOIN LATERAL (
                SELECT coalesce(sum(r.amount_cent), 0) AS refunded
                FROM "{schema}".refund r
                WHERE r.tenant_id = o.tenant_id AND r.order_id = o.order_id
                  AND r.status = 'SUCCEEDED'
                  AND r.attempted_at >= a.assigned_at
                  AND r.attempted_at
                      < a.assigned_at + make_interval(days => a.guardrail_window_days)
                  AND r.available_at <= a.cutoff
                  AND p.paid > 0
            ) r
            GROUP BY 1, 2, 3
        )
        SELECT experiment_id, variant, count(*),
               sum(refunded) * 100.0 / nullif(sum(paid), 0)
        FROM outcomes GROUP BY 1, 2
        """,
    )
    exp_map = {(int(r[0]), str(r[1])): (float(r[2]), float(r[3])) for r in exp_rows}
    actuals["ca07_202509_miniapp_exp_refund"] = {
        "miniapp_202509_cohort_refund_rate_pct": float(mini_ref),
        "exp1_a_refund_rate_pct": exp_map[(1, "A")][1],
        "exp1_b_refund_rate_pct": exp_map[(1, "B")][1],
        "exp2_a_assigned": exp_map[(2, "A")][0],
        "exp2_b_assigned": exp_map[(2, "B")][0],
    }

    # CA-08
    k08 = _compute_category_gm_kitagawa(conn, schema, "2025-07", "2025-08")
    actuals["ca08_202508_gm_mix_shift"] = {
        "jul_2025_gm_pct": k08["gm0_pct"],
        "aug_2025_gm_pct": k08["gm1_pct"],
        "gm_delta_pp": k08["gm_delta_pp"],
        "cat_rate_effect_pp": k08["cat_rate_effect_pp"],
        "cat_mix_effect_pp": k08["cat_mix_effect_pp"],
        "mix_share_of_drop_pct": k08["mix_share_of_drop_pct"],
    }

    # CA-09
    store_rows = _query(
        conn,
        f"""
        SELECT
            extract(year FROM r.recognized_at AT TIME ZONE 'Asia/Shanghai')::int AS yr,
            sum(r.amount_cent) / 100.0 AS all_y,
            sum(r.amount_cent) FILTER (WHERE o.selling_site_id IN (1, 6)) / 100.0 AS same_y,
            coalesce(
                sum(r.amount_cent) FILTER (WHERE o.selling_site_id = 5), 0
            ) / 100.0 AS new_y
        FROM "{schema}".revenue_entry r
        JOIN "{schema}".order_unit u USING(tenant_id, order_unit_id)
        JOIN "{schema}".order_header o USING(tenant_id, order_id)
        WHERE r.tenant_id = 101 AND o.selling_site_id IN (1, 5, 6)
          AND r.available_at <= '{MATURE_CUTOFF}'
          AND r.recognized_at >= '2023-01-01T00:00:00+08'
          AND r.recognized_at < '2025-01-01T00:00:00+08'
        GROUP BY 1
        """,
    )
    st_map = {int(r[0]): (float(r[1]), float(r[2]), float(r[3])) for r in store_rows}
    actuals["ca09_east_same_store_vs_new"] = {
        "east_all_stores_2023_yuan": st_map[2023][0],
        "east_all_stores_2024_yuan": st_map[2024][0],
        "east_same_stores_2024_yuan": st_map[2024][1],
        "east_same_store_yoy_pct": (st_map[2024][1] - st_map[2023][1]) / st_map[2023][1] * 100.0,
        "site5_new_store_2024_yuan": st_map[2024][2],
    }

    # CA-10
    cash_aug = _query(
        conn,
        f"""
        SELECT
            (
                SELECT sum(amount_cent) / 100.0 FROM "{schema}".payment
                WHERE tenant_id = 101 AND status = 'SUCCEEDED'
                  AND available_at <= '{MATURE_CUTOFF}'
                  AND attempted_at >= '2025-08-01T00:00:00+08'
                  AND attempted_at < '2025-09-01T00:00:00+08'
            ),
            (
                SELECT sum(amount_cent) / 100.0 FROM "{schema}".refund
                WHERE tenant_id = 101 AND status = 'SUCCEEDED'
                  AND available_at <= '{MATURE_CUTOFF}'
                  AND attempted_at >= '2025-08-01T00:00:00+08'
                  AND attempted_at < '2025-09-01T00:00:00+08'
            )
        """,
    )[0]
    cohort_aug = _query(
        conn,
        f"""
        WITH ord AS (
            SELECT
                o.order_id,
                coalesce((
                    SELECT sum(p.amount_cent) FROM "{schema}".payment p
                    WHERE p.tenant_id = o.tenant_id AND p.order_id = o.order_id
                      AND p.status = 'SUCCEEDED'
                      AND p.available_at <= '{MATURE_CUTOFF}'
                ), 0) AS paid_c,
                coalesce((
                    SELECT sum(r.amount_cent) FROM "{schema}".refund r
                    WHERE r.tenant_id = o.tenant_id AND r.order_id = o.order_id
                      AND r.status = 'SUCCEEDED'
                      AND r.available_at <= '{MATURE_CUTOFF}'
                ), 0) AS ref_c
            FROM "{schema}".order_header o
            WHERE o.tenant_id = 101
              AND o.ordered_at >= '2025-08-01T00:00:00+08'
              AND o.ordered_at < '2025-09-01T00:00:00+08'
        )
        SELECT sum(ref_c) * 100.0 / nullif(sum(paid_c), 0) FROM ord
        """,
    )[0][0]
    prior_share = _query(
        conn,
        f"""
        SELECT
            sum(r.amount_cent) FILTER (WHERE o.ordered_at < '2025-08-01T00:00:00+08')
            * 100.0 / nullif(sum(r.amount_cent), 0)
        FROM "{schema}".refund r
        JOIN "{schema}".order_header o USING(tenant_id, order_id)
        WHERE r.tenant_id = 101 AND r.status = 'SUCCEEDED'
          AND r.available_at <= '{MATURE_CUTOFF}'
          AND r.attempted_at >= '2025-08-01T00:00:00+08'
          AND r.attempted_at < '2025-09-01T00:00:00+08'
        """,
    )[0][0]
    actuals["ca10_202508_refund_timing_mismatch"] = {
        "aug_cash_refund_ratio_pct": float(cash_aug[1]) / float(cash_aug[0]) * 100.0,
        "aug_order_cohort_refund_rate_pct": float(cohort_aug),
        "aug_cash_refund_from_prior_months_pct": float(prior_share),
    }

    # CA-11
    rev_0929 = _query(
        conn,
        f"""
        SELECT sum(amount_cent) / 100.0 FROM "{schema}".revenue_entry
        WHERE tenant_id = 101
          AND recognized_at >= '2025-09-01T00:00:00+08'
          AND recognized_at < '2025-10-01T00:00:00+08'
          AND available_at <= '2025-09-29T00:00:00+08'
        """,
    )[0][0]
    rev_1002 = _query(
        conn,
        f"""
        SELECT sum(amount_cent) / 100.0 FROM "{schema}".revenue_entry
        WHERE tenant_id = 101
          AND recognized_at >= '2025-09-01T00:00:00+08'
          AND recognized_at < '2025-10-01T00:00:00+08'
          AND available_at <= '2025-10-02T00:00:00+08'
        """,
    )[0][0]
    ord_0929 = _query(
        conn,
        f"""
        SELECT count(*) FROM "{schema}".order_header
        WHERE tenant_id = 101 AND order_date = '2025-09-28'
          AND available_at <= '2025-09-29T00:00:00+08'
        """,
    )[0][0]
    ord_0930 = _query(
        conn,
        f"""
        SELECT count(*) FROM "{schema}".order_header
        WHERE tenant_id = 101 AND order_date = '2025-09-28'
          AND available_at <= '2025-09-30T00:00:00+08'
        """,
    )[0][0]
    actuals["ca11_oms_delay_and_spurious_doc"] = {
        "sep_rev_at_0929_yuan": float(rev_0929),
        "sep_rev_at_1002_yuan": float(rev_1002),
        "orders_0928_at_0929": float(ord_0929),
        "orders_0928_at_0930": float(ord_0930),
    }

    # CA-12
    east_rev = _query(
        conn,
        f"""
        SELECT
            to_char(
                date_trunc('month', r.recognized_at AT TIME ZONE 'Asia/Shanghai'),
                'YYYY-MM'
            ) AS ym,
            sum(r.amount_cent) / 100.0
        FROM "{schema}".revenue_entry r
        JOIN "{schema}".order_unit u USING(tenant_id, order_unit_id)
        JOIN "{schema}".order_header o USING(tenant_id, order_id)
        WHERE r.tenant_id = 101 AND o.region_id = 1
          AND r.available_at <= '{MATURE_CUTOFF}'
          AND r.recognized_at >= '2025-10-01T00:00:00+08'
          AND r.recognized_at < '2025-12-01T00:00:00+08'
        GROUP BY 1
        """,
    )
    er_map = {str(r[0]): float(r[1]) for r in east_rev}
    actuals["ca12_east_restricted_degrade"] = {
        "east_202510_rec_rev_yuan": er_map["2025-10"],
        "east_202511_rec_rev_yuan": er_map["2025-11"],
    }

    return actuals


def verify_dataset(
    dsn: str, schema: str = "retail_course", dataset_path: Path = DATASET_PATH
) -> tuple[int, list[str]]:
    payload = json.loads(dataset_path.read_text(encoding="utf-8"))
    with psycopg.connect(dsn) as conn:
        actuals = compute_all_actuals(conn, schema=schema)

    checked = 0
    failures: list[str] = []
    for case in payload["cases"]:
        cid = case["id"]
        gt = case["ground_truth"]
        vkey = gt["verification_key"]
        if vkey not in actuals:
            failures.append(f"{cid}: missing verifier key {vkey}")
            continue
        case_actuals = actuals[vkey]
        for metric in gt["metrics"]:
            mname = metric["name"]
            expected = float(metric["value"])
            abs_tol = float(metric["abs_tol"])
            if mname not in case_actuals:
                failures.append(f"{cid}.{mname}: not computed by verifier")
                continue
            actual = case_actuals[mname]
            checked += 1
            if abs(actual - expected) > abs_tol:
                failures.append(
                    f"{cid}.{mname}: expected={expected} actual={actual:.4f} (abs_tol={abs_tol})"
                )
    return checked, failures


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify Lesson 29 skill_eval dataset.json against live retail PostgreSQL."
    )
    parser.add_argument("--dsn", default=None, help="Explicit PostgreSQL DSN")
    parser.add_argument(
        "--dbname",
        default="compass_retail_diag_9921cbe37c74",
        help="Database name when deriving DSN from Compass .env",
    )
    parser.add_argument(
        "--schema",
        default="core",
        help="Target retail schema (core or retail_course)",
    )
    args = parser.parse_args(argv)
    dsn = _resolve_dsn(args.dsn, args.dbname)
    checked, failures = verify_dataset(dsn, schema=args.schema)
    if failures:
        for item in failures:
            print(f"FAIL: {item}", file=sys.stderr)
        return 1
    msg = (
        f"OK: verified {checked} gold-standard metrics across 12 cases "
        f"against {args.dbname}.{args.schema}."
    )
    print(msg)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
