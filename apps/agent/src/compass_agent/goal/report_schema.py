"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "summary": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1000,
            "description": "用 1–1000 个字符概括调查结论和关键数值，将依据放在 evidenceIds 中。",
        },
        "evidenceIds": {
            "type": "array",
            "items": {
                "type": "string",
            },
            "description": "支撑结论的子任务证据 ID 列表。",
        },
        "gaps": {
            "type": "array",
            "items": {
                "type": "string",
            },
            "description": "未能核实的信息缺口或待父任务确认事项；全部完成时省略。",
        },
        "status": {
            "type": "string",
            "enum": ["completed", "partial", "blocked"],
            "description": (
                "子任务完成状态：全部完成填 completed，部分完成填 partial，受阻填 blocked。"
            ),
        },
    },
    "required": ["summary"],
}
