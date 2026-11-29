"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "version_id": {
            "type": "string",
            "description": "已通过校验的指标草稿版本 ID。",
        },
        "expected_digest": {
            "type": "string",
            "description": "草稿校验通过回执返回的版本摘要（digest）。",
        },
        "note": {
            "type": "string",
            "description": "本次变更原因与业务影响说明。",
        },
    },
    "required": ["version_id", "expected_digest", "note"],
}
