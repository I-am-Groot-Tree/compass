"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "source_query_id": {
            "type": "string",
            "description": "上游查询回执返回的结果标识（sourceQueryId 或 resultId）。",
        },
        "code": {
            "type": "string",
            "description": (
                "执行的 Python 代码：从预注入变量 data（含 columns 与 rows）读取输入，"
                "将计算结果赋给 result；生成图表保存至 chart_path，"
                "跨步共享文件读写 shared_dir。"
            ),
        },
    },
    "required": ["source_query_id", "code"],
}
