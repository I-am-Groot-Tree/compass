"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "query_ref": {
            "type": "string",
            "description": "已解析绑定的受控指标查询引用 ID。",
            "format": "uuid",
        },
        "compare_to": {
            "type": "string",
            "description": (
                "期间对比设置：传 'previous' 对比紧邻等长上期，"
                "或传 'YYYY-MM-DD..YYYY-MM-DD' 指定闭区间对照期；常规查询省略。"
            ),
        },
        "drilldown_from": {
            "type": "object",
            "description": (
                "维度下钻起点筛选条件：从总体汇总下钻传空对象 {}，"
                "从特定父分组下钻传父级维度键值；常规查询省略。"
            ),
        },
    },
    "required": ["query_ref"],
}
