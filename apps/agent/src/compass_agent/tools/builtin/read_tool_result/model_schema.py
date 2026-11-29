"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "ref": {
            "type": "string",
            "description": "上游工具回执提供的结果原件引用（ref 字段值）。",
        },
        "cursor": {
            "type": "string",
            "description": "翻页游标，续读时传入上一页返回的 nextCursor；首次读取省略。",
        },
        "offset": {
            "type": "integer",
            "description": "首次读取的起始位置（0 起始）；传入 cursor 时忽略。",
        },
        "limit": {
            "type": "integer",
            "description": "单次读取的数量上限；省略时由系统按默认页大小返回。",
        },
    },
    "required": ["ref"],
}
