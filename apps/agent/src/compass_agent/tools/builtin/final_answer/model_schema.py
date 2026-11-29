"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "completion": {
            "type": "string",
            "enum": ["complete", "partial"],
            "description": "任务完成度：全部诉求已解决填 complete；存在未完成事项填 partial。",
        },
        "mode": {
            "type": "string",
            "enum": ["plain", "evidence"],
            "description": (
                "作答模式：基于工具获取的业务事实与数据作答选 evidence；"
                "概念解释、操作说明或追问澄清选 plain。"
            ),
        },
        "artifactFormat": {
            "type": "string",
            "enum": ["markdown", "csv", "dashboard"],
            "description": (
                "交付产物格式：仅当用户明确要求生成导出文件或看板时按需选择，常规问答省略。"
            ),
        },
    },
    "required": ["mode"],
}
