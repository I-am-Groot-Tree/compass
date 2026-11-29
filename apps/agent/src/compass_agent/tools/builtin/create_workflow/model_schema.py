"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "name": {
            "type": "string",
            "description": "工作流模板名称。",
        },
        "description": {
            "type": "string",
            "description": "工作流适用场景与输出说明。",
        },
        "parameters": {
            "type": "object",
            "description": "工作流入参 JSON Schema（object 类型，定义各入参字段与必填项）。",
        },
        "scriptSource": {
            "type": "string",
            "description": (
                "异步编排脚本：从 args 读取入参，通过 "
                "await agent('sub_agent', {tasks:[{name, objective}]}) 或 await parallel([...]) "
                "调度子任务，以 return {status: 'ok' | 'needs_data', result} 返回结果。"
            ),
        },
        "args": {
            "type": "object",
            "description": "本次试跑验证使用的实参对象，须匹配 parameters 定义。",
        },
    },
    "required": ["name", "description", "parameters", "scriptSource", "args"],
}
