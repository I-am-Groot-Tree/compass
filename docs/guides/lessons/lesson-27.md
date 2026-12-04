# 第 27 课跟随开发指南：内建工具体系诊断与场景化动态组装

> [← 上一课：第 26 课](./lesson-26.md) · [返回总指南](../README.md) · [下一课：第 28 课 →](./lesson-28.md)

| 项                | 内容                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **本课目标**      | 完成全部 20 个工具极简单一原语 ACI 契约重构、`ActionableToolError` 错误自愈、三通道确定性工具组装（常驻 + 场景 + 前端手动「工具与扩展」选择）、意图体系正交重构（`968`），并运行 20 题工具实测基准对比 |
| **唯一 SDD 目录** | `mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly`（**同期重构**：`mai-specs/968-intent-taxonomy-global-assembly`）                                                                             |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 27 课，含主方案、20 工具 ACI 对照详单、20 题对比报告）                                                                                         |
| **涉及子系统**    | `apps/agent`（`tools/`、`runtime/`、`context_runtime/`、`promptops/`、`context_ops/`）、`apps/web`（Chat「工具与扩展」浮层、ContextOps 工具装配明细、PromptOps 标签）、`contracts`                     |
| **数据库变更**    | Web 保持 `0010_knowledge_library`；**Agent `0020 → 0021`**（`0021_shared_sandbox.py`：同属主可复用 Sandbox 与独立命令租约）                                                                            |
| **前置基线**      | 连贯流：个人 `my/L26-done` ｜ **直切流：`lesson-26-checkpoint-20261126`**                                                                                                                              |

---

## Step 1：确定起点与代码分支

- **方式 A（连贯演进流）**：继续在个人开发分支 `my-practice`（基于 `my/L26-done`）开发。
- **方式 B（单课直切流｜基于第 26 课官方检查点起步）**：
  ```bash
  git fetch --all --tags
  git checkout -b practice/lesson-27 lesson-26-checkpoint-20261126
  pnpm install --frozen-lockfile
  pnpm setup
  mai sync
  ```

> 必读局部规范：本课深度改动工具契约与装配，动手前请先通读 `apps/agent/AGENTS.md` 与 `apps/agent/src/compass_agent/tools/README.md`（零 `$defs`/`"title"`/`anyOf null`、100% 参数说明、外简内全适配层、`SAVEPOINT` 错列授权投影）。

---

## Step 2：本课环境变量（`.env`）与外部依赖

- **环境变量与容器**：本课无新增必填 `.env` 变量和外部容器，沿用第 26 课的 PostgreSQL + Redis + Sandbox + Langfuse 配置。
- **直切流核对**：刚从 `lesson-26-checkpoint-20261126` 切入时，确认 `.env` 已配置 `COMPASS_RUNTIME_STATE_KEY`、`COMPASS_SEMANTIC_WORKSPACES` 且已执行过 `pnpm sandbox init`。

---

## Step 3：本课数据库结构、迁移 SQL 与前置数据

- **Web 主库（`web/main`）**：保持 `0010_knowledge_library`。
- **Agent 主库（`agent/main`：`0020 → 0021`）**：
  - 新增迁移：`0021_shared_sandbox.py`（支持同属主复用 Sandbox 与独立可恢复命令租约）。
  - 派生增量 SQL：`apps/agent/db/main/sql/upgrades/0020__0021.sql`。
- **直切流（基于 `lesson-26-checkpoint-20261126`）**：若使用按 Tag 分库，在 `.env` 将库名改为 `compass_web_l27` / `compass_agent_l27` 并执行 `pnpm db:up && pnpm db:provision -F web && pnpm db:provision -F agent && pnpm db:migrate && pnpm db:seed` 及教学/语义包初始化。
- **实现完 `0021` 迁移后执行**：
  ```bash
  pnpm db:sql -F agent && pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  ```
- **★ 必须重新发布 PromptOps 快照**：同期 `968` 废弃了旧的 40 场景字典并重构为「10 任务意图 × 7 业务域 × 复杂度」，实现后务必登录 Web「平台管理 → PromptOps」预览导入最新随包文件并执行「整体发布」。

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

1. `../compass-ref/mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/`：
   - `BRIEF.md`
   - `design/TECH_DESIGN.html`、`design/TOOL_CONTRACTS.html`、`test/TOOL_BENCHMARK_REPORT.html`（三份图解强烈推荐全看）
   - `spec/PRD.md`（`AC-01` ～ `AC-12`）、`design/TECH_DESIGN.md`、`design/TOOL_CONTRACTS.md`、`design/TOOL_DIAGNOSIS_REPORT.md`、`design/SHARED_SANDBOX.md`、`design/CODE_DESIGN.md`、`test/TEST_PLAN.md`、`test/TOOL_BENCHMARK_PLAN.md`
2. `../compass-ref/mai-specs/968-intent-taxonomy-global-assembly/`：`BRIEF.md`、`design/TECH_DESIGN.html`、`design/TECH_DESIGN.md`、`review/design_review.md`（正交意图分类重构方案）。

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly
cp ../compass-ref/mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/BRIEF.md \
   mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/
cp -R ../compass-ref/mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/spec \
      ../compass-ref/mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/design \
      ../compass-ref/mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/test \
      mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/
# 不要复制 implementation/IMPLEMENTATION.md 与 review/code_review.md；将 BRIEF.md Phase 改为 dev

# 同步复制 968 意图重构规格
mkdir -p mai-specs/968-intent-taxonomy-global-assembly/review
cp ../compass-ref/mai-specs/968-intent-taxonomy-global-assembly/BRIEF.md \
   mai-specs/968-intent-taxonomy-global-assembly/
cp -R ../compass-ref/mai-specs/968-intent-taxonomy-global-assembly/design \
      mai-specs/968-intent-taxonomy-global-assembly/
cp ../compass-ref/mai-specs/968-intent-taxonomy-global-assembly/review/design_review.md \
   mai-specs/968-intent-taxonomy-global-assembly/review/
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（5 批）

1. **批次 1（正交意图体系重构 `968`）**：废弃 `SC-01..SC-40` 与 `deliverable` 双轨模型，收敛为 10 `task_intent` × 7 `domain_id` × `is_compound` 贯穿路由与 Context Runtime。
2. **批次 2（20 个工具极简 ACI 重构与错误自愈）**：按 `TOOL_CONTRACTS.md` 逐工具精简 Schema（零 `$defs`/`"title"`/`anyOf null`、100% 参数说明）、外简内全兼容既有状态机、统一返回有界 `ActionableToolError` 与数据库错列 `SAVEPOINT` 投影。
3. **批次 3（三通道确定性工具组装与 `0021` 共享沙箱）**：实现硬权限前置交集 + 常驻/场景/手动三通道恒定前缀装配，落地 `0021_shared_sandbox.py`。
4. **批次 4（契约同步与 Web「工具与扩展」浮层）**：运行 `pnpm contracts`，落地 Chat 输入框「工具与扩展」Modal（按权限显示能力组、显示 MCP 工具计数与超限拦截）、输入区可移除标签及 ContextOps 工具装配明细展示。
5. **批次 5（Tool Eval 基准验证）**：核对目录一致性、隔离测试与 20 题实测脚本。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、apps/agent/AGENTS.md、apps/agent/src/compass_agent/tools/README.md、docs/ui-style-guide.md，以及 mai-specs/968-intent-taxonomy-global-assembly/ 和 mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、design/TOOL_CONTRACTS.md、design/SHARED_SANDBOX.md、test/TEST_PLAN.md）。
请先做现状对齐并拆出 5 个可验证实施批次供我确认；确认后调用 /my-implement-code 逐批落地并同步派生 SQL 与契约，严格通过工具目录一致性与隔离测试，最后调用 /my-review-code 审查。
```

---

## Step 6：启动、验收、调优与打 Tag

### 6.1 工程门禁与启动

```bash
pnpm contracts
pnpm contracts:check
pnpm db:migrate -F agent
pnpm format
pnpm check
pnpm build

pnpm start --langfuse
pnpm smoke --memory
```

启动后登录 Web「平台管理 → PromptOps」导入最新随包提示词并执行「整体发布」。

### 6.2 本课业务验收与量化评测（E2E 参考：`apps/web/tests/e2e/lesson27-tools.spec.ts`）

1. **Chat 手动工具与扩展选择**：点击输入框「工具与扩展」，勾选 Python / 工作流 / 个人 MCP 能力组，确认输入区出现可移除标签并随请求写入 `constraints.toolSelection`；打开 ContextOps 对应 Run 折叠查看「工具装配」明细（授权池、常驻/场景/手动来源、裁剪原因与声明字节开销）。
2. **错误自愈验收（反例）**：让模型故意查询一个不存在的列名，验证 `database_query` 通过 `SAVEPOINT` 返回当前用户**获授权的可用列名提示**（不泄露未授权列），模型下一轮自动修正 SQL 成功返回。
3. **20 题工具基准抽测（省钱先跑 2～3 题子集）**：参考 `mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/test/run_agent_api_benchmark.py` 与 `benchmark_prompts_20.json`，对比重构前后工具 Schema 体积、参数合法率与错误恢复率。

### 6.3 复盘对照与保存个人检查点

对比 `lesson-27-checkpoint-20261128`，重点复盘：**为什么要给模型暴露极简单一原语而把机械参数下沉到适配层、三通道恒定前缀装配为何能保护 Prompt Cache 命中率、`ActionableToolError` 怎样把工具失败转化为模型可行动的下一次修正**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 27 课工具 ACI 重构与三通道动态组装"
git tag my/L27-done
```

> [← 上一课：第 26 课](./lesson-26.md) · [返回总指南](../README.md) · [下一课：第 28 课｜轻量插件市场与 Tool Search →](./lesson-28.md)
