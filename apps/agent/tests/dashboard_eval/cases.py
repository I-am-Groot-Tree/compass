"""Synthetic paired cases, with expected values computed independently of either candidate."""

from datetime import date, timedelta
from decimal import Decimal


def cases():
    matrix = []
    for name, count in [("经营总览", 2), ("渠道表现", 9), ("渠道与库存联动", 36)]:
        # Deliberately different units and volume per group to exercise weighted ratios.
        rows = []
        sales = profit = Decimal()
        for i in range(count):
            amount = Decimal(13573 + 287 * i + (i % 3) * 29) / 100
            margin = Decimal(2731 + 53 * i + (i % 5) * 31) / 100
            sales += amount
            profit += margin
            rows.append(
                [
                    (date(2026, 10, 1) + timedelta(days=i // 2)).isoformat(),
                    ["北", "南"][i % 2],
                    str(amount),
                    str(margin),
                ]
            )
        sources = {"sales": {"columns": ["stat_date", "region", "sales", "profit"], "rows": rows}}
        request = (
            f"生成「{name}」看板。数据集 ID 使用 sales。按日期及区域保留销售额与利润两个可加度量，"
            "毛利率 margin 是总利润除以总销售额，用小数。卡片至少应有销售额 KPI 和趋势。"
            "以销售额、利润、毛利率三个指标做可溯源的复盘摘要。"
        )
        if count > 2:
            request += "再加销售额与毛利率的双轴图。"
        if count > 10:
            sources["stock"] = {
                "columns": ["sku", "warehouse", "units"],
                "rows": [["A", "一区", 31], ["B", "二区", 67]],
            }
            request += "另有 stock 库存截面，请配排行表并保留仓库筛选。"
        matrix.append(
            {
                "case": name,
                "category": "overview" if count == 2 else "channels",
                "count": count,
                "request": request,
                "sources": sources,
                "expected": {
                    "sales": float(sales),
                    "profit": float(profit),
                    "margin": float(profit / sales),
                },
            }
        )
    return matrix
