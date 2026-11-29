"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "query": {
            "type": "string",
            "description": "检索关键词或业务短语。",
        },
        "kind": {
            "type": "string",
            "enum": ["knowledge", "history", "external"],
            "description": (
                "限定资料类别：knowledge（制度规范）、history（历史复盘）、"
                "external（外部资料）；不确定时省略。"
            ),
        },
        "businessDate": {
            "type": "string",
            "description": (
                "核查历史时点有效版本时填写的业务日期（YYYY-MM-DD）；查现行有效资料时省略。"
            ),
        },
    },
    "required": ["query"],
}
