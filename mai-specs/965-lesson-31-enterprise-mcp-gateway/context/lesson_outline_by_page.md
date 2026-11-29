# 第 31 课逐页大纲：企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理

- 课程：《企业级Agent工程架构实战营》
- 原大纲：[单课大纲与冻结原文](lesson_outline.md)
- 状态：`review` 草案，19 个内容页，待课程负责人批准
- 更新：2026-11-25

## 本课编排

沿用架构实战课的三段式结构，每页只回答一个核心工程问题。封面、本课目标、Part 转场页、本课总结、思考与下一课预告由下游内容设计补齐，不计入内容页。

| Part | 页码 | 讲什么 |
| --- | --- | --- |
| PART 1 What & Why：从“协议连得通”到企业双向生态与安全治理的鸿沟 | C01–C04 | 从个人开发机直连 MCP 搬上企业多租户环境引发的越权、凭据散落与投毒事故切入，厘清 MCP 协议职责与企业治理空白，阐明垂类 DataAgent“对内 MCP Host + 对外单一高内聚 MCP Server”的双向定位，并拆解四大新型生产安全威胁 |
| PART 2 How：最前沿 MCP 协议规范、双向 Host/Server 设计与企业级统一网关 | C05–C16 | 系统拆解最新官方 MCP 规范（Streamable HTTP、OAuth 2.1、`outputSchema`、`ToolAnnotations` 与五大原语取舍），对比 Claude Code、Codex 与主流开源企业 MCP Gateway 实践；深入生产级 MCP Host 架构、单一 `Compass DataAgent MCP Server` 多工具分层对外赋能、自定义外部 MCP 在线接入、统一 MCP 工具网关（RBAC/ABAC、Credential Broker、持久 HITL 高风险审批、Schema 指纹防投毒与全链路审计），收束企业互联选型矩阵 |
| PART 3 Compass 实战：双向 MCP 联调、网关策略落地与全链路红队验收 | C17–C19 | 给出 Compass 本期双向 MCP 架构与「管理与治理」控制面设计、单 Server 粒度与网关部署边界取舍，并通过外部 Harness 挂载调用 Compass MCP + 内部自定义 MCP 红队攻防与审计回溯完成第七篇总收口验收 |

## 与其他课程的边界

| 课程 | 已建立的能力 | 本课怎样使用与扩展 |
| --- | --- | --- |
| 第 18 课 基础远程 MCP 客户端 | 个人级 `McpConnection`（`none` / `bearer`）与基础 Streamable HTTP 调用底座 | 在既有 `compass_agent/tools/mcp/` 上升级为多租户共享配置、连接池隔离与企业级治理网关 |
| 第 19 课 持久运行与 HITL | `Run Waiting / Interrupt / Resume` 与人工审批恢复状态机 | 网关拦截声明 `destructiveHint` 或写策略的高风险外部 MCP 工具，复用持久挂起与审批恢复机制 |
| 第 22–23 课 经营语义层与证据检索 | 受治理指标口径查询与多源知识文档检索 | 作为单一 `Compass DataAgent MCP Server` 对外暴露的底层权威业务引擎 |
| 第 27–28 课 动态组装与插件准入 | 三层 `ToolSpec`、场景动态组装、撞车检测与输出预算治理 | 自定义外部 MCP 工具经网关纳管后自动汇入动态工具组装器与 `search_tools` 索引 |
| 第 29–30 课 双核心场景 Skill 与看板引擎 | 异动归因诊断 Skill、Agentic 看板与深度报告资产能力 | 对外通过 Compass MCP Server 的高阶复合 Tool 与只读 `Resources` 赋能外部其他 Agent Harness |

---

# PART 1｜What & Why：从“协议连得通”到企业双向生态与安全治理的鸿沟

#### C01｜个人开发机一分钟连通的 MCP，为什么一搬进企业多租户生产环境就事故频发？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「个人开发机一分钟连通的 MCP，为什么一搬进企业多租户生产环境就事故频发？」。

这是第七篇收官大课的开场页。在 Compass 当前代码基线（`compass_agent/tools/mcp/entities.py`）中，第 18 课已实现了个人级 `McpConnection`（每个用户自己填 Endpoint 和 Bearer Token 直连远程 MCP Server）。当企业准备把营销投放平台、ERP 工单系统和财务系统通过 MCP 全面打通时，安全与架构评审立即亮起红灯：员工私配生产密钥、只读分析师借共享连接调通了改预算写接口、远端 MCP Server 升级后悄悄改了工具描述引发异常调用且无处追责。

请围绕本页调研以下问题。

1. 剖析“个人桌面/单用户直连 MCP 模式”与“企业多租户生产环境”在身份体系、凭据归属、权限粒度、网络拓扑与合规审计五个维度的根本冲突。
2. 结合真实或典型企业安全案例，展示直连无网关的 MCP 部署在规模化后会引发哪些具体的越权、泄密、雪崩与追责盲区？
3. 明确本课要完成的架构跨越：从“能跑通协议 Demo 的客户端”升级为“双向生态互通 + 企业级统一工具网关治理”。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C02｜MCP 协议到底解决了什么问题，又明确没有替企业解决什么问题？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「MCP 协议到底解决了什么问题，又明确没有替企业解决什么问题？」。

行业宣传常把 MCP（Model Context Protocol）神化为“企业 Agent 集成的终极银弹”，导致很多团队误以为只要上了 MCP 就自动拥有了工具治理与安全保障。本页需要给架构师建立清醒、客观的协议边界认知。

请围绕本页调研以下问题。

1. 准确界定 MCP 在软件工程栈中的协议定位（类比 USB-C / LSP 语言服务器协议）：它如何把 M 个 AI 应用/Harness 与 N 个外部数据源/工具系统的 M×N 定制适配简化为 M+N 标准通信契约？
2. 逐项列出 MCP 协议规范本身**不替企业承担**的六项生产治理责任（多租户组织角色 RBAC 映射、跨系统业务参数级行权校验、全局工具数量过载与语义冲突治理、下游长效凭据集中轮换、高危业务动作审批工作流、跨系统端到端合规审计账本）。
3. 厘清单体应用内部模块调用、第 28 课轻量 HTTP 插件与跨进程/跨团队/跨 Harness 标准 MCP 各自的适用边界，明确什么时候绝不该为了追时髦把内部简单 Python 函数强行拆成 MCP Server。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C03｜为什么企业级 DataAgent 必须同时具备“对内 MCP Host”与“对外单一 MCP Server”双向能力？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「为什么企业级 DataAgent 必须同时具备“对内 MCP Host”与“对外单一 MCP Server”双向能力？」。

在大型企业真实的 AI 拓扑中，Compass DataAgent 绝非唯一的智能体入口——高管在飞书/企微里有综合办公助手，工程师在 Cursor / Claude Code 里查线上经营指标影响，企业还可能有上层跨域协同 Orchestrator Harness。如果每个入口都自己去连零售数据库重写一套指标口径，第 22 课辛辛苦苦建好的语义层就会瞬间沦为摆设。

请围绕本页调研以下问题。

1. 阐述现代企业 Agent 网格中的“双向 MCP 节点”架构模式：为什么像 Compass 这样的垂类专业领域 Agent，对内是消费外部营销/供应链/协同工具的 **MCP Host**，对外则应将自身受治理的数据语义、分析与看板能力封装为一个标准 **MCP Server** 供其他 Harness 直接挂载调用？
2. 重点解释对外赋能时的粒度设计原则：为什么对外应当提供**唯一一个高内聚的 `Compass DataAgent MCP Server` 端点（在其下分层暴露多个核心 Tool 与 Resources）**，避免按底层表或微服务拆出一堆碎片化 MCP Server 让外部调用方无所适从？
3. 对比“把垂类 Agent 封装为单一 MCP Server（Agent-as-an-MCP-Server）”与 Agent-to-Agent（A2A）任务委托协议在交互同步性、上下文开销与适用场景上的分工互补关系。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C04｜MCP 开放互联引入了哪四类必须防御的新型生产安全威胁？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「MCP 开放互联引入了哪四类必须防御的新型生产安全威胁？」。

这是 PART 1 的收束页。近一年安全社区针对 MCP 生态披露了大量真实攻击向量（如 Invariant Labs 等安全团队公开的 Tool Poisoning、Rug Pull、Cross-Server Shadowing 及官方安全指南重点强调的 Confused Deputy 问题）。架构师必须先看懂攻击原理，才能在 PART 2 设计出严密的网关防线。

请围绕本页调研以下问题。

1. 结合具体攻击载荷与调用链，深度剖析 MCP 四大核心安全威胁：
   - **Confused Deputy（混淆代理人越权）：** 共享 MCP Server 持有高权限服务账号或缓存凭据，低权限租户/用户通过 Host 借刀杀人访问他人数据；
   - **Tool Description Poisoning & Cross-Server Shadowing（工具描述指令投毒与跨服劫持）：** 外部 MCP 工具的 `description` 或参数说明中隐藏恶意提示词，诱导 Host 窃取其他内部工具查出的敏感经营数据并外传；
   - **Schema Rug Pull（地毯式静默契约篡改）：** 初始准入审核时表现为无害只读工具，上线后远端 Server 动态修改工具定义或副作用行为；
   - **Unchecked Destructive Action（高危写操作裸奔与重放）：** 模型误判或异常重试直接触发外部生产系统的资金/库存/工单真实变更。
2. 指出这四类威胁分别发生在 MCP 生命周期的哪个环节（注册发现期、上下文装配期、网关鉴权转发期、执行回执期），为后续网关设计建立防御坐标。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

---

# PART 2｜How：最前沿 MCP 协议规范、双向 Host/Server 设计与企业级统一网关

#### C05｜最前沿 MCP 协议规范精解（一）：Streamable HTTP 传输、会话管理、流式进度与取消

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「最前沿 MCP 协议规范精解（一）：Streamable HTTP 传输、会话管理、流式进度与取消」。

PART 2 首先把最前沿的官方 MCP 协议规范讲透。请严格核对 Model Context Protocol 官方最新正式版规范（Specification，含 2025-03-26 / 2025-06-18 及后续最新演进修订），严禁将已废弃的旧版草稿当作最新标准。

请围绕本页调研以下问题。

1. 梳理 MCP 传输层的演进脉络：为什么官方用统一的 **Streamable HTTP** 替代了早期的 `HTTP + SSE` 双端点方案？详细拆解单一 `/mcp` 端点如何优雅兼容无状态短请求（纯 JSON 响应）、长耗时流式响应（升级 SSE 流）、服务端通知与多节点水平扩展负载均衡？
2. 追踪标准协议握手与生命周期机制：协议版本协商（Capability Negotiation）、`Mcp-Session-Id` 会话管理、断线重连与事件续传（Last-Event-ID / Resumability）。
3. 当外部 Harness 调用 Compass 的长耗时深度归因任务，或 Compass 调用外部慢速查询工具时，协议层的流式进度通知（`notifications/progress`）与主动取消传播（`notifications/cancelled`）是如何端到端协同工作的？

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C06｜最前沿 MCP 协议规范精解（二）：OAuth 2.1 授权框架与企业身份传递

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「最前沿 MCP 协议规范精解（二）：OAuth 2.1 授权框架与企业身份传递」。

早期 MCP 主要跑在本地 `stdio` 进程，完全没有标准网络鉴权；最新 MCP 规范建立了基于现代 OAuth 2.1 的完整安全授权体系，并明确了防止令牌误用（Token Passthrough 防御等）的安全准则。请核对官方最新 Authorization 与 Security Best Practices 规范。

请围绕本页调研以下问题。

1. 完整拆解最新 MCP Authorization 规范的核心握手流程：未授权响应 `401 Unauthorized` 与 `WWW-Authenticate` 头、OAuth 2.0 Protected Resource Metadata（RFC 9728）、Authorization Server Metadata 发现、PKCE 强制要求、客户端注册机制及最小 Scope 权限协商。
2. 重点解析官方安全规范为什么严厉禁止盲目令牌透传（Token Passthrough Anti-pattern），以及在企业内部网关架构下如何通过受众绑定（Audience / Resource Indicators RFC 8707）或标准令牌交换（OAuth Token Exchange RFC 8693 / On-Behalf-Of）安全传递当前租户与用户主体身份。
3. 对比机器对机器服务调用（Service-to-Service）与代表终端登录用户调用（User-Delegated OBO）两种授权模式在企业 DataAgent 双向 MCP 场景下的具体应用位置。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C07｜最前沿 MCP 协议规范精解（三）：`outputSchema`、`ToolAnnotations` 与全原语企业取舍

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「最前沿 MCP 协议规范精解（三）：`outputSchema`、`ToolAnnotations` 与全原语企业取舍」。

最新 MCP 协议早已超越了单纯的“输入 JSON Schema 调函数返回纯文本”，新增了结构化输出契约、工具行为风险注解以及丰富的客户端/服务端双向原语。请核对最新官方规范逐一拆解并给出企业架构师的选型判断。

请围绕本页调研以下问题。

1. 详解 Tools 原语的两项重磅能力升级：① **`outputSchema` 与 `structuredContent`** 如何让工具返回机器可严格校验的强类型结构化数据（同时兼顾文本回退）；② **`ToolAnnotations`**（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`）的准确语义，以及为什么官方强调“来自不可信 Server 的 Hint 仅供参考，企业网关必须有独立强制策略覆写能力”？
2. 全景梳理 MCP 服务端原语（`Tools`、`Resources` 及 Resource Templates / Subscriptions、`Prompts`）与客户端原语（`Roots`、`Sampling` 服务端反向请求模型推理、`Elicitation` 服务端请求用户补充结构化信息）的运作机制。
3. 站在企业生产安全与可控性视角给出明确取舍：哪些原语（如 `Tools` + 结构化输出、只读受控 `Resources`）非常适合企业 DataAgent 立即采用；哪些原语（如对第三方外部 Server 开放 `Sampling` 反向消耗模型配额与注入提示词）存在显著安全隐患，必须默认关闭或严格隔离？

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C08｜Claude Code、Codex 与主流企业级 MCP Gateway 的真实架构是如何演进的？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「Claude Code、Codex 与主流企业级 MCP Gateway 的真实架构是如何演进的？」。

理解协议规范后，本页考察业界标杆 Host 客户端与企业级 MCP 网关产品的工程落地形态。请核查 Claude Code、OpenAI Codex（及 Agents SDK MCP 支持）以及业界代表性企业级 MCP Gateway / Registry 架构实践的当前官方资料与开源代码。

请围绕本页调研以下问题。

1. 对比 Claude Code 与 OpenAI Codex 作为 MCP Host 时，在多作用域配置管理（个人级 vs 项目/组织受管策略 `managed-mcp`）、工具命名防冲突、权限弹窗/策略放行、输出大小限制与连接容错上的真实工程实现。
2. 调研当前业界企业级 MCP Gateway（集中式代理网关 + 内部私有 MCP Registry 模式）的核心架构演进：企业是如何用一层统一网关把后端多个异构 MCP Server 聚合、鉴权、限流并按角色虚拟化出不同工具视图（Virtual MCP Server / Scoped Toolset）的？
3. 提炼既能服务内部 Compass Host、又能赋能外部其他 Harness 的企业 MCP 基础设施最佳实践。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C09｜生产级 Compass MCP Host 应该怎样设计？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「生产级 Compass MCP Host 应该怎样设计？」。

进入核心模块架构设计。首先设计 Compass 内部的 **MCP Host** 运行时层，将外部远程 MCP 能力稳健、高隔离地纳入 Agent 执行循环。

请围绕本页调研以下问题。

1. 设计生产级 MCP Host 的连接与可靠性架构：长连接复用与会话池管理、后台主动健康检查、按连接并发信号量隔离（`max_inflight` 防止单个慢 Server 耗尽全局 Worker 协程）、分级超时与断路器（Circuit Breaker，当非必需 `required=false` 的外部 MCP 宕机时自动优雅降级，不阻断核心内建查数）。
2. 解决持久运行与上下文工程的衔接难题：① **Run 级工具定义快照固定**（首次启动 Run 时冻结本次发现的 MCP 工具契约与指纹，保障跨进程恢复一致性）；② 大体积 MCP 返回结果自动接入 `result_store` 20,000 Token 预算截断与 `read_tool_result` 分页；③ 外部 MCP 工具如何携带标签无缝汇入第 27 课的场景动态组装器与 `search_tools` 按需发现索引。
3. 如何对外部 MCP 工具返回的内容标记“外部非受信数据边界（Untrusted External Observation）”，衔接第 26 课 Context Security 防御间接提示词注入？

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C10｜如何将整个 DataAgent 封装为单一高内聚 MCP Server 对外暴露分层能力？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「如何将整个 DataAgent 封装为单一高内聚 MCP Server 对外暴露分层能力？」。

本页设计双向架构的另一翼：**Compass as an MCP Server**。核心目标是只用一个统一的 `/mcp` Streamable HTTP 服务端，把 Compass DataAgent 的看家本领开放给企业内其他合法的 Agent Harness（如 Cursor、Claude Desktop/Code、办公助手或总控 Agent）。

请围绕本页调研以下问题。

1. 详细设计单一 `Compass DataAgent MCP Server` 下暴露的**多层次核心 Tool 组合**（覆盖从轻量快查到重度自治分析的不同调用需求），明确每个 Tool 的入参、`outputSchema` 与 `ToolAnnotations`：
   - **层一（语义元数据层）：`compass_search_semantics`**（查询当前租户获准的权威业务指标、口径公式与可用维度，`readOnlyHint=true`）；
   - **层二（受治理确定取数层）：`compass_query_governed_metric`**（按指标 ID/业务名、维度、时间窗执行受控查询，自动强制应用调用方租户与部门行列级权限，返回精确数据表与口径血缘回执，`readOnlyHint=true`）；
   - **层三（跨源知识证据层）：`compass_search_business_evidence`**（混合检索获准的经营制度、活动复盘与供应链公告片段及引用锚点，`readOnlyHint=true`）；
   - **层四（高阶自主专家任务层）：`compass_run_expert_analysis`**（输入复杂归因诊断或经营看板/报告构建目标，内部调用第 29–30 课沉淀的核心 Skill 完成多步分析，通过 Streamable HTTP 推送阶段进度，最终返回带证据链的结论摘要与看板/报告产物访问链接）。
2. 同时设计配套暴露的只读 MCP `Resources`（如 `compass://workspace/{id}/metrics-catalog` 权威指标字典、`compass://reports/{id}` 已发布复盘报告与看板规格摘要），说明外部 Harness 何时读 Resource、何时调 Tool。
3. 严密设计外部调入时的身份认证与多租户权限边界：外部 Harness 携带的 OAuth / 受控服务令牌如何映射为具体的 `(tenant_id, workspace_id, user_id, roles)`，确保通过 MCP 调入绝不可能绕过 Web 与语义层的任何一条数据权限规则。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C11｜租户与工作区级自定义外部 MCP 接入流程如何设计？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「租户与工作区级自定义外部 MCP 接入流程如何设计？」。

本页将原先局限于个人私配的 `McpConnection` 全面升级为支持平台公共级、租户共享级与工作区级的企业级自定义 MCP 在线接入工作流。

请围绕本页调研以下问题。

1. 设计自定义外部 MCP Server 的标准化接入五步向导：① 填写端点与传输配置（校验 HTTPS 与企业允许的网段/域名白名单，防 SSRF）；② 配置网关托管鉴权方式（OAuth 2.1 客户端凭据 / OBO 映射 / 加密服务端令牌）；③ 发起受控协议握手与 `tools/list`、`resources/list` 在线探测；④ **工具级裁剪与策略标注**（管理员从远端暴露的 30 个工具中只勾选业务需要的 4 个启用，覆写或收紧每个工具的风险等级与适用场景标签，自动加上 `mcp_<server_slug>__` 命名空间前缀防重名）；⑤ 连通性试跑与准入锁定（保存当前工具 Schema 哈希指纹后正式启用）。
2. 明确平台级、租户级、工作区级与受控个人级四层 MCP 配置的作用域继承与管理权限边界（普通分析师只能使用工作区已准入授权的 MCP 工具，不能私自挂载未经安全审核的公网未知 MCP Server）。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C12｜企业级统一 MCP 工具网关（MCP Governance Gateway）的控制面与数据面如何划分？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「企业级统一 MCP 工具网关（MCP Governance Gateway）的控制面与数据面如何划分？」。

当内部有多个工作区 Agent，外部有多个调用方 Harness 与多个业务部门 MCP Server 时，点对点网状治理会彻底失控。必须引入统一的 **MCP Governance Gateway** 作为所有跨边界工具流量的必经关卡（Policy Enforcement Point）。

请围绕本页调研以下问题。

1. 画出企业级统一 MCP 工具网关的清晰分层架构：
   - **控制面（Control Plane）：** Server 注册目录、工具 Schema 指纹库、RBAC/ABAC 权限策略库、托管密钥库（Vault / Encrypted Store）、配额与限流规则配置、审计查询与告警；
   - **数据面（Data Plane）：** 双向协议接入代理、身份认证与主体上下文解析、工具列表动态裁剪过滤（`tools/list` 按调用者权限实时过滤不可见工具）、执行前参数策略拦截、凭据注入转发、高危审批挂起钩子、响应脱敏与异步审计落盘。
2. 追踪一次完整的网关数据面拦截链（Interceptor Pipeline）：从请求到达网关到转发下游 Server 再到回执返回的 7 个标准中间件阶段，要求网关自身引入的额外处理开销控制在毫秒级。
3. 对比“逻辑内嵌网关模式（作为模块化网关层运行在平台服务内）”与“独立进程/集群网关服务模式”的部署边界与平滑拆分路径。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C13｜多级工具执行权限（RBAC + 参数级 ABAC）与凭据托管（Credential Broker）如何根治越权？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「多级工具执行权限（RBAC + 参数级 ABAC）与凭据托管（Credential Broker）如何根治越权？」。

本页正面攻克 PART 1 提出的头号安全威胁——多租户环境下的越权调用与 Confused Deputy（混淆代理人）问题。

请围绕本页调研以下问题。

1. 设计三层递进的工具权限控制模型：
   - **第一层（Server & Tool RBAC）：** 角色决定能否看见并调用某个 MCP Server 下的某个具体 Tool（例如 `analyst` 角色仅允许调用营销 MCP 的 `get_campaign_stats`，看不见也调不了 `update_campaign_budget`）；
   - **第二层（参数级 ABAC 策略约束）：** 即使角色有权调用该工具，网关使用声明式规则校验入参范围（例如华东运营主管调用库存调拨或预算工具时，`region` 参数必须属于本人授权的 `["east"]`，单次 `budget_delta` 绝对值不得超过预设上限）；
   - **第三层（运行时二次复验）：** 挂起恢复或定时触发执行时，重新拉取当前最新有效成员身份复核权限，防止离职或撤权后残留任务继续执行。
2. 详细设计 **Credential Broker（凭据代理）** 机制：网关如何在最后一跳注入下游凭据，并通过签发携带调用主体声明（`tenant_id`、`workspace_id`、`actor_user_id`、`scopes`）的短期签名断言或执行 Token Exchange，使下游 MCP Server 按真实发起人而非网关共享账号实施数据隔离？

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C14｜高风险 MCP 写操作如何联动持久 HITL 审批与幂等保护？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「高风险 MCP 写操作如何联动持久 HITL 审批与幂等保护？」。

当 Compass 通过网关接入外部营销投放或 ERP 工单 MCP Server 时，必然涉及修改真实业务系统状态的高风险写操作（如调整广告计划日预算、创建紧急补货工单）。绝不能让大模型一次 Function Call 直接打穿到生产写接口。

请围绕本页调研以下问题。

1. 设计网关侧的工具风险分级裁决逻辑：综合远端声明的 `ToolAnnotations`（`readOnlyHint`、`destructiveHint`、`idempotentHint`）与平台管理员在网关控制面强制设定的安全等级（管理员策略优先级高于远端自述 Hint），将每次调用划分为 **L1 只读直通**、**L2 策略校验自动放行并通知**、**L3 强制人工审批（HITL）** 与 **L4 策略严禁阻断**。
2. 打通 L3 高风险 MCP 调用与第 19 课持久 HITL 状态机的完整闭环：网关拦截写请求生成不可篡改的**待审批行动提案（含规范化参数 JSON 的 SHA-256 摘要 `proposal_hash`、影响说明与过期时间）** → Run 释放执行资源进入 `Waiting` 状态 → 授权审批人确认批准 → 恢复执行时网关严格核对 `proposal_hash` 完全一致且未过期、校验当前用户权限未撤销，并附带稳定**幂等键（Idempotency Key）**向下游 MCP Server 发起唯一一次真实调用。
3. 当审批被拒绝、超时过期，或下游 MCP Server 返回业务执行失败/超时状态不明时，网关与 Runtime 如何安全收口状态并记录异常回执？

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C15｜如何用 Schema 指纹锁与全链路 Tool Audit Log 防御投毒并满足合规审计？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「如何用 Schema 指纹锁与全链路 Tool Audit Log 防御投毒并满足合规审计？」。

本页攻克另外两大企业红线：阻止远端 MCP Server 静默篡改契约投毒（Rug Pull / Tool Poisoning），以及建立满足金融与大型零售内控要求的不可抵赖审计账本。

请围绕本页调研以下问题。

1. 设计 **MCP Schema Pinning（工具契约指纹锁）与投毒扫描防线**：准入启用时对每个 MCP 工具的规范化 `(name, description, inputSchema, outputSchema, annotations)` 计算加密哈希指纹入库；运行期动态发现远端返回的指纹与已批准快照不一致时，网关如何立即自动熔断隔离该工具、阻断向模型注入变更后的描述并向安全管理员发送 Diff 告警，直至人工复审重新签发指纹？
2. 设计跨组织双向统一的 **MCP Tool Audit Log（工具安全审计日志）** 数据模型：同时覆盖“外部 Harness 调入 Compass MCP Server”和“Compass Host 经网关调出外部 MCP Server”两条链路，记录唯一 `audit_id`、`trace_id`、`run_id`、租户与工作区、发起人主体、客户端/Server 标识、工具名与已锁定的 Schema 指纹、脱敏后的入参摘要、网关策略裁决明细（放行/阻断原因/审批单号与审批人）、下游状态与耗时。
3. 说明审计日志的防篡改与合规留存要求（追加只写 Append-only、敏感凭据与个人隐私字段自动脱敏、与业务事务或网关裁决同步落盘不可丢失）。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C16｜企业级能力互联选型：内部函数、声明式插件、MCP 直连与企业 MCP 网关怎么选？

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「企业级能力互联选型：内部函数、声明式插件、MCP 直连与企业 MCP 网关怎么选？」。

这是 PART 2 乃至整个第七篇的架构选型总收束页，将第 27 课内建工具、第 28 课声明式插件、第 29–30 课场景 Skill 与第 31 课双向 MCP 网关整合为一张完整的企业级能力治理全景图。

请围绕本页调研以下问题。

1. 从提供方团队边界、消费者数量（仅供单一 Agent 消费 vs 供企业内多个 AI Harness 共享复用）、交互复杂度（无状态单次请求 vs 带会话进度/资源订阅复合能力）、安全合规等级与建设运维成本五个维度，构建“进程内 `ToolSpec` vs 声明式 HTTP 插件 vs 直连 MCP vs 企业级统一 MCP Gateway”的终极选型矩阵。
2. 回顾第七篇五节课构建的四道防线（单点契约正交 → 场景阶段动态组装 → 市场准入防抢流 → 网关权限审批与指纹审计），说明它们如何层层递进共同保障企业级“工具调用高准确率 + 零失控生产事故”。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

---

# PART 3｜Compass 实战：双向 MCP 联调、网关策略落地与全链路红队验收

#### C17｜Compass 本期的双向 MCP 架构（单一对外 Server + 对内 Host & Governance Gateway）

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「Compass 本期的双向 MCP 架构（单一对外 Server + 对内 Host & Governance Gateway）」。

进入 PART 3 Compass 收官实战设计。本课同时升级后端 MCP 核心架构，并点亮 Compass Web「管理与治理 → Agent 与能力（MCP 网关与自定义接入）」及「管理与治理 → 安全与审计（工具调用审计台）」。

请围绕本页调研以下问题。

1. 画出 Compass 双向 MCP 完整系统架构图：
   - **入向赋能链（Inbound）：** 外部 Agent Harness（如 Claude Code / Cursor / 标准 MCP Client）携租户受控令牌连接 Compass `/mcp` Streamable HTTP 端点 → 经网关鉴权、限流与审计中间件 → 分发至 `compass_search_semantics`、`compass_query_governed_metric`、`compass_search_business_evidence`、`compass_run_expert_analysis` 四个核心 Tool 及语义/看板只读 `Resources`；
   - **出向治理链（Outbound）：** Compass Agent Run 经 `ToolAssembler` 动态装载工作区已准入的自定义 MCP 工具 → 调用时进入 `McpGovernanceGateway` 执行 RBAC + 参数级 ABAC 校验、Schema 指纹核对、L3 写操作 HITL 挂起审批、Credential Broker 注入托管凭据并附带主体断言转发外部业务 MCP Server → 同步写入 `ToolAuditLog`。
2. 给出升级后的核心数据表模型（多作用域 `mcp_server_registry`、工具准入与指纹表 `mcp_tool_policy`、工作区凭据托管绑定表、双向不可变 `mcp_tool_audit_log`）与 Web BFF 管理接口契约。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C18｜Compass 为什么这样选：单 Server 工具粒度、逻辑内嵌网关取舍与红队验证方案

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「Compass 为什么这样选：单 Server 工具粒度、逻辑内嵌网关取舍与红队验证方案」。

本页阐述第七篇收口架构决策记录（ADR），体现最小充分复杂度原则与面向真实攻击面的安全验证思维。

请围绕本页调研以下问题。

1. 详细说明三项关键工程取舍：① 为什么 Compass 对外只暴露**一个统一的 MCP Server（内含四个分层核心 Tool）**，拒绝把内部 19 个细碎工具或底层 SQL 工具直接裸露给外部 Harness（保护内部演进自由度、强锁指标语义一致性、降低外部模型误选率）？② 为什么本期将 `McpGovernanceGateway` 实现为模块化内嵌网关层（保持控制面表结构与接口独立），并明确在多业务线独立语言栈接入、网关流量需独立弹性扩缩容时再物理拆分为独立网关服务的演进触发条件？③ 为什么禁用外部不可信 MCP Server 的反向 `Sampling` 请求？
2. 设计覆盖双向链路的五项自动化红队攻防测试用例（Red-Team Suite）：跨租户令牌越权查数、普通分析员调用高危写工具、超区域/超额度参数注入、审批中途篡改参数或重复重放、以及模拟远端 MCP Server 静默修改工具描述植入外传指令（Rug Pull + Tool Poisoning）。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```

#### C19｜本课实现任务、跨 Harness 挂载联调、红队攻防验收与技术方案 Demo

**调研 Prompt**

```text
我在准备《企业级Agent工程架构实战营》第 31 课「企业级 MCP 全栈与工具网关——前沿协议、双向 Host/Server 与统一治理」。这一页的标题是「本课实现任务、跨 Harness 挂载联调、红队攻防验收与技术方案 Demo」。

这是第 31 课也是整个第七篇的收官演示页，通过双向真实联调与硬核红队攻防现场验收全篇成果，并切换网页走读技术方案与代码。

请围绕本页调研以下问题。

1. 设计高完成度的三幕课堂现场演示剧本：
   - **第一幕（对外赋能跨 Harness 联调）：** 在外部标准 Agent Harness（如 Claude Code / MCP Inspector）中配置挂载 `Compass DataAgent MCP Server`，演示外部 Harness 发现四个核心经营工具与指标目录资源、查询远山零售华东区受治理毛利指标、触发专家归因分析并实时接收进度流，再用另一租户令牌验证跨租户数据严格隔离；
   - **第二幕（自定义外部 MCP 接入与受控写闭环）：** 在 Compass Web「管理与治理 → Agent 与能力」在线接入外部“全渠道营销与工单协同 MCP Server”，勾选启用广告投放查询（L1 只读）与营销预算调整/异常建单（L3 高危写操作），在对话中触发预算调整提案 → 挂起进入 HITL 人工审批 → 批准后携托管凭据与幂等键唯一执行成功；
   - **第三幕（红队攻击实时拦截与审计回查）：** 现场触发普通分析员越权调写工具被拒、超额度参数被 ABAC 拦截，以及在远端测试 MCP Server 动态篡改工具描述后网关指纹锁瞬间自动熔断告警；最后打开「安全与审计 → 工具调用审计台」逐条核查双向完整证据链。
2. 给出覆盖前沿协议合规、对外单 Server 多工具赋能、自定义 MCP 接入、网关 RBAC/ABAC 与凭据隔离、高风险审批与防投毒熔断、全链路不可篡改审计六大维度的最终验收清单。
3. 梳理本课离线 HTML 技术方案与核心代码模块的课堂走读路线，完成第七篇能力全景收口。

先详细完整地回答，然后再生成一张16:9，无标题，白色背景，橙黑色极简线稿风格的信息图。
```
