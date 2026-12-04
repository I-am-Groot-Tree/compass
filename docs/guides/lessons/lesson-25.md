# 第 25 课跟随开发指南：长任务上下文治理

> [← 上一课：第 24 课](./lesson-24.md) · [返回总指南](../README.md) · [下一课：第 26 课 →](./lesson-26.md)

| 项                | 内容                                                                                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 实现 Goal 目标账本与验收项管理、跨轮自动续接与用户插话接管、并发 Child Run 子任务与父子上下文交接，以及分析 Chat 内的目标浮条与授权子任务轨迹抽屉下钻    |
| **唯一 SDD 目录** | `mai-specs/983-lesson-25-long-task-context`                                                                                                              |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 25 课，含主方案与 Goal/SubAgent 提示词工具设计）                                                 |
| **涉及子系统**    | `apps/agent`（Goal 账本、自动续轮、并发 Child Run 交接、提示词更新）、`apps/web`（`/` 或 `/goal` 目标模式、目标管理浮条、子任务抽屉与 BFF）、`contracts` |
| **数据库变更**    | Web 保持 `0010_knowledge_library`；**Agent `0018 → 0019`**（`0019_goal_ledger.py`：`agent_goal` 与 `agent_goal_entry` 表）                               |
| **前置基线**      | 连贯流：个人 `my/L24-done` ｜ **直切流：`lesson-24-checkpoint-20261123`**                                                                                |

---

## Step 1：确定起点与代码分支

- **方式 A（连贯演进流）**：继续在个人开发分支 `my-practice`（基于 `my/L24-done`）开发。
- **方式 B（单课直切流｜基于第 24 课官方检查点起步）**：
  ```bash
  git fetch --all --tags
  git checkout -b practice/lesson-25 lesson-24-checkpoint-20261123
  pnpm install --frozen-lockfile
  pnpm setup
  mai sync
  ```

---

## Step 2：本课环境变量（`.env`）与前置依赖

- **环境变量**：本课无新增必填 `.env` 变量，沿用上一课 `.env`（`agent_goal` 的私有来源内容复用第 19 课已配置的 `COMPASS_RUNTIME_STATE_KEY` 加密，确保该密钥已配置）。
- **外部依赖**：沿用 PostgreSQL + Redis + Sandbox。

---

## Step 3：本课数据库结构、迁移 SQL 与前置数据

- **Web 主库（`web/main`）**：保持 `0010_knowledge_library`（无新迁移）。
- **Agent 主库（`agent/main`：`0018 → 0019`）**：
  - 新增迁移：`0019_goal_ledger.py`（新增 `agent_goal` 与 `agent_goal_entry`，单会话最多 1 个未结束目标，账本按 `(goal_id, entry_key)` 唯一定位，历史条目只追加更新不物理删）。
  - 派生增量 SQL：`apps/agent/db/main/sql/upgrades/0018__0019.sql`。
- **直切流（基于 `lesson-24-checkpoint-20261123`）**：
  - 若使用独立分库（推荐），在 `.env` 将库名改为 `compass_web_l25` / `compass_agent_l25`（`PROVISION_DATABASE_URL` 保持 `/compass`），执行 `pnpm db:up && pnpm db:provision -F web && pnpm db:provision -F agent && pnpm db:migrate && pnpm db:seed` 及教学账号/语义包初始化。
- **实现完 `0019` 迁移后执行**：
  ```bash
  pnpm db:sql -F agent && pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  ```
- **提示词发布**：本课会更新 Goal 与 SubAgent 相关随包提示词，实现后务必在 Web「平台管理 → PromptOps」预览导入并发布新快照。

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/983-lesson-25-long-task-context/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html` 与 `design/PROMPT_DESIGN.html`（双图解必看）
3. `spec/PRD.md`（`AC-01` ～ `AC-10`）
4. `design/TECH_DESIGN.md`、`design/PROMPT_DESIGN.md`、`design/CODE_DESIGN.md`、`review/design_review.md`
5. `test/TEST_PLAN.md`、`test/SHOWCASE_REPORT.md`

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/983-lesson-25-long-task-context/review
cp ../compass-ref/mai-specs/983-lesson-25-long-task-context/BRIEF.md \
   mai-specs/983-lesson-25-long-task-context/
cp -R ../compass-ref/mai-specs/983-lesson-25-long-task-context/spec \
      ../compass-ref/mai-specs/983-lesson-25-long-task-context/design \
      ../compass-ref/mai-specs/983-lesson-25-long-task-context/test \
      mai-specs/983-lesson-25-long-task-context/
cp ../compass-ref/mai-specs/983-lesson-25-long-task-context/review/design_review.md \
   mai-specs/983-lesson-25-long-task-context/review/
# 不要复制 IMPLEMENTATION.md 与 review/code_review.md；将 BRIEF.md Phase 改为 dev
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（5 批）

1. **批次 1（Goal 账本持久化）**：落地 `0019_goal_ledger.py`、加密账本读写仓库与状态机（草案确认、暂停、恢复、修改、取消）。
2. **批次 2（自动续轮与插话控制）**：实现跨轮基于 Goal 账本接续、自动续轮中收到用户新消息时先停当前轮再接新指令，而用户主动暂停的目标保持暂停。
3. **批次 3（并发 Child Run 与父子上下文交接）**：实现受控并发子任务派发、子任务精简交接回执回传父 Run，避免子任务原始中间过程撑爆父上下文。
4. **批次 4（契约同步与提示词资产）**：更新随包提示词模板，运行 `pnpm contracts` 同步运行事件与子任务轨迹读取契约。
5. **批次 5（Web 目标模式与子任务抽屉 UI）**：遵守 `docs/ui-style-guide.md`，落地输入框 `/` 或 `/goal` 触发、目标浮条面板、主时间线 Bot 子任务节点及右侧授权下钻抽屉（桌面侧栏、390px 全宽）。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md 与 mai-specs/983-lesson-25-long-task-context/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、design/PROMPT_DESIGN.md、review/design_review.md、test/TEST_PLAN.md）。
请先对比当前代码给出 5 个分批实施计划供我确认；确认后调用 /my-implement-code 逐批落地并同步派生 SQL 与契约，最后调用 /my-review-code 审查。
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

启动后先在 Web「平台管理 → PromptOps」导入并发布本课新增提示词快照。

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/long-task-goal.spec.ts`；决策探针：`apps/agent/tests/goal_prompt_probe.py`）

1. **Goal 草案确认与跨轮推进**：在输入框开头键入 `/goal` 激活目标模式，提交一项多区域多维度深度经营复盘任务；审核目标草案与验收项后点击确认，观察目标浮条进度推进与跨轮自动续接不丢目标。
2. **并发子任务与轨迹抽屉下钻**：观察主时间线出现多个带 Bot 图标的并行子任务节点；点击或按 Enter 打开右侧抽屉查看子任务完整执行时间线与交付结论，按 Esc 返回原入口。
3. **暂停/插话/权限反例**：在自动续轮时发送新补充要求验证安全插话；主动暂停目标验证不自动续跑；验证无权限成员打开子任务抽屉被拒并清除视图。

### 6.3 复盘对照与保存个人检查点

对比 `lesson-25-checkpoint-20261125`，重点复盘：**为什么长任务不能只靠不断拉长对话历史而要外置 Goal 账本、子任务怎样只回传精炼证据防止父上下文污染、自动续轮与人工插话的并发竞争怎样收口**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 25 课长任务目标账本与并发子任务交接"
git tag my/L25-done
```

> [← 上一课：第 24 课](./lesson-24.md) · [返回总指南](../README.md) · [下一课：第 26 课｜ContextOps 与上下文安全 →](./lesson-26.md)
