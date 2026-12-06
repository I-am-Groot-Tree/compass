# 设计评审报告：964 第 32 课｜Memory 分层架构与独立服务边界（MVP 复审）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 依据：[PRD](../spec/PRD.md) 与 MVP 最小可行原则 | 日期：2026-12-05

## 1. 总体评审结论

**结论：需修订（聚焦核心业务内核，砍掉外围过度设计）。**

上一版技术方案在独立数据库隔离、鉴权中间件与降级客户端等“外围基建”上较为完整，但存在明显的**“基建偏重、记忆内核偏空”**问题：缺少清晰可落地的短/中/长三层记忆详细设计、缺少明确的抽取事实与数据类型定义、缺少默认加载与动态检索的划分、缺少最终记忆上下文的精确拼装协议，也未定义需要新建哪些 Memory 工具。

---

## 2. 过度设计识别（MVP 做减法）

| 序号 | 上一版设计项 | 过度设计原因 | MVP 处置建议 |
|---|---|---|---|
| **O1** | 独立 `memory_audit_events` 审计表与多类审计事件流 | 首期 MVP 尚未进入 L35 MemoryOps 审计台，单独建审计表与写入逻辑增加维护面。 | **延后至 L35**；MVP 阶段通过结构化日志记录写入/拒绝/删除事件即可。 |
| **O2** | `memory_items` 五态状态机（`candidate/active/superseded/archived/deleted`）与 `superseded_by` 自引用版本链 | 首期 MVP 只需区分“生效 / 失效（软删或替代）”；复杂候选审批队列与版本血缘属于 L33/L35 深化能力。 | **精简为三态**：`active / expired / deleted`（预留 `candidate` 状态值但首期不建审批流）；版本链延后至 L33 冲突演化。 |
| **O3** | 提前引入 `source_artifact_id`、`idempotency_key` 局部唯一索引、复杂多路 RRF 预留字段 | 首期聚焦“能分清层次、能存、能取、能拼进上下文”，非当前 MVP 阻塞项。 | **按需瘦身**：保留 `source_run_id` 与核心 `valid_from/valid_to` 字段；异步 Worker 幂等键留待 L33 异步流水线引入。 |
| **O4** | 单独暴露 `/internal/v1/memory/contract` 元数据接口 | 白名单与禁区规则在代码常量与 Schema 校验中生效即可，无需单独为常量建 HTTP 端点。 | **直接移除**。 |

---

## 3. 必要保留项（MVP 不可妥协底线）

1. **独立 `apps/memory` 服务与独立逻辑库 `memory/main`（PostgreSQL 17 + `pgvector`）**：守住 Compass 数据所有权与迁移规范，不与 `agent/main` 混库。
2. **租户 / 工作区 / 用户三级硬隔离 + 双时间窗过滤**：多租户底线不可降级，所有读写强制校验内部令牌与作用域头。
3. **800ms 超时与优雅降级（`MemoryServiceClient`）**：记忆服务异常绝不拖垮主分析链路。
4. **Web 记忆导航收敛为 3 页**：提前消除与 L23 文档、L25 产物、L30 模板的入口冲突。

---

## 4. 关键遗漏项（本次必须补齐的核心重点）

1. **明确的分层记忆设计**：逐层定义短期、中期、长期记忆各自包含的具体业务对象、存储载体、容量上限、TTL 与生效规则。
2. **明确的抽取范围（事实与数据类型）**：精确列出哪些事实和数据类型需要抽取、抽取触发来源（显式工具 vs 异步轻量抽取 vs 近期提问直录）以及 4 类严禁抽取红线。
3. **明确的记忆应用与上下文拼装协议**：
   - 划清 **默认加载（Preload / Always-on）** 与 **动态检索（On-demand / Dynamic）** 的清晰边界；
   - 给出最终拼入模型上下文的**精确 XML/Markdown 区块结构、顺序、Token 预算配额、防幻觉纪律声明**，以及回答末尾受控关联延展的 Prompt 拼装位置。
4. **明确的 Memory 工具设计（新建 3 个正交工具）**：在 `apps/agent` 中新增 `memory_search`、`memory_save`、`memory_forget` 三个符合 ACI 规范的极简工具，写清工具职责、入参 Schema、返回结构与挂载策略。

---

## 5. 最终规范合规终审（2026-12-06，方案 A 定稿版）

对照 `AGENTS.md`、`apps/agent/AGENTS.md`、`apps/agent/src/compass_agent/tools/README.md`、`apps/web/AGENTS.md`、`docs/database-migrations.md` 与 `docs/coding-style.md` 逐项核验后，**总体结论：核心架构完全合规（通过），实施时须落实以下 4 项规范对齐细则**：

| 审查维度 | 合规状态 | 核验依据与实施必落细则 |
|---|---|---|
| **架构与数据所有权** | ✅ 通过 | `memory/main` 独立逻辑库、迁移/运行账号分离、零跨库外键与跨 app 导入；短期近期提问复用 `apps/agent` 自有消息表 + Redis 缓存，彻底避免第二真相源。首次接入迁移须同步登记 `docs/database-migrations.md`、`apps/memory/db/main/README.md` 并执行 6 项真实 PostgreSQL 验证（含 `downgrade` 演练）。 |
| **Agent 工具 ACI 与 PromptOps 资产** | ⚠️ 需实施对齐 | 3 个工具 Schema 已满足零 `$defs` / 零 `"title"` / 零 `anyOf null` / 100% 描述与极简输出。实施时须补齐：① 放 `tools/builtin/memory_{save,forget,search}/`，导出 `SPEC: ToolSpec` 并登记 `tools/catalog.py`；② 通过 `prompt_assets.tool_text` 接入并同步生成 `prompts/tools/memory_*.json`（单工具描述+示例 `<= 1200` 字、示例 `0..3` 条）；③ 参数/执行异常统一返回 `ActionableToolError`（`<= 4 KiB`）；④ **权限边界**：`SubAgent` 仅可继承只读 `memory_search`（禁止继承写工具 `memory_save / memory_forget`），定时 Run 剔除写工具；⑤ 工作循环内保持 `tools[]` 字节序列恒定以保 Prefix Cache。 |
| **Prompt 资产与上下文装配** | ⚠️ 需实施对齐 | `<memory_policy>` 放 System Prompt 尾部、`<memory_context>` 放 User Turn 前置符合 Prefix Cache 规则；`<memory_policy>` 建议沉淀为 `prompts/` 下的受管 PromptOps 资产片段，避免硬编码在 Python 源码中。 |
| **Web 导航与编码规范** | ✅ 通过 | 方案 A 仅收敛 `page-catalog.ts` 与 `product-content.tsx` 空态文案，遵守 `apps/web/AGENTS.md` 与 TypeScript `strict` / ESLint 零 warning / Prettier；`apps/memory/pyproject.toml` 增依赖须同步 `uv.lock`，Python 严格遵循 Ruff（`extend` 继承根配置）+ Pyright `standard`。 |
| **变更必跑验证矩阵** | 📋 实施前登记 | `pnpm lint/typecheck/test -F memory`（+ `build`）、`pnpm lint/typecheck/test -F agent`（含 `test_tool_catalog.py`、`test_showcase_isolation.py`）、`pnpm lint/typecheck/test -F web`、`pnpm check` 与 `pnpm smoke --memory`。 |

