# 第 28 课：远程 MCP 插件市场、自用质检与 Tool Search 动态发现

## 登记信息

| 字段           | 说明                                                                                                                                                                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 案例 ID        | `lesson-28-mcp-plugins`                                                                                                                                                                                                                                                |
| 教学目标       | 演示不改一行 Agent 代码同时接入「市场内置云端 MCP」与「公司内部自定义 Streamable HTTP MCP」，验证自用/上架统一自动化机审门禁、默认 `deferred` 按需 `tool_search` 动态发现、大规模工具 Token 压缩（≥ 70%）与 ContextOps 全链路观测。                                    |
| 负责人         | `andy`                                                                                                                                                                                                                                                                 |
| 依赖           | 已完成迁移 `0022` 的本地 PostgreSQL、运行中的 `web`（8100）与 `agent`（8102）、Python `mcp` 与 `uvicorn` 依赖（已含于 `apps/agent` 环境）。                                                                                                                            |
| 临时扩展必要性 | 产品本身通过通用 Streamable HTTP MCP 客户端、插件目录与 `tool_search` 元工具完成全部接入与推理；本目录仅提供课堂离线可复现的模拟企业内网零售 MCP 服务（`mock_internal_mcp_server.py`）与显式内置预置同步入口（`seed_presets.py`），不向生产 Runtime 注入任何案例分支。 |
| 退出条件       | 当课程提供统一云端沙箱公共 MCP 靶场后可移除本模拟服务；本目录代码不进入生产 wheel 或容器镜像。                                                                                                                                                                         |

## 快速运行步骤

所有命令从 Compass 仓库根目录执行：

### 1. 写入插件市场内置预置条目（幂等）

```bash
uv run --directory apps/agent python ../../examples/showcases/lesson-28-mcp-plugins/seed_presets.py
```

### 2. 启动模拟公司内部 Streamable HTTP MCP 服务

常规双工具模式（暴露 `get_promotion_schedule` 与 `get_competitor_prices`）：

```bash
uv run --directory apps/agent python ../../examples/showcases/lesson-28-mcp-plugins/mock_internal_mcp_server.py --port 8198
```

大规模 Tool Search 演示模式（暴露 26 个企业供应链/大促/履约/财务 MCP 工具，结合内建工具突破 32 槽位上限并触发 ≥ 70% 初始工具声明 Token 压缩）：

```bash
uv run --directory apps/agent python ../../examples/showcases/lesson-28-mcp-plugins/mock_internal_mcp_server.py --port 8198 --scale-demo --require-token demo-retail-token
```

### 3. 页面操作与课堂提问验收

1. 打开 Web `插件 → 全部插件`：
   - 在「插件市场」查看已预置的远程 Streamable HTTP MCP 条目，点击「接入」完成机审探测并开启。
   - 点击右上角「+ 自定义 MCP 接入」，填入 `http://127.0.0.1:8198/mcp`（若启用了 `--require-token`，填入个人 Bearer Token `demo-retail-token`），保持默认加载策略 `延迟按需搜索（deferred，默认）`，点击「测试连通并拉取工具」查看 5 项自动化机审结果后保存开启。
   - 切到「我的插件」查看实时 Tool Search 上下文负载横幅，并可用「试测 Tool Search 检索」抽屉离线体验本地 BM25 与 `select:` 检索。
2. 打开「分析 → 新建分析」（无需手动勾选任何 MCP 工具），直接提问：
   - 常规双源协同题：`请结合公司近期双十一与寒潮大促排期，查看 SKU-DOWN-001 在竞品平台的券后价差，并给出价格应对建议。`
   - 大规模检索题（`--scale-demo`）：`排查华东大区 SKU-DOWN-001 的安全库存缺口，并核对双十一返场大促排期与竞品价差。`
3. 观察执行时间线与 `ContextOps`：
   - 时间线先出现脱敏的 `检索可用工具`（`tool_search`）节点，命中后下一轮调用 `mcp_<id8>_get_promotion_schedule` / `mcp_<id8>_get_competitor_prices`。
   - 前往 `ContextOps` 点开本次运行轨迹，在「工具装配」面板核对 `Tool Search 按需加载`、前缀指纹 `#...`、节省 Token 比例与 `Tool Search 激活` 渠道标识。
