# 965: 第 31 课｜企业级 MCP 全栈与工具网关：前沿协议、双向 Host/Server 与统一治理

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | andy |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent, apps/web, contracts |

## 一句话描述

构建单一高内聚对外 Compass DataAgent MCP Server，升级企业级 MCP Host 与统一工具治理网关（RBAC/参数级 ABAC、凭据代理、高风险 HITL 审批、Schema 指纹锁与双向审计账本），点亮 Web 管理与安全审计控制面。

## 背景

Compass 现有 MCP 连接仅面向个人直连配置，搬入多租户企业生产环境后会暴露密钥散落、混淆代理人（Confused Deputy）跨租户越权、远端契约静默篡改（Rug Pull）与高危写操作裸奔等安全风险；同时外部研发 IDE 与办公协同 Agent Harness 缺乏标准入口复用 Compass 的权威经营语义与深度分析能力。需要遵循最新 Streamable HTTP 与 OAuth 2.1 MCP 规范，建设对外单一 MCP Server 赋能端点与对内统一 MCP 治理网关，实现双向生态安全互通与全链路合规审计。

## 关键决策

- 采用 `standard` 规格推进 SDD 流程，以 [产品需求规格（PRD）](spec/PRD.md) 作为本课功能范围与验收标准（AC-01～AC-07）的唯一有效维护源。
- 对外采用单一高内聚 `Compass DataAgent MCP Server`（`/mcp` Streamable HTTP）暴露四层受治理核心经营 Tool 与两类只读 `Resources`；对内升级模块化 `McpGovernanceGateway`，集中收口多作用域外部 MCP 接入、RBAC + 参数级 ABAC、Credential Broker 凭据托管、L3 持久 HITL 审批、Schema 指纹锁防投毒熔断与双向不可篡改 `MCP Tool Audit Log`。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 维护源）
