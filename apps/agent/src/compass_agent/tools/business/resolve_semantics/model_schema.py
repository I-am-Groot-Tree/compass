"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "mention": {
            "type": "string",
            "description": "用户提及的原始指标名称或业务表述。",
        },
        "metric_id": {
            "type": "string",
            "description": "已确认的目标指标资产 ID；存在同名多口径歧义待用户确认时省略。",
        },
        "start": {
            "type": "string",
            "description": "统计起始日期（YYYY-MM-DD，含当日）。",
        },
        "end": {
            "type": "string",
            "description": "统计结束日期（YYYY-MM-DD，含当日）。",
        },
        "group_by": {
            "type": "string",
            "description": "分组拆解维度编码；汇总查询时省略。",
        },
        "filters": {
            "type": "object",
            "description": '维度过滤条件键值对（如 {"channel": "online"}）。',
        },
    },
    "required": ["mention"],
}
