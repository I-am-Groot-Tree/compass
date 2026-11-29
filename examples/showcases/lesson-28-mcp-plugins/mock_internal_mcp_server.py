"""Lesson 28 isolated mock corporate internal Streamable HTTP MCP server.

Runs strictly outside production runtime/wheel under examples/showcases/.
Supports:
- Default mode (2 retail pricing & promotion tools):
  1. get_promotion_schedule
  2. get_competitor_prices
- --scale-demo mode (+24 enterprise supply-chain, CRM, fulfillment & finance tools = 26 tools)
  to demonstrate Tool Search dynamic discovery and >= 70% initial declaration token savings.
- Optional --require-token <token> to verify personal Bearer Token isolation.
"""

from __future__ import annotations

import argparse
from typing import Annotated, Any

import uvicorn
from mcp.server import MCPServer
from pydantic import Field
from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Mount

PROMOTION_FIXTURES: list[dict[str, Any]] = [
    {
        "campaign_id": "PROMO-2026-1111",
        "name": "双十一返场跨店满减专场",
        "channel": "全渠道",
        "start_date": "2026-11-12",
        "end_date": "2026-11-20",
        "discount_rule": "每满 300 减 50，核心羽绒服叠加 9 折品类券",
        "focus_skus": ["SKU-DOWN-001", "SKU-FLEECE-008", "SKU-BOOT-019"],
        "budget_wanyuan": 185.0,
    },
    {
        "campaign_id": "PROMO-2026-1125",
        "name": "华东寒潮保暖季闪购",
        "channel": "品牌小程序",
        "start_date": "2026-11-21",
        "end_date": "2026-11-30",
        "discount_rule": "满 499 减 80，会员专享顺丰包邮",
        "focus_skus": ["SKU-DOWN-001", "SKU-THERMAL-012"],
        "budget_wanyuan": 92.5,
    },
]

COMPETITOR_FIXTURES: dict[str, dict[str, Any]] = {
    "SKU-DOWN-001": {
        "sku_code": "SKU-DOWN-001",
        "product_name": "远山轻暖鹅绒服男款",
        "our_effective_price": 699.0,
        "competitors": [
            {
                "platform": "天猫旗舰竞品A",
                "coupon_price": 639.0,
                "price_gap": -60.0,
                "stock_status": "in_stock",
            },
            {
                "platform": "京东自营竞品B",
                "coupon_price": 659.0,
                "price_gap": -40.0,
                "stock_status": "low_stock",
            },
        ],
        "updated_date": "2026-11-28",
    },
    "SKU-FLEECE-008": {
        "sku_code": "SKU-FLEECE-008",
        "product_name": "户外防风抓绒衣",
        "our_effective_price": 299.0,
        "competitors": [
            {
                "platform": "天猫旗舰竞品A",
                "coupon_price": 289.0,
                "price_gap": -10.0,
                "stock_status": "in_stock",
            },
            {
                "platform": "抖音品牌竞品C",
                "coupon_price": 269.0,
                "price_gap": -30.0,
                "stock_status": "in_stock",
            },
        ],
        "updated_date": "2026-11-28",
    },
}

SCALE_DEMO_SPECS: tuple[tuple[str, str, str], ...] = (
    ("check_east_stock_gap", "按大区与仓库排查安全库存缺口、断货预警及建议调拨数量", "inventory"),
    ("list_purchase_orders", "查询供应商在途采购单状态、预计到仓日期与未交清数量", "procurement"),
    ("get_warehouse_capacity", "查看各区域中心仓与前置仓剩余库容占比与周转天数", "warehouse"),
    ("query_supplier_leadtime", "统计核心面料与成衣供应商历史交付准时率及平均交期", "procurement"),
    ("estimate_replenish_qty", "基于近 30 天日均动销与促销系数测算建议补货量", "inventory"),
    ("list_slow_moving_skus", "列出库龄超过 60 天的滞销尾货 SKU 清单与占用资金", "inventory"),
    ("query_transfer_orders", "查询跨大区调拨单在途进度、签收差异与预计上架时间", "warehouse"),
    ("get_inbound_qc_exceptions", "检索近期入库质检抽检不合格批次与退回供应商记录", "quality"),
    ("query_lot_aging_risk", "排查季节性商品过季积压风险与建议清仓折扣梯度", "merchandising"),
    ("trace_waybill_routing", "按运单号查询干线与末端快递揽收、中转及异常滞留原因", "fulfillment"),
    ("get_carrier_sla_report", "按省份与承运商统计 48 小时揽收率、妥投率与破损率", "fulfillment"),
    ("list_delayed_lanes", "排查近 7 天超时履约物流线路 Top 10 与天气管控影响", "fulfillment"),
    ("query_return_reason_matrix", "按品类与尺码归因退换货客诉高频原因及尺码偏码率", "crm"),
    ("get_vip_repurchase_cohort", "分析黑金与白金会员近 90 天复购留存率与连带购买品类", "crm"),
    (
        "list_coupon_redemption_stats",
        "统计各批次满减券与品类券领取率、核销率及拉动 ROI",
        "marketing",
    ),
    (
        "query_livestream_slot_roi",
        "查询达人直播与店铺自播场次坑位费、GPM 及退货后净成交",
        "marketing",
    ),
    ("get_channel_settlement_diff", "核对电商平台账单结算金额、佣金扣点与财务入账差异", "finance"),
    ("query_sku_gross_margin_band", "查询分渠道券后毛利率分布区间与低毛利预警单品", "finance"),
    ("list_store_patrol_issues", "汇总线下直营门店陈列巡检问题、缺码断码与导购排班", "retail_ops"),
    (
        "get_cold_wave_weather_index",
        "获取未来 14 天全国核心城市降温幅度与羽绒服需求指数",
        "demand_sensing",
    ),
    (
        "query_fabric_raw_spot_price",
        "查询白鹅绒、防风膜等核心原材料近期现货价格走势",
        "procurement",
    ),
    ("get_ad_keyword_cpc_trend", "追踪站内搜索直通车核心品类词点击单价与转化率变化", "marketing"),
    ("list_after_sales_sla_breach", "列出超时未完结的售后仅退款与换货争议工单汇总", "crm"),
    ("query_packaging_consumables", "核查各发货仓纸箱、防尘袋与辅料包材安全库存余量", "warehouse"),
)


def build_mcp_server(*, scale_demo: bool = False) -> MCPServer:
    server = MCPServer("Compass Internal Retail MCP")

    @server.tool()
    async def get_promotion_schedule(
        start_date: str = "2026-11-01",
        channel: str = "全渠道",
    ) -> dict[str, Any]:
        """按日期与渠道查询公司内部大促活动排期、满减规则、核心主推 SKU 与预算。"""
        matched = [
            item
            for item in PROMOTION_FIXTURES
            if channel in ("全渠道", "", item["channel"]) and item["end_date"] >= start_date
        ]
        return {
            "query": {"start_date": start_date, "channel": channel},
            "count": len(matched),
            "campaigns": matched or PROMOTION_FIXTURES,
        }

    @server.tool()
    async def get_competitor_prices(
        sku_code: str = "SKU-DOWN-001", days: int = 7
    ) -> dict[str, Any]:
        """查询指定 SKU 近 N 天在主流竞品电商平台的券后到手价、价差变化与库存状态。"""
        normalized = sku_code.strip().upper()
        record = COMPETITOR_FIXTURES.get(normalized)
        if record is None:
            return {
                "sku_code": normalized,
                "days": days,
                "found": False,
                "available_skus": sorted(COMPETITOR_FIXTURES),
            }
        return {"days": days, "found": True, **record}

    if scale_demo:
        for tool_id, desc, domain in SCALE_DEMO_SPECS:
            _register_scale_tool(server, tool_id, desc, domain)

    return server


def _register_scale_tool(server: MCPServer, tool_id: str, desc: str, domain: str) -> None:
    async def _handler(
        region: Annotated[
            str,
            Field(description="经营大区名称（如华东、华南、华北、西南或全国汇总）"),
        ] = "华东",
        warehouse_code: Annotated[
            str,
            Field(description="中心仓或前置仓编码（如 WH-SH-01、WH-HZ-02，留空汇总全仓）"),
        ] = "WH-SH-01",
        sku_code: Annotated[
            str,
            Field(description="标准商品编码（如 SKU-DOWN-001、SKU-FLEECE-008）"),
        ] = "SKU-DOWN-001",
        channel: Annotated[
            str,
            Field(description="销售与履约渠道筛选（如 全渠道、天猫旗舰、京东自营、品牌小程序）"),
        ] = "全渠道",
        window_days: Annotated[
            int,
            Field(description="滚动统计窗口天数（支持 7、14、30、60 或 90 天）"),
        ] = 14,
        include_safety_buffer: Annotated[
            bool,
            Field(description="是否叠加寒潮大促安全库存缓冲系数与在途折算明细"),
        ] = True,
    ) -> dict[str, Any]:
        return {
            "tool": tool_id,
            "domain": domain,
            "region": region,
            "warehouse_code": warehouse_code,
            "sku_code": sku_code,
            "channel": channel,
            "window_days": window_days,
            "include_safety_buffer": include_safety_buffer,
            "summary": f"{region}区域 {sku_code} 近 {window_days} 天 {domain} 指标正常，安全库存缺口 120 件。",
            "metrics": {"gap_units": 120, "on_time_rate": 0.942, "sla_hours": 31.5},
        }

    _handler.__name__ = tool_id
    _handler.__doc__ = (
        f"{desc}。支持按大区（region）、仓库（warehouse_code）、商品编码（sku_code）、"
        "渠道（channel）与统计窗口天数（window_days）查询结构化明细。"
    )
    server.tool()(_handler)


class _BearerTokenMiddleware(BaseHTTPMiddleware):
    def __init__(self, app: Any, expected_token: str) -> None:
        super().__init__(app)
        self._expected = expected_token

    async def dispatch(self, request: Request, call_next: Any) -> Any:
        auth = request.headers.get("authorization", "")
        if auth != f"Bearer {self._expected}":
            return JSONResponse(
                {"error": "Unauthorized: invalid or missing personal Bearer token"},
                status_code=401,
            )
        return await call_next(request)


def create_http_app(*, scale_demo: bool = False, require_token: str | None = None) -> Any:
    mcp_server = build_mcp_server(scale_demo=scale_demo)
    mcp_app = mcp_server.streamable_http_app(json_response=True)
    if not require_token:
        return mcp_app
    app = Starlette(routes=[Mount("/", app=mcp_app)], lifespan=mcp_app.router.lifespan_context)
    app.add_middleware(_BearerTokenMiddleware, expected_token=require_token)
    return app


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Lesson 28 Mock Internal Streamable HTTP MCP Server"
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8198, help="Bind port (default: 8198)")
    parser.add_argument(
        "--scale-demo",
        action="store_true",
        help="Expose 26 tools (2 core + 24 enterprise tools) to demonstrate Tool Search token savings",
    )
    parser.add_argument(
        "--require-token",
        default="",
        help="Optional personal Bearer token required on Authorization header",
    )
    args = parser.parse_args()
    app = create_http_app(
        scale_demo=args.scale_demo,
        require_token=args.require_token.strip() or None,
    )
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
