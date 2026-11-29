"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "query": {
            "type": "string",
            "description": "按任务名称或分析问题关键词筛选定时计划列表；省略时列出全部有效计划。",
        },
        "scheduleId": {
            "type": "string",
            "description": "指定定时计划 ID，读取该计划的完整配置、分析问题与近期执行记录。",
        },
    },
}
