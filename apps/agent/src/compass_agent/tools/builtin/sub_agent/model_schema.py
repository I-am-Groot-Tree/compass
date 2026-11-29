"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "tasks": {
            "type": "array",
            "description": "待并行执行的独立子任务列表（name 互不重复）。",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["name", "objective"],
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "子任务简短名称。",
                    },
                    "objective": {
                        "type": "string",
                        "description": (
                            "自包含的调查目标，写明具体问题、统计范围、口径约束与期望输出的结论"
                            "（子任务不共享主对话历史）。"
                        ),
                    },
                    "inputRefs": {
                        "type": "array",
                        "items": {
                            "type": "string",
                        },
                        "description": (
                            "传递给子任务的已知上下文引用 ID 列表"
                            "（如证据 ID、查询结果 ID、产物 ID 或目标账本键）。"
                        ),
                    },
                    "maxSteps": {
                        "type": "integer",
                        "minimum": 3,
                        "maximum": 8,
                        "description": "子任务最大推理步数，按任务探查复杂度合理分配。",
                    },
                },
            },
        },
    },
    "required": ["tasks"],
}
