"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "version_id": {
            "type": "string",
            "description": "待校验的指标草稿版本 ID。",
        },
    },
    "required": ["version_id"],
}
