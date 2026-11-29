# Lesson 31 任务：企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理

## 任务来源

- [单课大纲与重排计划原文](lesson_outline.md)
- [逐页评审稿](lesson_outline_by_page.md)
- [课程负责人确认的第七篇重排计划](../../../../../course/curriculum/v5/chapter7_outline_replan.md)

## 学员前置与课间衔接

学员已完成第 18 课基础远程 MCP 客户端连接、第 19 课持久 HITL 审批恢复、第 22–23 课语义与证据体系以及第 27–30 课的工具动态组装、插件准入和双核心场景 Skill。本课完成第七篇最终收口，打通双向企业级 MCP 互通与安全审计网关，并为第八篇长期记忆治理及第九篇 EvalOps 提供规范化行动审计轨迹。见[第 30 课工作区](../../lesson_30_self_evolving_dashboard_skill/README.md)。

## 学习目标

- 能掌握最新 MCP 协议规范（Streamable HTTP、OAuth 2.1、`outputSchema`、`ToolAnnotations` 及核心原语边界），并设计生产级 MCP Host。
- 能将垂类专业 Agent 封装为单一高内聚 MCP Server，向外部 Agent Harness 暴露多层次受治理工具与语义资源。
- 能构建企业级统一 MCP 工具网关，集中落地租户/角色/参数级权限、Credential Broker 凭据隔离、高风险动作 HITL 审批拦截、Schema 指纹防投毒与全链路合规审计。

## 待验证的工程问题

- 单一 `Compass DataAgent MCP Server` 同时暴露快速语义查询与长耗时深度分析任务时，Streamable HTTP 进度通知、超时控制与租户身份透传如何协同？
- 外部自定义 MCP Server 工具与内部工具并存时，网关如何在不泄露下游凭据的前提下阻断 Confused Deputy 越权与远端 Schema 静默篡改（Rug Pull）？

## Compass 实战：双向 MCP 生态互通与企业级工具网关综合治理

**计划交付**　`Compass DataAgent MCP Server`（单 Server 多核心 Tool 与 Resources）、升级版企业级 `MCP Host & Governance Gateway`、自定义 MCP 接入管理模块、Web 工具权限策略矩阵与工具安全审计中心、全链路红队验收报告。

- 实现统一 `/mcp` 服务端暴露四类核心经营工具与语义资源，并用外部 Agent Harness 联调验证权限隔离。
- 升级 `compass_agent/tools/mcp/` 为支持多租户共享配置、凭据托管、参数级策略、Schema 指纹锁与 HITL 审批拦截的企业级网关，点亮 Web「管理与治理」对应页面。
- 接入外部业务读写混合 MCP Server，完成越权、跨租户、高风险审批与描述投毒红队验收及审计回溯。

## 下游交付要求

- 深度研究只写入 `research/synthesis.md` 和 `research/reports/`。
- 内容设计只写入 `design/slide_blueprint.md`。
- `outline_refinement_status` 未达到 `approved` 时不得开始深度研究。
- 定稿后下游不得修改 `brief/lesson_outline.md`；发现大纲与证据冲突时记录冲突并请求课程负责人决策。
