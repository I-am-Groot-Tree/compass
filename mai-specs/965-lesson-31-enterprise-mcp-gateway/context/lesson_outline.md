---
id: lesson-31-outline
title: "第 31 课：企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理"
type: lesson-outline
scope: lesson-31
status: review
owner: course-author
updated: 2026-11-25
curriculum_version: v5
course_track: formal
outline_refinement_status: pending
outline_approved_at:
source_outline: course/curriculum/v5/chapter7_outline_replan.md
source_commit: uncommitted
source_section: "第七篇：Agent 工具、插件与技能治理篇——从能力供给、效果调优到企业级 MCP 治理 / 第 31 课：企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理"
extracted_at: 2026-11-25
---

# 第 31 课单课大纲：企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理

原文区按课程负责人确认的[第七篇重排计划](../../../../../course/curriculum/v5/chapter7_outline_replan.md)逐字抽取。本课的页级内容在独立草案中评审。

## 第七篇重排计划原文快照

<!-- SOURCE_EXCERPT_START -->
## **第 31 课：企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理**

**本课目标：** 深入掌握最新 MCP 协议规范，完成 Compass 的双向企业级 MCP 架构闭环——一面将 Compass DataAgent 核心能力封装为**单一标准 MCP Server（暴露多层次受治理工具集）**供外部其他 Agent Harness 直接挂载调用，一面升级 **Compass MCP Host 与企业级统一 MCP 工具网关**，支持自定义外部 MCP 接入并收口权限控制、凭据隔离、高风险审批与全链路安全审计。

### **核心教学内容**

1. **最前沿 MCP 协议规范深度拆解：**
   - **传输与会话层：** Streamable HTTP 统一传输机制、会话状态管理、断线恢复、流式进度通知（Progress Notifications）与取消传播（Cancellation）；
   - **标准安全授权层：** 基于 OAuth 2.1、Protected Resource Metadata 与动态/预注册客户端的身份认证与最小范围（Scope）授权机制；
   - **能力原语与结构化注解：** Tools 的输入契约、`outputSchema` 结构化输出契约与 `ToolAnnotations`（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`），以及 Resources（如暴露指标字典与已发布看板资源）、Prompts、Roots、Sampling、Elicitation 的企业架构选型边界（明确哪些原语值得生产采用、哪些存在反向控制安全风险）。
2. **Compass MCP Host 企业级架构设计：**
   - 在已有个人连接底座上重构多连接池管理、健康探测、并发上限隔离（`max_inflight`）、超时熔断与优雅降级；
   - 实现 Run 级 MCP 工具快照固定（保障持久运行恢复一致性）、大响应原件转存适配、来源证据链映射，并将外部 MCP 工具纳入第 27 课的场景化动态组装体系。
3. **Compass DataAgent 作为标准 MCP Server（单 Server 多核心 Tool 对外赋能）：**
   - 架构模式：为什么企业垂类专业 Agent 应当通过**一个统一的 MCP Server 端点**对外输出分层能力，让研发 IDE（Cursor / Claude Code）、办公协同助手或企业总控 Orchestrator Harness 直接把 DataAgent 当作标准 MCP 挂载使用；
   - **单 Server 内聚工具集与资源设计：** 在统一的 `/mcp` 服务端下分层暴露核心经营工具（如 `search_business_semantics` 语义与口径查询、`query_governed_metric` 受治理指标取数、`search_business_evidence` 跨源经营文档取证、`run_diagnostic_or_report_task` 触发受控深度归因或看板报告构建）及只读 `Resources`（已发布语义目录与报告摘要），全部携带严格 `outputSchema`、`ToolAnnotations` 与调用方租户权限校验。
4. **自定义外部 MCP 接入体系：** 支持平台级、租户级与工作区级自定义远程 MCP Server 在线注册、协议握手探测、工具与注解清单发现、命名空间防冲突前缀、工具级按需勾选启用与测试调通。
5. **企业级统一 MCP 工具网关（MCP Governance Gateway）：**
   - **控制面与数据面分离：** 所有内部/外部 MCP 工具调用统一经网关执行策略判定，破除“MCP 协议连得通即代表生产可用”的误区；
   - **细粒度工具执行权限（RBAC + 参数级 ABAC）：** 管控租户、部门与角色对具体 MCP Server、具体 Tool 乃至关键业务参数范围（如大区范围、金额阈值、只读/读写能力）的访问边界；
   - **凭据托管与主体身份传递（Credential Broker）：** 网关集中托管下游系统凭据或签发短期受限令牌（OBO），Agent 上下文与前端永不接触明文密钥，彻底阻断 Confused Deputy（混淆代理人）跨租户越权。
6. **高风险 MCP 动作拦截与防投毒防线：**
   - 对声明 `destructiveHint=true` 或被网关标记为写操作的外部 MCP 工具（如外部营销预算调整、ERP 补货建单），强制接入策略预检与第 19 课持久 HITL 人工审批确认，核验审批参数摘要与幂等键后放行；
   - 建立 MCP 工具定义指纹锁（Schema Pinning）与描述安全扫描，自动阻断远端静默篡改工具契约（Rug Pull）与隐藏指令投毒（Tool Poisoning）。
7. **全链路工具调用可观测与合规审计：** 建设统一 Tool Audit Log 与网关监控指标（调用成功率、P95 时延、限流拒绝数、越权阻断数、审批通过率），完整记录调用主体、工作区、来源 Harness、MCP Server、工具版本指纹、脱敏入参、策略裁决结果与下游执行回执。

### **Compass 实战：双向 MCP 生态互通与企业级工具网关综合治理**

**业务场景：**

一方面，企业高管办公助手与研发团队的外部 Agent Harness 希望通过标准 MCP 协议安全接入 Compass DataAgent，直接复用其权威经营语义、受控查数与深度归因能力；另一方面，Compass 内部工作区需要接入外部“全渠道营销投放与工单协同 MCP Server”，并由安全合规团队通过统一网关管控读写权限、人工审批与审计留痕。

**具体建设任务：**

- 开发并挂载统一的 `Compass DataAgent MCP Server`（基于最新 Streamable HTTP 规范），在一个 MCP Server 内暴露受治理指标查询、语义检索、经营证据检索与深度分析/看板生成四个分层核心 Tool 及业务语义 Resources，实现基于调用令牌的租户与角色权限透传校验。
- 使用外部标准 MCP Client / Agent Harness 挂载该 Compass MCP Server，实测跨 Harness 发现工具、读取语义资源、调用指标查询与触发深度归因，并验证不同租户身份下的数据隔离。
- 升级 `compass_agent/tools/mcp/` 为完整的企业级 **MCP Host + Governance Gateway**，扩展支持租户/工作区共享 MCP Server 配置、凭据托管、工具级/参数级权限策略、Schema 指纹锁、限流熔断与高风险写操作 HITL 审批拦截。
- 点亮 Compass Web「管理与治理 → Agent 与能力（MCP 网关与自定义 MCP 接入）」与「管理与治理 → 安全与审计（工具调用审计台）」。
- 接入一个包含只读查询与高风险变更工具（如广告预算调整、异常工单派发）的外部业务 MCP Server，执行全链路红队验收：只读角色调用写工具越权阻断、跨租户访问阻断、高风险写工具挂起转人工审批恢复执行、远端恶意修改工具描述触发指纹熔断，并在审计台完整回溯整条证据链。

### **验收标准**

| 验收维度 | 验收要求 |
| --- | --- |
| 前沿协议合规 | 支持最新 Streamable HTTP、`outputSchema`、`ToolAnnotations`、进度/取消与标准鉴权元数据 |
| 对外 MCP 赋能 | 外部 Agent Harness 可将 Compass 作为单一 MCP Server 挂载并成功调用核心经营工具集，严格遵守租户数据权限 |
| 自定义 MCP 接入 | 在线完成外部 MCP Server 握手探测、工具选择性启用、命名空间隔离与场景动态装载 |
| 网关权限与凭据安全 | 角色越权、跨租户调用、超阈值参数被网关 100% 拦截；下游凭据全程不进入模型上下文与前端响应 |
| 高风险审批与防投毒 | 写操作工具强制经 HITL 审批且防重放；远端工具 Schema 或描述发生未授权变更时自动熔断告警 |
| 全链路合规审计 | 外部调入 Compass MCP 与 Compass 调出外部 MCP 的每一次请求均生成不可篡改的完整审计记录 |

**本课交付：** `Compass DataAgent MCP Server`（单 Server 多核心 Tool 与 Resources）、升级版企业级 `MCP Host & Governance Gateway`、自定义 MCP 接入管理模块、Web 工具权限策略矩阵与工具安全审计中心、全链路红队验收报告。
<!-- SOURCE_EXCERPT_END -->

## 定稿页级大纲

> 当前状态：`pending`。[逐页大纲草案](lesson_outline_by_page.md)已提交评审。课程负责人明确批准后，再把定稿页级范围登记于此。
