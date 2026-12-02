"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "scheduleId": {
            "type": "string",
            "description": "待修改、启停或删除的目标定时计划 ID；新建计划时省略。",
        },
        "name": {
            "type": "string",
            "description": "定时计划名称（新建时必填）。",
        },
        "question": {
            "type": "string",
            "description": "每次定时触发执行的分析问题（新建时必填）。",
        },
        "schedule": {
            "type": "string",
            "description": (
                "触发周期表达式（按用户会话时区解析），如 'daily 09:00'、"
                "'weekly MON 09:00' 或标准五段 Cron（新建时必填）。"
            ),
        },
        "targetAssetId": {
            "type": "string",
            "description": "已发布看板的 ID，用于创建定时刷新或复盘计划。",
        },
        "refreshMode": {
            "type": "string",
            "enum": ["data_only", "agentic_report"],
            "description": "看板任务默认 data_only 更新昨日数据，agentic_report 启动分析复盘。",
        },
        "status": {
            "type": "string",
            "enum": ["enabled", "paused", "deleted"],
            "description": "计划目标状态：启用 enabled、暂停 paused、删除 deleted。",
        },
    },
}
