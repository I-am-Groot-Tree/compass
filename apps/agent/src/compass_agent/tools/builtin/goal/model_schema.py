"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "action": {
            "type": "string",
            "enum": ["propose", "record", "complete", "block"],
            "description": (
                "目标管理动作：propose 立项或修订目标；record 登记阶段结论或受阻记录；"
                "complete 申请完成核验；block 挂起等待外部决策。"
            ),
        },
        "objective": {
            "type": "string",
            "description": "propose 时填写长任务总目标；block 时简要说明阻塞原因与所需决策。",
        },
        "acceptance": {
            "type": "array",
            "items": {
                "type": "string",
            },
            "description": "propose 时填写可核验的完成标准列表。",
        },
        "finding": {
            "type": "string",
            "description": "record 时填写本阶段得出的结论摘要或受阻原因。",
        },
        "evidenceIds": {
            "type": "array",
            "items": {
                "type": "string",
            },
            "description": "record 记录阶段结论时关联的证据 ID 列表。",
        },
        "acceptanceIndexes": {
            "type": "array",
            "items": {
                "type": "integer",
            },
            "description": "record 时本条结论已达成的验收标准序号列表（从 1 开始计数）。",
        },
    },
    "required": ["action"],
}
