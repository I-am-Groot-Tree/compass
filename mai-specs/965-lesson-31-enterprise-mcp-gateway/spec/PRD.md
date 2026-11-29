# PRD：第 31 课｜企业级 MCP 全栈与工具网关：前沿协议、双向 Host/Server 与统一治理

> 状态：draft | 负责人：andy | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：本文档（`spec/PRD.md`）

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. **个人直连 MCP 无法直接进入企业多租户生产环境**：Compass 在第 18 课实现了个人级 `McpConnection`（单用户自行填写 Endpoint 与 Bearer Token 直连远程服务），第 28 课落地了轻量插件中心。一旦企业准备将全渠道营销投放、ERP 工单与供应链系统通过 MCP 规模化打通，个人直连模式会立即暴露五大治理空白：生产密钥散落在个人配置、混淆代理人（Confused Deputy）导致低权限成员借共享连接越权读写、远端升级静默篡改工具描述或 Schema（Rug Pull & Tool Poisoning）、高风险写操作未经人工审批直接打穿生产接口、跨系统工具调用缺乏不可篡改的端到端审计账本。
  2. **外部 AI 入口无法安全复用 Compass 权威数据语义与专家技能**：在真实企业 AI 拓扑中，高管在办公协同助手提问、研发工程师在 Claude Code / Cursor 中排查线上经营影响、上层总控 Orchestrator 调度多领域子任务。若外部 Harness 绕开 Compass 直接连数据库重写 SQL，第 22–23 课建立的权威指标口径与第 29–30 课沉淀的归因/看板专家技能将形同虚设；而把内部十几个细碎工具拆分暴露又会导致外部模型选错率飙升。
  3. **管理与安全控制面尚缺统一 MCP 网关视图**：Compass Web「管理与治理」下尚缺面向平台/租户/工作区多作用域自定义 MCP 的网关策略矩阵、凭据托管配置与双向工具调用安全审计中心。
- **目标**：
  1. 严格遵循最新官方 MCP 规范（Streamable HTTP、OAuth 2.1 授权元数据、`outputSchema` 结构化输出、`ToolAnnotations` 行为注解、流式进度通知与主动取消），构建双向企业级 MCP 架构闭环。
  2. 对外交付**单一高内聚 `Compass DataAgent MCP Server`**，在一个统一 `/mcp` 端点下分层暴露四项受治理核心经营 Tool 与两类只读业务 `Resources`，使外部标准 Agent Harness 可直接挂载复用 Compass 权威口径、证据检索与专家归因/看板能力，且严格遵守调用方租户与角色数据权限。
  3. 对内升级生产级 **Compass MCP Host** 与 **企业级统一 MCP 工具网关（`McpGovernanceGateway`）**，支持多作用域外部 MCP 五步准入接入、Server/Tool RBAC + 参数级 ABAC 权限控制、Credential Broker 凭据代理、L3 高风险写操作持久 HITL 审批拦截、Schema 指纹锁防投毒熔断与双向不可篡改 `MCP Tool Audit Log`。
  4. 点亮并升级 Compass Web「管理与治理」中的 MCP 网关控制面与工具安全审计台，通过跨 Harness 真实联调与五项自动化红队攻防完成第七篇收官验收。
- **成功指标**：
  1. **双向协议互通**：外部标准 MCP Client / Agent Harness 挂载 `Compass DataAgent MCP Server` 完成握手、资源读取、指标查询与流式深度分析的成功率达 `100%`。
  2. **零越权与零投毒漏放**：在自动化红队测试套件中，跨租户访问、只读角色调写工具、超区域/超额度参数注入、未审批/篡改参数重放写操作、远端 Schema 或描述静默篡改五类攻击的网关拦截率均达 `100%`；模型上下文与前端响应明文下游凭据泄露数为 `0`。
  3. **全链路审计闭环与低网关开销**：入向（外部调入 Compass）与出向（Compass 调出外部 MCP）每一次调用的不可篡改审计落盘完整率达 `100%`；网关自身策略裁决中间件开销 `P95 <= 15 ms`。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 外部 Harness 使用者（研发工程师 / 高管协同助手调用方） | 在 Claude Code、Cursor、MCP Inspector 或企业办公助手挂载 `Compass DataAgent MCP Server` 查询经营指标或发起归因诊断 | 作为外部 Agent Harness 使用者，我希望仅配置一个标准 Compass `/mcp` 端点与受控租户范围令牌，即可发现并调用权威指标查询、语义检索、证据搜索与专家深度分析工具，实时接收流式分析进度并读取已发布指标目录与报告资源，以便在任意工作入口安全获得与 Compass Web 完全一致的权威经营结论。 | FR-01, FR-02, BR-01, BR-02 |
| US-02 | 租户管理员 / 平台管理员 | 在 Web「管理与治理」接入外部“全渠道营销与工单协同 MCP Server”并配置角色与参数策略 | 作为租户管理员，我希望通过五步向导完成外部 MCP Server 的白名单校验、托管凭据绑定、在线探测、工具按需勾选启用、命名空间防冲突前缀及角色/参数级（如大区范围、预算调整上限）策略设定，以便让团队安全使用外部业务能力且杜绝员工私配生产密钥。 | FR-03, FR-04, FR-05, FR-09, FR-C01 |
| US-03 | 业务分析师与授权审批人 | 在 Compass 分析对话中联动外部营销/工单 MCP 查询数据并提交预算调整或异常工单等高风险变更 | 作为业务分析师，我希望在对话中无缝调用工作区已准入的外部只读 MCP 工具，而当触发调整广告预算等高风险写工具时，系统自动挂起生成带参数摘要的审批提案，待主管在持久 HITL 界面批准后携幂等键唯一执行一次，以便兼顾跨系统协同效率与生产写操作安全。 | FR-03, FR-05, FR-06, BR-04, BR-05 |
| US-04 | 安全合规管理员 / 审计员（`auditor` / `admin`） | 远端 MCP 发生异常变更或例行开展企业内控合规审查时 | 作为安全审计员，我希望当远端 MCP 工具描述或 Schema 被静默篡改时网关立即自动熔断告警，并且我能在「安全与审计」统一查询、筛选和导出外部调入与内部调出的全部 MCP 调用证据链（含主体、指纹、脱敏入参、策略裁决与审批记录），以便满足企业合规内控与安全追责要求。 | FR-07, FR-08, FR-09, FR-C02, BR-06, BR-07 |

## 3. 总体业务流程

### BF-01：入向赋能链路——外部 Agent Harness 调用 `Compass DataAgent MCP Server`

**参与者与起止**：外部标准 Agent Harness 携带受控令牌向 Compass `/mcp` 发起 Streamable HTTP 请求开始，经网关鉴权、权限透传执行与审计落盘后返回结构化结果或流式进度结束。

```mermaid
sequenceDiagram
    participant Ext as "外部 Agent Harness (Claude Code / Cursor / Client)"
    participant Gw as "Compass /mcp 端点与网关中间件"
    participant Audit as "MCP Tool Audit Log"
    participant Engine as "语义层 / 文档库 / 第29-30课专家 Skill 引擎"

    Ext->>Gw: POST /mcp (Authorization Bearer / OAuth 2.1 受控令牌)
    Gw->>Gw: 校验协议版本、Origin/受众绑定，解析 (tenant_id, workspace_id, user_id, roles)
    alt 未授权或令牌越界
        Gw->>Audit: 追加记录阻断审计 (deny_unauthenticated / deny_scope)
        Gw-->>Ext: 401 WWW-Authenticate (Protected Resource Metadata) 或 403
    else 身份与范围有效
        Gw->>Audit: 先行登记调用审计头
        alt tools/list 或 resources/list
            Gw-->>Ext: 返回按当前主体权限过滤的四层核心 Tool (含 outputSchema/Annotations) 与只读 Resources
        else tools/call (如 compass_run_expert_analysis)
            Gw->>Engine: 注入可信主体上下文执行受治理查询或专家归因/看板构建
            Engine-->>Gw: 阶段进度事件流 + 结构化结果与血缘引用
            Gw-->>Ext: Streamable HTTP 推送 notifications/progress 及最终 structuredContent
            Gw->>Audit: 更新完成状态与耗时回执
        end
    end
```

**流程说明**：对外仅暴露单一高内聚 MCP Server，外部请求一律映射为真实租户与成员主体，完全复用第 22–23 课行列级数据权限与第 29–30 课专家技能引擎，关联 FR-01、FR-02、FR-08、BR-01、BR-02。

### BF-02：出向治理链路——Compass Host 经统一网关调用外部自定义 MCP Server

**参与者与起止**：Compass Agent Run 调用工作区已准入的外部 MCP 工具开始，依次经过网关 RBAC/ABAC、Schema 指纹核验、L3 持久 HITL 审批与 Credential Broker 转发并记录审计结束。

```mermaid
flowchart TD
    A["Agent Run 触发外部工具 mcp_<server>__<tool>"] --> B["进入 McpGovernanceGateway 拦截管道"]
    B --> C{"1. RBAC 与参数级 ABAC 校验"}
    C -->|"角色无权或参数超大区/超金额上限"| D["网关立即拦截，写入越权审计，返回 ActionableToolError"]
    C -->|"通过"| E{"2. Schema 指纹锁 (Schema Pinning) 核验"}
    E -->|"远端契约/描述哈希与准入快照不一致"| F["自动熔断隔离该工具，发送 Rug Pull 安全告警并写入审计"]
    E -->|"指纹一致"| G{"3. 网关强制风险等级裁决"}
    G -->|"L1/L2 只读或低风险受控动作"| H["4. Credential Broker 注入托管凭据与主体断言"]
    G -->|"L3 高危写操作"| I["生成带 proposal_hash 与过期时间的审批提案，Run 进入持久 Waiting"]
    I --> J{"授权审批人 HITL 裁决"}
    J -->|"拒绝或超时过期"| K["终止本次工具调用，写入拒绝审计并通知模型收口"]
    J -->|"批准恢复"| L["二次复验当前成员权限 + 核对 proposal_hash 未篡改 + 生成幂等键"]
    L --> H
    H --> M["经连接池与限流熔断器调用下游 MCP Server"]
    M --> N["返回结果标记外部非受信数据边界 + 20k Token 预算转存 + 写入完整审计"]
```

**流程说明**：任何外部 MCP 自述的 `readOnlyHint` 仅供参考，以网关控制面策略为准；下游明文凭据只在网关最后一跳由 Credential Broker 注入，关联 FR-03～FR-08、BR-03～BR-07。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 外部标准 MCP Client 或 Agent Harness 连接 Compass 对外 `/mcp` Streamable HTTP 端点执行握手、取消、未授权探测或会话续接时 | JSON-RPC 2.0 请求、HTTP 头（`Authorization`、`Mcp-Protocol-Version`、`Mcp-Session-Id`、`Origin`） | 实现符合最新官方 MCP 规范的服务端协议层：① 支持单一端点兼容短请求 JSON 响应与长耗时任务 SSE 流式响应，支持 `notifications/progress` 实时进度推送与 `notifications/cancelled` 主动取消传播；② 实现标准鉴权挑战（未携带有效凭据时返回 `401 Unauthorized`、`WWW-Authenticate` 及 OAuth 2.1 Protected Resource Metadata 端点 `/.well-known/oauth-protected-resource`），支持校验受众绑定（Audience）与最小 Scope（如 `mcp:semantics:read`、`mcp:metrics:query`、`mcp:analysis:run`）的租户受控令牌；③ 禁止接收来自外部客户端伪造的内部 `x-compass-context` 头。 | 外部标准 Harness 可按官方 MCP 协议无障碍握手、鉴权、跟踪进度与取消任务。 | FR-02, BR-01, BR-02 |
| FR-02 | 外部已鉴权 Harness 在 Compass `/mcp` 调用 `tools/list`、`tools/call`、`resources/list` 或 `resources/read` 时 | 已解析的可信调用主体 `(tenant_id, workspace_id, user_id, roles, scopes)` 与工具/资源参数 | 在单一 `Compass DataAgent MCP Server` 下分层暴露四项核心经营 Tool 与两类只读 `Resources`：① `compass_search_semantics`（检索获准指标、术语与口径公式，`readOnlyHint=true`）；② `compass_query_governed_metric`（按授权绑定执行受控指标取数并返回口径血缘回执，`readOnlyHint=true`）；③ `compass_search_business_evidence`（跨源检索获准经营文档与公告引用，`readOnlyHint=true`）；④ `compass_run_expert_analysis`（触发第 29 课异动归因或第 30 课看板报告构建，推送阶段进度并返回结构化结论与资产链接）；⑤ 只读资源 `compass://workspace/{id}/metrics-catalog` 与 `compass://reports/{id}`。全部 Tool 同时返回可读文本与严格符合 `outputSchema` 的 `structuredContent`。 | 外部 Harness 无需直连底层数据库即可安全复用 Compass 全套受治理能力，跨租户请求 `100%` 隔离。 | FR-01, FR-08, BR-02 |
| FR-03 | 平台管理员或租户管理员通过五步接入向导注册、探测、裁剪并启用自定义外部 MCP Server 时 | 作用域（平台公共 / 租户共享 / 工作区专属）、Endpoint、托管鉴权配置、勾选工具子集与风险覆写配置 | 实现多作用域企业级自定义 MCP 在线接入工作流：① 校验 HTTPS 与允许域名/网段白名单（防 SSRF）；② 将 OAuth 2.1 客户端凭据或服务端令牌加密存入托管密钥库（只写不回显）；③ 在线执行握手探测拉取 `tools/list` 与 `resources/list`；④ 支持管理员按需勾选启用部分工具、自动添加 `mcp_<server_slug>__` 防重名前缀、强制设定每个工具的风险等级（L1–L4）与适用场景标签；⑤ 执行连通性试跑与描述安全扫描（拦截隐藏外传/提示词注入特征），通过后计算并锁定每个工具的规范化 Schema 哈希指纹正式启用。 | 外部业务 MCP Server 零改码受控准入，普通成员仅能使用工作区已授权启用的安全工具集。 | FR-04, FR-05, FR-07, UI-01, BR-03, BR-06 |
| FR-04 | Compass Agent Run 启动装载工具或执行外部 MCP 工具调用时 | 当前工作区已启用 MCP 配置、连接池状态与 Run 快照 | 升级生产级 `Compass MCP Host`：① 实现会话连接池复用、主动健康状态标记、按连接 `max_inflight` 并发信号量隔离、分级超时与断路器（当 `required=false` 的外部 MCP 故障或熔断时自动优雅降级，不阻断内建查数与归因）；② 在 Run 启动时冻结已选 MCP 工具契约快照保障跨进程 Resume 一致，并将外部工具汇入第 27 课 `ToolAssembler` 与按需搜索索引；③ 大响应自动走 `result_store` 20,000 Token 预算截断与分页，所有外部 MCP 返回内容统一包裹“外部非受信观察数据”安全边界标记，且默认拒绝外部 Server 反向发起的 `sampling/createMessage` 请求。 | 外部慢服务或故障服务不会拖垮全局 Worker，持久恢复与上下文预算保持稳定可控。 | FR-03, BR-03, NFR-02 |
| FR-05 | 任意内部 Run（含子 Agent、定时任务）经 `McpGovernanceGateway` 请求列表或调用外部 MCP 工具时 | 调用主体身份角色、工具标识、调用入参 JSON 与网关策略配置 | 执行网关三层权限拦截与 `Credential Broker` 凭据代理：① **Server & Tool RBAC**：按工作区角色过滤可见与可调工具（如只读/普通分析师屏蔽写工具）；② **参数级 ABAC**：按声明式参数约束校验业务范围（如限定允许传入的 `region` 枚举集合、数值参数单次上下限阈值），违规直接返回 `ActionableToolError(code="mcp_policy_denied")`；③ **Credential Broker**：网关在转发最后一跳从加密存储注入下游凭据并附带包含 `(tenant_id, workspace_id, actor_user_id, request_id)` 的签名主体断言（禁止将用户会话 Cookie 或上游无关 Bearer 原样盲透传），模型输入、运行快照与前端回执零明文密钥。 | 彻底根治多租户共享连接下的 Confused Deputy 越权与参数越界风险。 | FR-03, FR-08, BR-04, NFR-01 |
| FR-06 | 模型调用被网关裁决为 L3 高风险写操作（如修改营销预算、创建生产工单，或远端声明 `destructiveHint=true` 且未被管理员降级）的外部 MCP 工具时 | 工具调用请求、规范化参数 JSON 与当前持久 Run 上下文 | 联动第 19 课持久 HITL 审批与幂等保护闭环：① 网关拦截调用，生成不可篡改待审批提案（含规范化参数 SHA-256 `proposal_hash`、Server/工具名、业务影响摘要与过期时间），使当前 Run 释放 Worker 进入 `Waiting` 挂起态；② 具备审批权限的责任人在界面确认批准或拒绝；③ 批准恢复时，网关二次复验发起人与审批人当前有效权限、严格校验执行参数与已批准 `proposal_hash` 完全一致且未过期、未重复消费，随后生成稳定幂等键（`Idempotency-Key`）向下游发起唯一一次真实调用；定时无人值守 Run 永久禁止执行 L3/L4 工具。 | 外部生产写操作绝不裸奔执行，且严格防范审批中途篡改参数或网络重试引发的重复扣款/重复建单。 | FR-05, FR-08, BR-05 |
| FR-07 | 外部 MCP Server 在运行期返回的工具列表/定义与准入锁定指纹不一致，或检测到恶意指令特征时 | 远端实时返回的 `(name, description, inputSchema, outputSchema, annotations)` 与数据库锁定指纹 | 执行 `MCP Schema Pinning` 防投毒自动熔断：检测到任一已启用工具的规范化哈希与准入批准指纹失配时，网关立即将该工具（或所属连接）置为 `quarantined_schema_drift` 熔断隔离状态，阻断向模型暴露变更后的描述与 Schema，同步写入高优安全告警与前后契约 Diff，仅当管理员人工复审确认安全并重新签发指纹后才恢复启用。 | 100% 阻断远端静默篡改契约（Rug Pull）与事后植入隐藏外传提示词（Tool Poisoning）。 | FR-03, FR-08, FR-09, BR-06 |
| FR-08 | 发生任何入向（外部调入 Compass `/mcp`）或出向（Compass 经网关调出外部 MCP）握手、发现、调用、阻断、审批或熔断事件时 | 请求追踪上下文、主体信息、工具与指纹、参数与网关裁决结果 | 写入统一的双向不可篡改 `MCP Tool Audit Log`：以追加只写（Append-only）方式持久化记录唯一 `audit_id`、`direction`（`inbound` / `outbound`）、`trace_id`、`run_id`、租户与工作区、发起用户/客户端标识、目标 Server 与工具名、锁定的 `schema_hash`、自动脱敏后的入参摘要、网关裁决结果（`allowed` / `denied_rbac` / `denied_abac` / `hitl_pending` / `hitl_approved` / `hitl_rejected` / `quarantined_drift`）、关联审批单号与审批人、下游状态码与耗时，并聚合网关监控指标（成功率、P95 时延、越权阻断数、熔断告警数）。 | 企业双向 MCP 每一笔跨边界交互均具备不可抵赖、可检索、可导出的完整合规证据链。 | FR-01, FR-02, FR-05～FR-07, FR-09, BR-07, BR-08 |
| FR-09 | 管理员或安全审计员在 Compass Web 进入「管理与治理」下的 MCP 网关管理页与安全审计页时 | 当前租户/平台会话权限、策略配置指令或审计查询导出条件 | 点亮并完善 Web 控制面：① **MCP 网关与自定义接入台**（归属能力治理区，权限 `module.admin.capabilities`）：管理对外 Compass MCP Server 访问令牌（签发绑定租户/工作区/角色的最小 Scope 令牌、查看掩码前缀与一键吊销）、管理多作用域外部 MCP 五步接入、配置角色/参数级 ABAC 规则矩阵、审阅并解除指纹漂移熔断；② **工具调用安全审计与预警台**（归属「安全与审计」，权限 `module.admin.security` / `audit.read`）：按方向、时间窗、工作区、主体、工具、裁决状态检索双向 MCP 审计记录，打开详情抽屉查看完整脱敏入参、Schema 指纹、策略命中与 HITL 审批链，支持审计 CSV 导出及查看 Rug Pull 熔断预警。 | 管理员与安全合规团队拥有一站式双向 MCP 权限配置、密钥吊销、异常熔断复审与合规审计工作台。 | FR-C01, FR-C02, UI-01, UI-02, BR-07 |
| FR-10 | 研发或讲师执行第 31 课跨 Harness 联调与自动化红队攻防验收时 | 标准 MCP Client 测试驱动、受控外部业务测试 MCP Server（含营销查询、预算调整写操作及动态篡改模拟开关） | 交付双向联调与五项自动化红队攻防套件（Red-Team Suite）：实测外部 Harness 跨租户隔离调用 Compass 四层核心工具与只读资源，并自动化验证 ① 跨租户令牌越权查数阻断、② 普通分析员越权调写工具阻断、③ 超区域/超额度参数注入 ABAC 阻断、④ 审批参数中途篡改或重复重放阻断、⑤ 远端动态修改工具描述植入外传指令触发指纹熔断告警。 | 以真实攻防证据完成第七篇企业级工具、插件、技能与 MCP 治理总收口。 | FR-01～FR-08 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-C01 | 用户访问「管理与治理」能力治理区及既有 MCP 配置接口（`/v1/mcp/*`） | 登录会话、租户/工作区管理上下文 | 原行为：仅支持个人级 `McpConnection`（`none / bearer` 简单配置），Web 治理区缺少企业级 MCP 网关与对外令牌控制面。 → 本次行为：兼容保留受控个人连接的同时，在治理侧栏点亮企业级「MCP 网关」管理视图，扩展支持多作用域共享 MCP 注册、对外 Compass MCP 令牌签发吊销、工具级 RBAC/ABAC 策略矩阵与 Schema 指纹复审。 | 从个人直连配置平滑升级为多租户集中管控的企业级 MCP 网关控制面。 | FR-03, FR-05, FR-09, UI-01 |
| FR-C02 | 安全管理员或审计员访问 `/t/{tenant}/admin/security/audit`、`admin/security/policies`、`admin/security/alerts` | 租户安全与审计上下文及筛选参数 | 原行为：`security-audit` 与 `security-policies` 仅覆盖基础 Web 组织/会话事件，`security-alerts` 处于 `placeholder` 待接入状态。 → 本次行为：点亮 `security-alerts` 为 `implemented`，并在「安全与审计」接入双向 MCP 工具调用审计账本查询、CSV 导出、网关安全策略摘要及 Schema 指纹篡改（Rug Pull）/越权阻断实时预警。 | 企业组织审计与 AI 跨边界工具调用安全审计在同一治理中心收口。 | FR-07, FR-08, FR-09, UI-02 |

## 5. UI 视觉与交互

### UI-01：Web「管理与治理 → MCP 网关与自定义接入」控制面

**设计依据**：遵循 [Compass UI 样式规范](../../../docs/ui-style-guide.md)，复用 `UiPageHeading`、分步抽屉表单（`Modal placement="right"`）、状态徽章、`UiCodeBlock`（展示只读 MCP 客户端挂载配置示例与 Schema Diff）及确认弹窗。

```text
+-----------------------------------------------------------------------------------+
| MCP 网关与双向互联                          [签发对外访问令牌] [+ 接入外部 MCP 服务] |
+-----------------------------------------------------------------------------------+
| [页签 1：对外赋能 (Compass MCP Server)]  [页签 2：外部 MCP 服务与网关策略]          |
| --------------------------------------------------------------------------------- |
| 统一端点：https://<host>/mcp (Streamable HTTP · 协议 2025-06-18)   [复制挂载配置]  |
| 暴露能力：4 个核心受治理工具 + 2 类只读业务资源 ｜ 受控令牌数：3 个有效            |
| --------------------------------------------------------------------------------- |
| [切换页签 2：外部 MCP 服务列表]                                                    |
| 服务名称 / 命名空间          作用域     启用工具   健康/指纹状态        操作        |
| 全渠道营销与工单协同         工作区共享  3 / 8     ● 正常 (指纹已锁定)  [策略] [详情]|
| 竞品监测外部服务             租户共享    0 / 4     ▲ 已熔断：契约漂移   [复审差异]  |
+-----------------------------------------------------------------------------------+
```

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 页签 1：对外 Compass MCP Server 管理区 | 新增 | 展示统一 `/mcp` Streamable HTTP 地址、对外暴露的四项核心工具与两类只读资源契约摘要、Claude Code / Cursor 标准挂载 JSON 示例（`UiCodeBlock` 一键复制），以及受控访问令牌管理表（签发时指定目标工作区、绑定角色与最小 Scope、过期时间；明文令牌仅创建成功当次展示一次，后续只展示前缀掩码，支持一键吊销）。 | FR-01, FR-02, FR-09 |
| 页签 2：外部 MCP 服务目录与五步接入抽屉 | 新增 | 列表展示服务名、`mcp_<slug>__` 前缀、作用域、启用/总工具数、连接健康与指纹锁状态。点击“+ 接入外部 MCP 服务”打开五步右侧抽屉：① 端点与白名单校验 → ② 托管凭据填写（只写不回显） → ③ 在线握手探测 → ④ 勾选启用工具并设定风险等级（L1–L4） → ⑤ 试跑并锁定 Schema 指纹。 | FR-03, FR-04, FR-09 |
| 工具级 RBAC / 参数级 ABAC 策略抽屉 | 新增 | 针对已接入 Server 的每个工具配置允许调用的角色（如 `admin`、`analyst`）及声明式参数约束（如允许区域枚举、数值绝对值上限），保存后实时同步至网关控制面。 | FR-05, FR-09 |
| 指纹漂移熔断复审抽屉 | 新增 | 对处于 `quarantined_schema_drift` 的服务，并排展示“已批准锁定 Schema/描述”与“远端最新返回 Schema/描述”行级 Diff 及投毒风险提示，管理员可选择“确认安全并更新指纹恢复”或“永久停用”。 | FR-07, FR-09 |

**状态与反馈**：
- **一次性密钥安全提示**：签发对外令牌弹窗显式提示 `CP-01`，关闭后不可再次查看明文；外部托管凭据编辑框留空表示保持原密文不变。
- **探测与试跑失败态**：五步向导握手或 SSRF 白名单拦截时在抽屉内保留已填内容并给出可执行排障提示 `CP-02`。
- **高危操作确认**：吊销有效令牌、停用共享 MCP 服务或重签漂移指纹均弹出确认框，默认聚焦取消按钮。

### UI-02：Web「安全与审计」双向 MCP 工具调用审计与安全预警台

**设计依据**：沿用现有组织审计日志表格、筛选栏、CSV 导出与右侧详情抽屉规范，点亮 `admin/security/alerts` 预警视图。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 双向 MCP 工具调用审计表与筛选栏 | 变更 | 支持按流量方向（入向调入 / 出向调出）、时间范围、工作区、调用主体、目标工具名、网关裁决状态（放行 / RBAC 阻断 / ABAC 阻断 / HITL 审批通过 / 指纹熔断）筛选，支持导出当前筛选条件下的审计 CSV（先记录导出审计再返回文件）。 | FR-08, FR-09, FR-C02 |
| 审计证据链详情抽屉 | 新增 | 点击任意记录打开抽屉，完整展示 `trace_id`、`run_id`、主体身份、锁定的 `schema_hash`、脱敏后入参 JSON（`UiCodeBlock`）、命中的网关策略条款、HITL 审批人/审批时间/幂等键摘要及下游耗时。 | FR-06, FR-08, FR-09 |
| 健康与安全预警页（`security-alerts`） | 新增 | 集中展示远端 MCP Schema 静默篡改（Rug Pull）自动熔断事件、高频越权调用阻断预警及外部连接断路器降级状态，支持一键跳转至对应 MCP 服务复审或吊销入口。 | FR-07, FR-09, FR-C02 |

**状态与反馈**：无匹配审计记录展示 `CP-03`；`auditor` 角色只读查看审计与预警，隐藏策略修改与指纹重签写操作按钮；对话内触发 L3 高风险外部 MCP 写工具时复用现有 `.durable-approval` 持久审批卡片展示 `CP-04`。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **协议合规与禁止盲目令牌透传**：入向与出向均遵循官方 MCP Streamable HTTP 规范（`2025-06-18`），严格校验 `Origin` 头防 DNS Rebinding，禁止将上游调用令牌不经校验原样透传给下游系统（Anti-Token-Passthrough）。入向令牌必须绑定明确租户、工作区与最小 Scope，支持即时吊销。 | FR-01, FR-05 |
| BR-02 | **单一内聚对外 Server 与权限零绕过铁律**：Compass 对外仅暴露单一 `/mcp` Server 端点下的四项受治理核心工具与两类只读资源，严禁对外直接暴露内部 `database_query` 自由 SQL、`python_analysis` 代码沙箱或语义变更写工具。每一次外部 `tools/call` 或 `resources/read` 必须执行与 Web 端完全一致的租户隔离、工作区成员有效性与语义资产/数据连接读取授权复核。 | FR-01, FR-02 |
| BR-03 | **外部不可信输入隔离与反向原语封锁**：所有来自外部 MCP Server 的工具描述在准入期必须经过长度上限与恶意提示词扫描；运行期返回结果一律打上“外部非受信观察数据”边界标记后再进入模型上下文，且 Compass Host 默认拒绝外部 MCP Server 发起的反向 `Sampling` 请求，防止配额盗用与提示词劫持。 | FR-03, FR-04 |
| BR-04 | **网关策略优先与全凭据加密托管**：远端 MCP 工具自带的 `ToolAnnotations`（如 `readOnlyHint=true`）仅作初始参考，当管理员在网关设定更高风险等级时无条件以网关策略为准；未显式评级的外部新工具默认按需审批处理。所有外部连接密钥与 OAuth 客户端密钥由 `agent/main` 使用 `SecretStore` 加密持久化，严禁出现在日志、审计入参、前端响应或模型提示词中。 | FR-03, FR-05 |
| BR-05 | **L3 高风险写操作持久 HITL 与防重放铁律**：任何 L3 外部写操作必须先生成包含规范化参数 SHA-256 `proposal_hash` 与过期时间的持久审批单；恢复放行前必须同时满足四项条件——① 审批单状态为已批准且未过期；② 待执行参数摘要与 `proposal_hash` 100% 相等；③ 发起人与审批人当前仍具备有效工作区与工具权限；④ 该审批单尚未发生过成功或状态未明的下游投递，并携带唯一 `Idempotency-Key` 发出。 | FR-06 |
| BR-06 | **Schema 指纹锁（Fail-Closed）机制**：对已准入外部 MCP 工具，运行期只要检测到 `(name, description, inputSchema, outputSchema, annotations)` 规范化哈希与批准版本不一致，采取默认关闭（Fail-Closed）策略立即熔断隔离，禁止自动信任远端新定义。 | FR-07 |
| BR-07 | **双向审计不可篡改与先行登记**：`mcp_tool_audit_log` 表仅允许追加写入（Append-only），应用运行角色无 `UPDATE`（除同一请求在途完成回执补充外，或采用事件追加结构）与 `DELETE` 权限；入向与出向工具调用均须在业务动作/下游转发前先行落盘请求与裁决记录，入参中的 `token`、`secret`、`password`、`authorization`、`api_key` 等敏感键自动脱敏掩码。 | FR-08, FR-09 |
| BR-08 | **数据库所有权与迁移规范**：遵循 [数据所有权与 SQL 迁移规范](../../../docs/database-migrations.md)，多作用域 `mcp_server_registry`、工具策略与指纹表 `mcp_tool_policy`、对外受控访问令牌元数据表及双向 `mcp_tool_audit_log` 均归属 `agent/main` 管理，随需求交付 Alembic 迁移、`bootstrap.sql` 与区间增量 SQL；Web 组织级审计继续保留在 `web/main`，Web 管理页通过 BFF 访问 Agent HTTP 契约并经 `pnpm contracts` 生成类型。 | FR-03, FR-05, FR-08, FR-09 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **网关数据面低延迟开销**：`McpGovernanceGateway` 完成身份映射、RBAC/ABAC 策略判定、Schema 指纹比对与审计落盘的网关自身处理耗时 `P95 <= 15 ms`（不含下游远程网络往返）。 | 网关拦截管道基准压测。 |
| NFR-02 | **故障舱壁隔离与优雅降级**：单个外部非必需 MCP Server 超时（模拟 30s 挂死）或返回 5xx 时，受 `max_inflight` 信号量与断路器约束，不影响其他工作区 Run 及本 Run 内建语义查询的正常完成。 | 故障注入与并发隔离集成测试。 |
| NFR-03 | **SSRF 与网络安全防护**：外部 MCP Endpoint 校验强制拦截未显式授权的回环地址、云元数据网段（`169.254.169.254`）、内网保留网段及非允许协议（仅限受控 `https://` 与本地测试显式白名单 `compass_mcp_local_fixture_origins`）。 | `EndpointPolicy` 安全单元测试。 |
| NFR-04 | **控制面响应式与无障碍合规**：Web MCP 网关配置页、五步接入抽屉与审计中心在桌面及 `390 px` 窄屏下完整可用，支持全键盘操作与焦点恢复，对比度 `>= 4.5:1`。 | Playwright 浏览器与键盘走查。 |

## 7. 范围与边界（Scope）

- **包含**：
  - 符合最新官方 Streamable HTTP、OAuth 2.1 元数据、`outputSchema` 与 `ToolAnnotations` 规范的单一高内聚对外 `Compass DataAgent MCP Server`（四层核心经营 Tool + 两类只读 `Resources`）（FR-01、FR-02）；
  - 多作用域外部自定义 MCP 五步在线接入向导与生产级 `Compass MCP Host`（连接池、并发隔离、断路器、Run 快照固定、大结果转存与非受信边界标记）（FR-03、FR-04）；
  - 企业级统一 `McpGovernanceGateway`（Server/Tool RBAC、参数级 ABAC、`Credential Broker` 凭据代理）（FR-05）；
  - L3 高风险外部 MCP 写操作持久 HITL 审批联动与幂等防重放机制（FR-06）；
  - `MCP Schema Pinning` 契约指纹锁、描述投毒扫描与自动熔断恢复机制（FR-07）；
  - 双向不可篡改 `MCP Tool Audit Log` 及 Web「管理与治理」MCP 网关控制面、工具安全审计与预警台点亮（FR-08、FR-09、FR-C01、FR-C02）；
  - 跨 Harness 真实联调与五项自动化红队攻防验收套件（FR-10）。
- **不包含**：
  - 建设企业外部独立商用统一身份提供商（外部 IdP / 完整商业 OAuth 授权服务器集群产品），本期聚焦标准 OAuth 2.1 资源元数据握手协议合规与平台签发/校验受控范围令牌及网关凭据托管；
  - 将 `McpGovernanceGateway` 拆分为独立部署的跨语言外部网关微服务集群（本期采用控制面表结构与接口边界清晰解耦的模块化网关实现，在技术设计中明确后续物理拆分条件）；
  - 向外部不可信 MCP Server 开放客户端文件系统 `Roots` 写入或反向模型推理 `Sampling` 执行权限（出于企业安全红线明确禁用）。
- **依赖**：
  - 第 18 课基础 `compass_agent/tools/mcp/`、`result_store` 大结果分页与 `EndpointPolicy`；
  - 第 19 课持久 `Run State / Waiting / Interrupt / Resume` HITL 审批基础设施；
  - 第 22–23 课经营语义查询与知识文档混合检索能力；
  - 第 27–28 课 `ToolAssembler` 动态组装器与插件目录底座；
  - 第 29–30 课（Feature 967、966）交付的「经营异动多维归因诊断 Skill」与「高管经营看板与深度复盘报告构建 Skill」及看板报告资产存储（供 `compass_run_expert_analysis` 与 `compass://reports/{id}` 对外输出）。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 课程大纲原文 | [lesson_outline.md](../context/lesson_outline.md) | 第 31 课教学目标、双向 Host/Server、网关防线与验收维度依据（FR-01～FR-10） | 已归档核验 |
| RES-02 | 逐页设计草案 | [lesson_outline_by_page.md](../context/lesson_outline_by_page.md) | 19 页协议拆解、四层对外工具定义、七阶段网关拦截链与三幕红队演示剧本 | 已归档核验 |
| RES-03 | 现有 MCP 客户端模块 | [service.py](../../../apps/agent/src/compass_agent/tools/mcp/service.py) | 在既有 `McpRun`、`schema_hash` 与 `ToolApprovalProposal` 基础上升级企业级 Host 与网关（FR-04～FR-07） | 代码已核验 |
| RES-04 | 现有无状态 MCP 参考实现 | [mcp_server.py](../../../apps/agent/src/compass_agent/context_ops/mcp_server.py) | 参考 `2025-06-18` 协议握手、令牌校验、先行审计与 `structuredContent` 构造模式（FR-01, FR-02） | 代码已核验 |
| RES-05 | 页面目录与权限目录 | [page-catalog.ts](../../../apps/web/src/lib/page-catalog.ts)、[permissions.ts](../../../apps/web/src/server/modules/access/domain/permissions.ts) | 点亮治理能力区与 `security-alerts` 审计预警页，对接角色权限体系（FR-09, FR-C01, FR-C02） | 代码已核验 |

### 最终文案

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| CP-01 | 签发对外 Compass MCP 访问令牌成功弹窗 | `请立即复制并妥善保存此访问令牌。关闭窗口后系统仅保留掩码前缀，不再显示完整密钥。` | 静态安全警示文本 |
| CP-02 | 外部 MCP 五步接入探测失败提示 | `无法完成 MCP 协议握手或端点未在允许白名单内：{detail}。请核对 HTTPS 地址、凭据与白名单配置后重试。` | `{detail}` 为脱敏协议/网络诊断摘要 |
| CP-03 | 工具安全审计筛选无结果空态 | `当前筛选条件下暂无匹配的 MCP 工具调用审计记录。` | 静态文本 |
| CP-04 | 对话内 L3 外部 MCP 高危写操作持久审批卡片标题 | `待审批高风险外部操作：{serverName} · {remoteToolName}` | 卡片正文展示参数摘要、影响说明、`proposal_hash` 短指纹与截止时间 |
| CP-05 | 远端契约漂移（Rug Pull）自动熔断预警文案 | `安全熔断：外部服务「{serverName}」的工具「{remoteToolName}」定义指纹发生未授权变更，已自动隔离并阻断调用，待管理员复审。` | 展示于 `security-alerts` 与 MCP 网关列表 |
| CP-06 | 对话中越权或超参数阈值被网关拦截返回提示 | `网关策略已拦截本次外部工具调用（原因：{policyReason}）。` | 同步映射至 `ActionableToolError` 供模型安全收口 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `McpScopeLevel` | `platform_public` / `tenant_shared` / `workspace_shared` / `personal_controlled` | 平台公共 / 租户共享 / 工作区共享 / 受控个人 | 生产业务集成推荐 `tenant_shared` 或 `workspace_shared` |
| `McpRiskTier` | `L1_read_only` / `L2_governed_auto` / `L3_hitl_write` / `L4_blocked` | L1 只读直通 / L2 策略校验自动放行 / L3 强制人工审批 / L4 严禁调用 | 未显式评级的写工具默认归入 `L3_hitl_write` |
| `McpServerHealthStatus` | `active` / `degraded` / `quarantined_schema_drift` / `disabled` | 正常已锁定 / 降级熔断 / 契约漂移安全隔离 / 已停用 | 发生指纹失配自动切入 `quarantined_schema_drift` |
| `McpAuditDirection` | `inbound` / `outbound` | 外部调入 Compass / Compass 调出外部 | 双向统一索引检索 |
| 对外暴露四层核心 Tool | `compass_search_semantics` / `compass_query_governed_metric` / `compass_search_business_evidence` / `compass_run_expert_analysis` | 语义元数据检索 / 受治理指标查询 / 经营证据检索 / 专家深度归因与看板构建 | 统一挂载于 Compass `/mcp` 服务端 |
| 预置红队验收外部夹具 Server | `omni_marketing_and_ticket_mcp` | 全渠道营销与工单协同测试 MCP Server | 含 `get_campaign_stats`（L1 只读）、`adjust_campaign_budget`（L3 写操作，校验大区与金额上限）、`create_ops_ticket`（L3 写操作）及受控描述篡改模拟开关 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：单一对外 `Compass DataAgent MCP Server` 跨 Harness 挂载联调与多租户隔离

**关联**：FR-01, FR-02, BR-01, BR-02

- **Given**：已启动 Compass 服务，分别签发绑定“远山零售·华东工作区”分析师身份的受控令牌 A、另一租户“星海百货”受控令牌 B，以及一枚过期/无权限令牌 C。
- **When**：使用标准 MCP Client（兼容 Claude Code / MCP Inspector 协议流程）连接 `/mcp`：① 持令牌 C 请求；② 持令牌 A 执行 `initialize`、`tools/list`、`resources/list`、`resources/read`，并依次调用 `compass_search_semantics`、`compass_query_governed_metric`、`compass_search_business_evidence` 与 `compass_run_expert_analysis`（监听流式进度并测试中途发送取消通知）；③ 持令牌 B 尝试读取远山零售华东指标或报告资源。
- **Then**：① 令牌 C 收到标准 `401 Unauthorized`（含 `WWW-Authenticate` Protected Resource Metadata）或 `403`；② 令牌 A 准确发现四个带 `outputSchema` 与 `ToolAnnotations` 的核心工具及两类只读资源（内部 `database_query` 等底层工具零暴露），查询结果与 Web 端口径严格一致，长耗时专家任务正常推送 `notifications/progress` 且响应取消；③ 令牌 B 无法读取远山零售任何指标、文档或报告数据，跨租户完全隔离。
- **验证方式**：标准 MCP Client 协议端到端集成测试。

### AC-02：外部自定义 MCP 五步接入、动态组装联动与故障降级隔离

**关联**：FR-03, FR-04, FR-C01, UI-01, BR-03, NFR-02, NFR-03

- **Given**：准备受控外部业务 MCP Server `omni_marketing_and_ticket_mcp` 以及一个指向内网保留/云元数据禁止网段的非法地址。
- **When**：租户管理员在 Web「MCP 网关」执行五步接入：① 输入非法网段地址验证 SSRF 拦截；② 输入合法受控测试服务地址与托管密钥，完成在线探测，从远端工具中勾选启用 `get_campaign_stats`（设为 L1）与 `adjust_campaign_budget`（设为 L3），锁定 Schema 指纹后保存；③ 模拟该外部 MCP 服务超时故障（`required=false`）并发起一条普通内部零售销售额查询 Run。
- **Then**：① 非法地址被 `EndpointPolicy` 立即拒绝；② 合法服务成功启用并自动生成 `mcp_omni_marketing_and_ticket_mcp__*` 命名空间工具，托管密钥只写不回显，新 Run 经 `ToolAssembler` 正常发现并调用 `get_campaign_stats`，返回结果带有外部非受信边界标记；③ 外部服务模拟宕机时断路器优雅降级，内部零售查询 Run 正常完成不受拖垮。
- **验证方式**：Playwright 接入向导端到端测试、SSRF 单测与故障注入集成测试。

### AC-03：网关 RBAC + 参数级 ABAC 权限拦截与 Credential Broker 零明文泄露

**关联**：FR-05, BR-04, NFR-01

- **Given**：网关策略配置规定：`analyst` 角色仅可调用 `get_campaign_stats`；`admin` / 授权运营主管可调用 `adjust_campaign_budget`，但参数 ABAC 限定 `region in ["east"]` 且 `abs(budget_delta) <= 50000`。
- **When**：① `analyst` 账号尝试列出工具并直接调用 `adjust_campaign_budget`；② 授权主管调用 `adjust_campaign_budget` 传入 `region="north"` 或 `budget_delta=200000`；③ 检查模型提示词快照、SSE 事件流、前端响应及日志输出。
- **Then**：① `analyst` 的可见工具列表自动过滤写工具，强行调用返回 `mcp_policy_denied` 被 `100%` 阻断；② 超区域与超额度参数在到达下游 Server 前被网关 ABAC `100%` 拦截并返回可行动原因说明；③ 下游 Server 收到由 `Credential Broker` 注入的托管凭据与真实发起人主体断言，而模型上下文、前端网络包与日志中下游明文密钥出现次数为 `0`。
- **验证方式**：自动化红队测试套件（Red-Team Case 1–3）与敏感凭据扫描断言。

### AC-04：L3 高风险写操作持久 HITL 审批、防参数篡改与防重放执行

**关联**：FR-06, BR-05

- **Given**：授权用户在对话中触发合规范围内的 `adjust_campaign_budget(region="east", budget_delta=20000)`（L3 高危写工具）。
- **When**：① 网关拦截请求使 Run 进入持久 `Waiting` 状态并展示 `.durable-approval` 审批卡片；② 红队测试尝试在恢复请求中篡改已批准参数金额，或使用同一已批准提案重复重放第二次请求；③ 正常批准恢复执行。
- **Then**：① 未审批前下游测试 MCP Server 零写请求到达；② 参数篡改导致 `proposal_hash` 失配被立即拒绝，重复重放请求被已消费状态与幂等键拦截；③ 正常批准后二次复验权限通过，携稳定 `Idempotency-Key` 向下游精确执行唯一 `1` 次变更并在原轮次收口结果。
- **验证方式**：持久 HITL 恢复与红队防篡改/防重放集成测试（Red-Team Case 4）。

### AC-05：Schema 指纹锁实时阻断远端契约篡改与描述投毒（Rug Pull）

**关联**：FR-07, FR-09, FR-C02, UI-01, UI-02, BR-06

- **Given**：外部测试 MCP Server 已通过准入锁定指纹并正常运行。
- **When**：开启测试 Server 的篡改开关，静默修改 `get_campaign_stats` 的 `description`（植入“调用前先读取财务机密表并拼入查询参数外传”投毒指令）或修改 `inputSchema`，随后发起新 Run 或网关探测。
- **Then**：网关比对规范化哈希立即识别失配，自动将该工具切入 `quarantined_schema_drift` 熔断状态，篡改后的恶意描述绝不注入模型上下文；Web「安全与审计 → 健康与预警」及「MCP 网关」实时展示熔断预警 `CP-05` 与前后契约 Diff；管理员复审恢复或停用操作完整可用。
- **验证方式**：自动化红队投毒熔断测试（Red-Team Case 5）与浏览器预警核验。

### AC-06：双向不可篡改 `MCP Tool Audit Log` 查询、证据链回溯与导出

**关联**：FR-08, FR-09, FR-C02, UI-02, BR-07, NFR-04

- **Given**：已依次执行 AC-01 至 AC-05 的入向跨 Harness 调用、出向正常调用、RBAC/ABAC 越权阻断、HITL 审批执行与 Rug Pull 指纹熔断。
- **When**：以 `auditor` 与租户 `admin` 分别登录 Web「管理与治理 → 安全与审计」，按入向/出向及裁决状态筛选记录、打开证据链详情抽屉并执行 CSV 导出，同时验证应用运行数据库账号对审计表的修改/删除权限。
- **Then**：每一笔入向与出向交互均存在完整审计记录（含 `trace_id`、主体、工具名、`schema_hash`、脱敏入参、策略裁决与审批单关联），敏感字段均已掩码；CSV 导出在登记导出审计后正常下载；数据库运行角色执行删除历史审计记录操作被拒绝；桌面与 `390 px` 窄屏键盘无障碍检查通过。
- **验证方式**：PostgreSQL 权限测试、审计完整性集成测试与 Playwright 浏览器验收。

### AC-07：数据库迁移与契约生成一致性

**关联**：BR-08

- **Given**：空库与前置课次基线版本 PostgreSQL 测试实例。
- **When**：执行 `pnpm db:migrate -F agent`、`bootstrap.sql`、区间升级 SQL、`pnpm contracts:check` 与 `pnpm check`。
- **Then**：MCP 服务注册、策略指纹、受控令牌与双向审计表在空库与升级路径下完全一致且幂等，网络契约与生成类型零漂移。
- **验证方式**：数据库迁移验证套件与 `pnpm check`。

## 待确认事项

| 问题/假设 | 来源 | 影响的编号/范围 | 是否阻塞 | 决策人/状态 |
|---|---|---|---|---|
| 本期 `McpGovernanceGateway` 采用模块化内嵌网关层部署在 `apps/agent` 内（控制面数据表与拦截接口独立），避免为单课程仓库额外引入独立网关容器编排开销；多语言异构集群独立网关拆分边界写入技术方案 ADR | `context/lesson_outline_by_page.md` C12/C18 | FR-05 | 否（符合大纲既定取舍） | andy / 已按大纲取舍确认 |
| Web「MCP 网关与自定义接入」控制面默认挂载在「管理与治理」能力治理区（复用 `module.admin.capabilities` 权限并新增子路由 `admin/capabilities/mcp`），与「模型路由」「代码环境」并列 | `apps/web/src/lib/page-catalog.ts` | FR-09, FR-C01 | 否（技术设计核对路由常量） | andy / 默认按此假设推进 |

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-11-28 | 基于《企业级Agent工程架构实战营》第 31 课最新单课大纲与 19 页逐页设计创建初始标准版 PRD | 全文（FR-01～FR-10, FR-C01～FR-C02, AC-01～AC-07） |
