"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "sql": {
            "type": "string",
            "description": (
                "单条只读 SELECT 查询语句。业务表使用库名或 schema 限定表名；"
                "探查表结构查询标准 information_schema，并与业务表查询分开调用。"
            ),
        },
    },
    "required": ["sql"],
}
