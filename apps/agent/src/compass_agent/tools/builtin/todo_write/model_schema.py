"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "todos": {
            "type": "array",
            "description": (
                "全量步骤列表，按执行顺序给出每步最新状态；"
                "已完成或已跳过的步骤保持原描述与状态不变。"
            ),
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["step", "status"],
                "properties": {
                    "step": {
                        "type": "string",
                        "description": "具体步骤目标描述（各步骤互不重复）。",
                    },
                    "status": {
                        "type": "string",
                        "enum": ["pending", "in_progress", "done", "skipped"],
                        "description": (
                            "步骤当前状态（推进中保持单项 in_progress，"
                            "全部完结后均置为 done 或 skipped）。"
                        ),
                    },
                },
            },
        },
    },
    "required": ["todos"],
}
