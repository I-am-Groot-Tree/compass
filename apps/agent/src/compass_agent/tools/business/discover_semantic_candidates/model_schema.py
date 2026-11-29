"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "mode": {
            "type": "string",
            "enum": ["suggest", "save_draft", "revise"],
            "description": (
                "操作模式：suggest 推荐可复用候选口径；"
                "save_draft 创建新指标草稿；revise 修订存量指标定义。"
            ),
        },
        "spec": {
            "type": "object",
            "description": "指标业务口径定义（修订存量指标时仅填写变更字段）。",
            "additionalProperties": False,
            "properties": {
                "name": {
                    "type": "string",
                    "description": "指标业务名称。",
                },
                "summary": {
                    "type": "string",
                    "description": "统计口径说明（含统计范围、时间归期、筛选与剔除规则）。",
                },
                "formula": {
                    "type": "string",
                    "description": "可读业务计算公式。",
                },
                "unit": {
                    "type": "string",
                    "description": "计量单位（如 元、%、单）。",
                },
                "grain": {
                    "type": "string",
                    "description": "统计粒度（如 订单、门店×日）。",
                },
            },
        },
        "resultRef": {
            "type": "string",
            "description": "新建草稿或推荐候选时关联的本轮查询结果 ID；修订存量指标时省略。",
        },
        "targetMetric": {
            "type": "string",
            "description": "修订存量指标时指定的目标指标名称、编码或资产 ID；新建或推荐时省略。",
        },
    },
    "required": ["spec"],
}
