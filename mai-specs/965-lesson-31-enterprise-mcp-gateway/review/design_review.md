# 技术方案评审报告：965 — 第 31 课｜企业级 MCP 工具网关、默认数据场景接入与 MCP App 实战

> Feature：965-lesson-31-enterprise-mcp-gateway | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 有效需求来源：[PRD.md](../spec/PRD.md)（`AC-01`～`AC-08`） | 代码基线：`main@49f4cd4` | 结论：**有条件通过（Conditional Pass）**

[返回需求简报](../BRIEF.md) · [阅读技术方案](../design/TECH_DESIGN.md) · [阅读代码设计附录](../design/CODE_DESIGN.md)

## 1. 总体结论与依据

- **总体结论**：**有条件通过（Conditional Pass）**
- **通过条件（1 项待负责人拍板）**：
  - **D-01 默认监听端口确认**：确认 `apps/mcp-gateway` 本地与容器默认端口采用 **`8105`**（避开第 14 课 Langfuse 观测栈在 `deploy/compose/observability.yaml:44`、`scripts/start.mjs:166` 与 `.github/workflows/compass.yml:46,129` 已占用的 `127.0.0.1:8104`），界面挂载代码片段按实际运行 `MCP_GATEWAY_PUBLIC_URL` 动态生成。
- **核心判断依据**：
  1. **架构边界与数据库所有权合规**：新增独立应用 `apps/mcp-gateway`（Node.js 24 + TypeScript）及独立数据库 `mcp-gateway/main`（`gateway` / `gateway_meta` schema），同进程挂载 3 个标准 Streamable HTTP 数据场景 MCP Server 并统一经 `/mcp` 出口治理，兼顾完整协议栈验证与单进程低运维复杂度。
  2. **安全与审计硬约束到位**：`compass_gateway_runtime` 对 `gateway.tool_audit_log` 与 `gateway.lifecycle_events` 仅授予 `SELECT, INSERT` 权限，内核级拒绝任何 `UPDATE` / `DELETE`；Web `<McpAppHostCard />` 采用无 `allow-same-origin` 沙箱 `iframe` + 服务端强制注入 `connect-src 'none'` CSP + `contentWindow` 严格引用校验，满足 `BR-07` 与 `BR-08`。
  3. **首轮全部 P0 / P1 缺陷已修订闭环**：经独立架构对抗审查与复评核验，首轮发现的 4 项 P0 阻断缺陷、4 项 P1 重要风险及 2 项 P2 加固建议已在当前修订版方案与代码设计附录中全部解决，未引入新架构风险。

---

## 2. 首轮审查发现与修订闭环复核

### 2.1 P0（阻断级）发现与解决核验

| 编号 | 首轮发现、证据与触发后果 | 可执行修正方案与落点核验 | 状态 |
| --- | --- | --- | --- |
| **P0-1** | **L3 双端 HITL 审批超时死锁与 Agent 运行时契约冲突**：① 原设计在调下游前将 `approval_proposals` 置 `consumed` 并提交事务，遇下游瞬时超时会导致恢复重试被拒死锁；② `ToolPolicy(effect="write")` 违反 `apps/agent/src/compass_agent/tools/contracts.py:73` 枚举（仅允许 `read_only` / `local_artifact` / `external_write` / `unknown`），启动即抛 `ValueError`；③ `dispatcher.py:219` 的 `prepare_proposal` 为同步钩子，不能发起异步 HTTP 预登记；④ `.durable-approval` 批准决定未同步至网关且未复验审批人角色。 | ① 网关提案改为 `pending → approved → executing(lease_until=NOW()+30s) → consumed` 四态租约模型（`CODE_DESIGN.md §1.3`），下游成功才调 `finalizeHitlConsumed`，网络超时调 `releaseHitlLease` 允许幂等恢复重试，同时复验 `decider_roles`；② Agent 映射修正为合法枚举 `read_only` / `local_artifact` / `external_write` 并改用异步 `RegisteredTool.prepare_approval`（`CODE_DESIGN.md §3`）；③ `TECH_DESIGN.md §2.1.2 / T-04` 补齐恢复执行前幂等批准同步、`sessions.py:decide` 拒绝关闭及 `McpSession.call` `_meta.approval` 透传。 | **已闭环** |
| **P0-2** | **Agent `TrustedContext` 缺失真实角色导致网关 OBO 权限判定失真**：`schemas.py:56` 与 Web `/api/internal/analysis/authorize` 原先不返回用户角色，且 Web 真实角色为 `admin` / `analyst` / `viewer` / `auditor`（`permissions.ts:45`），导致 Chat 内触发网关工具无法区分 `analyst` 与 `admin`。 | `TECH_DESIGN.md §2.1.3 / §2.3.2 / T-04` 明确扩展 Web `/api/internal/analysis/authorize` 返回真实核验的 `actorRoles` 与 `actorDisplayName`，网关预置 RBAC 策略矩阵对齐 Web 真实角色（保留 `ops_manager` 供外部令牌签发与试跑台演示）。 | **已闭环** |
| **P0-3** | **`RunExecutionNode` 4 KiB 流事件硬上限崩溃与 `analyst` 脱敏过滤**：`stream.py:77` 限制流扩展 `extensionBytes <= 4096`，且 `composition.ts:188` 对非 `admin` 设 `visibility.details = false`，若内联 `initialData` 或未放行可见性会导致流写入崩溃或 `analyst` 不可见卡片。 | `TECH_DESIGN.md §2.1.3 / §2.3.2` 与 `CODE_DESIGN.md §3` 将 `RunExecutionNode.mcp_app` 收敛为 `< 1 KiB` 的轻量 `McpAppRef`（仅含 `resourceUri`、`serverSlug`、`title`、有界 `initialArgs`、`traceId`），并在 `public_visibility.py` 对本空间获授权成员显式保留。 | **已闭环** |
| **P0-4** | **根 `seed` 任务名、`pnpm-lock.yaml`、Dockerfile 与部署/CI 门禁断层**：根 `db:seed` 实际调度 Turbo `seed` 任务（`package.json:37`）；新增子包需同步 `pnpm-lock.yaml`、`deploy.mjs`、`smoke.mjs` 及 `.github/workflows/compass.yml`。 | `TECH_DESIGN.md §2.1.1 / §2.2 / T-01 / T-06` 统一包脚本名为 `"seed"`，采用包级 `apps/mcp-gateway/turbo.json` 隔离环境变量指纹，并将 `pnpm-lock.yaml`、Dockerfile、`deploy.mjs`、`smoke.mjs` 与 `compass.yml` 完整纳入任务分解。 | **已闭环** |

### 2.2 P1（重要级）与 P2（建议级）发现及解决核验

| 编号 | 级别 | 发现摘要 | 修订落点核验 | 状态 |
| --- | --- | --- | --- | --- |
| **P1-1** | P1 | `peekToolDescriptor` 网络开销计入 `gatewayMs` 威胁 `P95 <= 15 ms` 且缺托管凭据 | `CODE_DESIGN.md §1.2` 精确扣除 `upstreamNetworkMs`，采用服务级托管凭据连接池 + `list_changed` 监听 + `5s` 短 TTL 缓存（红队模拟切换即时失效） | **已闭环** |
| **P1-2** | P1 | Node.js 24 SSRF DNS Rebinding vs TLS SNI 冲突，以及入口/下游 OBO 断言缺少受众隔离 | `CODE_DESIGN.md §1.4` 实现 `undici` 连接层 `createPinnedLookup`（拦截 IPv4/IPv6/`::ffff:` 私网与 `169.254.0.0/16`）；入口绑定 `aud="compass-mcp-gateway:/mcp"`，内置下游采用 HKDF 独立派生密钥（`TECH_DESIGN.md §2.3.1`） | **已闭环** |
| **P1-3** | P1 | `mcp_<slug>__<name>` 超出 Agent `ToolFunction.name` 64 字符上限；Agent 运行中二次远程检索耦合 | `CODE_DESIGN.md §1.1` 实现 `<= 63` 字符 `buildSafeNamespacedToolName`；`TECH_DESIGN.md §1.1` 做 MVP 减法，Agent 复用本轮冻结目录执行本地 `tool_search` | **已闭环** |
| **P1-4** | P1 | `page-catalog.ts` 漏挂 `ADMIN_SECTIONS`；`compass-dynamic-dashboard-mcp` 缺 Agent 内部看板服务令牌配置 | `TECH_DESIGN.md §2.2 / §2.3.1 / §2.3.3` 补齐 `ADMIN_SECTIONS` 注册及可选 `AGENT_API_URL` / `COMPASS_AGENT_SERVICE_TOKEN` 对接与离线回退 | **已闭环** |
| **P2-1** | P2 | `<McpAppHostCard />` 服务端强制 CSP 注入、桥接只读工具收敛与 `useRef` 监听器优化 | `TECH_DESIGN.md §2.3.3` 与 `CODE_DESIGN.md §4` 已全部合入 | **已闭环** |
| **P2-2** | P2 | `mcp-gateway/main` 迁移锁键隔离（`965000/965001`）与 `ALTER DEFAULT PRIVILEGES` 收口 | `TECH_DESIGN.md §2.1.1` 与 `CODE_DESIGN.md §2` 已全部合入 | **已闭环** |

---

## 3. MVP 减法与范围核对

- **已执行减法**：移除 Compass Agent 在单轮工具循环中途从 `execute_tool_search` 再次向网关发起远程 `gateway_search_tools` 网络调用的冗余链路，直接复用 Run 启动期经网关 RBAC 裁剪并冻结的候选池做本地检索激活，既降低延迟与故障面，又保证 Prefix Cache 与持久恢复不触发 `tool_catalog_changed`。网关的 `gateway_search_tools` 原语保留服务外部 Agent Harness（Claude Code / Cursor）与 Web 检索试跑台。
- **补充纳入实施验证的高风险边界用例**（已写入 `TECH_DESIGN.md` 任务 `T-04`～`T-06`）：
  1. L3 批准恢复期下游瞬时超时重试不死锁、成功后二次重放 `100%` 拦截用例；
  2. 非管理员 `analyst`（`visibility.details=false`）登录态下双 MCP App 渲染、越权大区 ABAC 拦截（`CP-06`）与结论同步 E2E 用例；
  3. 超 64 字符自定义上游工具注册准入与 Agent 调用兼容用例。

---

## 4. 实施阶段非阻断注意事项

编码实施（`my-implement-code`）时同步注意以下 3 处实现细节：
1. 在 `apps/agent/src/compass_agent/runtime/durable_service.py` 解析 Web `/api/internal/analysis/authorize` 返回值时，显式保留新增的 `actorRoles` 与 `actorDisplayName` 字段，避免被原有布尔权限映射过滤。
2. `extract_mcp_app_ref` 对 `initial_args` 增加键数量上限（`<= 8` 个标量键），并在 `<McpAppHostCard />` 资源加载失败降级视图中一并展示工具返回的初始结构化摘要与参数提示（对齐 PRD `UI-02`）。
3. `createPinnedLookup(allowLoopbackFixture)` 仅对网关内置同进程子路由及显式匹配 `MCP_GATEWAY_LOCAL_FIXTURE_ORIGINS` 的测试端点传 `true`，对一切自定义外部端点严格传 `false`。

---

## 5. 下一步建议

待负责人确认 **D-01（默认端口采用 `8105`）** 后，即可进入编码实施阶段完成 `T-01`～`T-06` 及全套单测、集成、红队与端到端验收。
