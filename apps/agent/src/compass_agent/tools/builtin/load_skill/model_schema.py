"""Model-visible flat ACI schema for the load_skill progressive loader tool."""

SCHEMA = {
    "type": "object",
    "properties": {
        "skill_id": {
            "type": "string",
            "minLength": 2,
            "maxLength": 80,
            "description": (
                "内置场景技能标识，取自系统提示词 available_skills 列表"
                "（如 anomaly_attribution 或 builtin:anomaly_attribution）。"
            ),
        },
        "path": {
            "type": "string",
            "minLength": 4,
            "maxLength": 120,
            "description": (
                "可选。技能包内只读子文件相对路径（如 references/gross_margin_mix_tree.md "
                "或 templates/attribution_report.md）；省略时激活并返回 SKILL.md 主干规程。"
            ),
        },
    },
    "required": ["skill_id"],
    "additionalProperties": False,
}
