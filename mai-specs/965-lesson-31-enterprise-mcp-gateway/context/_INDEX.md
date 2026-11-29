# 素材索引 — 965

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [lesson_outline.md](./lesson_outline.md) | md | 课程仓库 lessons/v5/formal/lesson_31_enterprise_mcp_gateway/brief/lesson_outline.md | 第 31 课单课大纲与第七篇重排计划冻结原文：最新 Streamable HTTP / OAuth 2.1 MCP 规范、单一对外 Compass DataAgent MCP Server、企业级 MCP Host & Governance Gateway 与红队审计验收 | 2026-11-28 | — |
| [lesson_outline_by_page.md](./lesson_outline_by_page.md) | md | 课程仓库 lessons/v5/formal/lesson_31_enterprise_mcp_gateway/brief/lesson_outline_by_page.md | 第 31 课 19 页逐页大纲设计：覆盖四大 MCP 安全威胁、单 Server 四层核心 Tool 与只读 Resources、五步外部 MCP 接入、RBAC+参数级 ABAC、Credential Broker、HITL 审批、Schema 指纹锁与双向审计账本 | 2026-11-28 | — |
| [task.md](./task.md) | md | 课程仓库 lessons/v5/formal/lesson_31_enterprise_mcp_gateway/brief/task.md | 第 31 课实战任务、前置依赖与计划交付清单 | 2026-11-28 | — |
| [chapter7_outline_replan.md](./chapter7_outline_replan.md) | md | 课程仓库 course/curriculum/v5/chapter7_outline_replan.md | 第七篇五课总体安排、跨篇复用基线与工程取舍 | 2026-11-28 | — |

## 关键发现

- Agent 已有个人级 MCP 连接底座 apps/agent/src/compass_agent/tools/mcp/（McpConnection、Streamable HTTP 会话、Run 级冻结快照、schema_hash 与 ToolApprovalProposal）及第 28 课 plugin_catalog_item 目录表。
- Agent 已在 context_ops/mcp_server.py 落地基于 2025-06-18 协议版本的 Streamable HTTP JSON-RPC 路由、受控令牌校验、审计先行入库及 structuredContent / ToolAnnotations 响应格式。
- Agent 已在第 19 课交付持久 Run Waiting / Interrupt / Resume HITL 审批状态机，可直接承接网关 L3 高危写操作拦截与幂等恢复。
- Compass Web page-catalog.ts 已具备治理侧栏能力区（module.admin.capabilities）与安全审计区（admin/security/audit、admin/security/policies，权限 module.admin.security / audit.read）。

## 开放问题

- 对外 Compass DataAgent MCP Server 中高阶异步专家分析工具的流式进度间隔与超时上限留待技术设计阶段锁定。
- 外部自定义 MCP OAuth 2.1 客户端凭据与托管令牌的轮换流程留待技术设计阶段细化。
