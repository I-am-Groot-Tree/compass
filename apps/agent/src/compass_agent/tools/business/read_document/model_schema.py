"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "ref": {
            "type": "string",
            "description": "资料检索或读取回执返回的段落引用 ID。",
        },
        "offset": {
            "type": "integer",
            "enum": [-1, 0, 1],
            "description": "段落相对偏移：0 读取当前段落，-1 读取上一段，1 读取下一段。",
        },
    },
    "required": ["ref"],
}
