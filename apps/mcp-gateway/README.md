# Compass MCP 工具网关（`@compass/mcp-gateway`）

企业级统一面向 Agent 的 MCP 工具能力出口（Node.js 24 + TypeScript），默认监听 `127.0.0.1:8105`，提供符合官方 MCP `2025-06-18` Streamable HTTP 与 OAuth 2.1 Protected Resource Metadata 规范的统一 `/mcp` 端点，集中收口全局 RBAC + 参数级 ABAC、Credential Broker 凭据托管、动态工具检索（`gateway_search_tools`）、静态与运行期质量评估、Schema 指纹防投毒熔断、六态生命周期治理、L3 持久 HITL 审批及全链路追加只写审计。

网关同进程挂载三个标准 Streamable HTTP 数据场景 MCP Server 子端点（`compass-dynamic-dashboard-mcp`、`data-profiling-bi-mcp`、`omni-marketing-ops-mcp`）及两个受控 MCP App 视图资源（`ui://data-explorer/metric-drilldown`、`ui://compass-dashboard/viewer`），统一经 `/mcp` 出口治理。

## 数据库与运行命令

独立逻辑数据库单位为 `mcp-gateway/main`（详见 [db/main/README.md](db/main/README.md)）。从 Compass 仓库根目录执行：

```bash
pnpm db:provision -F mcp-gateway
pnpm db:migrate -F mcp-gateway
pnpm db:seed -F mcp-gateway
pnpm dev -F mcp-gateway
pnpm lint -F mcp-gateway
pnpm typecheck -F mcp-gateway
pnpm test -F mcp-gateway
pnpm test:integration -F mcp-gateway
pnpm build -F mcp-gateway
```
