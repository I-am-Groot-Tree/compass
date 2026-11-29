"""Idempotent built-in marketplace MCP preset definitions and sync helper."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID, uuid5

from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from compass_agent.plugins.entities import PluginCatalogItem

PRESET_NAMESPACE = UUID("6e2b4b12-8b92-4d3d-9690-000000000028")


@dataclass(frozen=True, slots=True)
class BuiltinPluginPreset:
    slug: str
    name: str
    summary: str
    endpoint: str
    auth_type: str  # "none" | "bearer"
    discovered_tools: tuple[dict, ...]


DEFAULT_BUILTIN_PRESETS: tuple[BuiltinPluginPreset, ...] = (
    BuiltinPluginPreset(
        slug="retail_promo_mcp",
        name="零售大促排期与竞品价格 MCP",
        summary=(
            "查询大促活动排期、满减规则与核心单品竞品实时券后价监测数据"
            "（标准 Streamable HTTP MCP）。"
        ),
        endpoint="http://127.0.0.1:8198/mcp",
        auth_type="none",
        discovered_tools=(
            {
                "name": "get_promotion_schedule",
                "description": "按月份或渠道查询大促活动排期、折扣规则与主推 SKU 清单。",
                "inputSchema": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        "month": {"type": "string", "description": "查询月份，如 2026-11"},
                        "channel": {"type": "string", "description": "可选渠道筛选，如 天猫/抖音"},
                    },
                },
            },
            {
                "name": "get_competitor_prices",
                "description": "查询指定 SKU 或品类近 7 天竞品平台券后价与价差变化。",
                "inputSchema": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        "sku_code": {"type": "string", "description": "商品 SKU 编码或关键词"},
                        "days": {"type": "integer", "description": "回看天数（1..30）"},
                    },
                    "required": ["sku_code"],
                },
            },
        ),
    ),
    BuiltinPluginPreset(
        slug="cloud_industry_research",
        name="标准云端行业资讯与宏观指标 MCP",
        summary="面向电商与消费零售的公开行业研报摘要、社零宏观指标与政策公告检索服务。",
        endpoint="https://mcp.compass-preset.example.com/mcp",
        auth_type="bearer",
        discovered_tools=(
            {
                "name": "search_industry_briefs",
                "description": "按关键词检索消费零售行业公开研报与政策要点。",
                "inputSchema": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        "query": {"type": "string", "description": "行业或品类检索词"},
                    },
                    "required": ["query"],
                },
            },
            {
                "name": "list_macro_retail_index",
                "description": "读取指定月份社会消费品零售总额及细分品类同比增速。",
                "inputSchema": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        "month": {"type": "string", "description": "月份，如 2026-10"},
                    },
                },
            },
        ),
    ),
)


def sync_builtin_presets(
    engine: Engine,
    presets: tuple[BuiltinPluginPreset, ...] = DEFAULT_BUILTIN_PRESETS,
) -> list[UUID]:
    """Idempotently upsert built-in marketplace presets without overwriting disabled state."""
    now = datetime.now(UTC)
    synced: list[UUID] = []
    with Session(engine) as session, session.begin():
        for preset in presets:
            item_id = uuid5(PRESET_NAMESPACE, f"preset:{preset.slug}")
            existing = session.scalar(
                select(PluginCatalogItem).where(
                    PluginCatalogItem.visibility == "platform_public",
                    PluginCatalogItem.slug == preset.slug,
                )
            )
            if existing is None:
                row = PluginCatalogItem(
                    id=item_id,
                    slug=preset.slug,
                    asset_type="mcp_remote",
                    source="builtin_preset",
                    visibility="platform_public",
                    owner_tenant_id=None,
                    name=preset.name,
                    summary=preset.summary,
                    endpoint=preset.endpoint,
                    auth_type=preset.auth_type,
                    status="published",
                    discovered_tools_json=list(preset.discovered_tools),
                    last_check_json={
                        "passed": True,
                        "probeStatus": "passed",
                        "elapsedMs": 1,
                        "findings": [
                            {
                                "code": "builtin_preset",
                                "severity": "info",
                                "message": "平台受控预置模板",
                            }
                        ],
                    },
                    review_comment=None,
                    revision=1,
                    created_by_user_id=None,
                    reviewed_by_user_id=None,
                    created_at=now,
                    updated_at=now,
                )
                session.add(row)
                synced.append(row.id)
            else:
                if existing.source == "builtin_preset":
                    existing.name = preset.name
                    existing.summary = preset.summary
                    existing.endpoint = preset.endpoint
                    existing.auth_type = preset.auth_type
                    existing.discovered_tools_json = list(preset.discovered_tools)
                    existing.updated_at = now
                synced.append(existing.id)
    return synced
