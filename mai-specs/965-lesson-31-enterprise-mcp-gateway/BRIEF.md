# 965: 第 31 课｜企业级 MCP 工具网关、默认数据场景接入与 MCP App 实战

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | andy |
| 目标日期 | 待填 |
| 涉及子系统 | apps/mcp-gateway, apps/agent, apps/web, contracts, deploy |

## 一句话描述

新增独立应用 `apps/mcp-gateway` 作为企业内部统一面向 Agent 的 MCP 工具能力出口，提供全局权限管理、全链路审计、动态工具注册与检索、质量评估治理与全生命周期管理；网关默认开发并接入三个面向数据场景的 MCP Server（含将 Compass 动态看板能力封装为通用对外 MCP Server），在 Compass 中配置接入网关托管工具，并按 MCP Apps 扩展规范在 Compass Chat 中实现内嵌交互式数据探索与动态看板 MCP App。

## 背景

企业内同时存在 Compass DataAgent、研发 IDE（Claude Code / Cursor）与办公协同助手等多类 Agent，个人直连或应用内零散对接 MCP Server 会导致权限割裂、密钥散落、工具数量爆炸难以检索、低质量或静默篡改工具（Rug Pull / Tool Poisoning）缺乏治理、高危写操作未经审批直通生产以及上下线无生命周期管控等问题。需要建设独立的企业级 MCP 工具网关统一收口能力出口，配套默认数据场景 MCP Server 与标准 MCP App 交互能力，形成可观测、可治理、可交互的企业级工具基础设施。

## 关键决策

- 采用 `standard` 规格推进 SDD 流程，以 [产品需求规格（PRD）](spec/PRD.md) 作为本课功能范围与验收标准（AC-01～AC-08）的唯一有效维护源。
- 新增独立应用 `apps/mcp-gateway`（`@compass/mcp-gateway`，遵循 Compass 应用准入规范与独立 `<app>/<database-key>` 数据所有权），同时服务 Compass 与外部标准 MCP Agent Harness。
- 网关内置六大治理主线：全局权限管理（RBAC + 参数级 ABAC + Credential Broker）、不可篡改全链路审计、动态工具注册与语义检索（Tool Search）、工具质量评估与防投毒熔断治理、全生命周期状态机管理、高风险 L3 写操作持久 HITL 审批与幂等保护。
- 网关默认开发并接入三个面向数据场景的 MCP Server：`compass-dynamic-dashboard-mcp`（将 Compass 动态看板能力封装为通用 MCP Server 对外暴露并支持 MCP App 交互渲染）、`data-profiling-bi-mcp`（数据探查与异常诊断，含 MCP App 视图资源）与 `omni-marketing-ops-mcp`（营销投放只读查询与高风险预算/工单写操作），并在 Compass 中完成默认配置与动态装配。
- Compass Web Chat 实现标准 MCP Apps 扩展宿主容器（`ui://` 资源 + 沙箱 iframe + JSON-RPC `postMessage` 双向通信），内嵌渲染「交互式经营数据探索与指标下钻」及「动态经营看板」MCP App 卡片，交互调用统一经网关鉴权与审计。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 维护源）
- [技术方案](design/TECH_DESIGN.md) · [离线阅读版](design/TECH_DESIGN.html)
- [代码设计附录](design/CODE_DESIGN.md) · [附录离线阅读版](design/CODE_DESIGN.html)
- [技术方案评审](review/design_review.md)（有条件通过，待确认 D-01 默认端口 `8105`）
