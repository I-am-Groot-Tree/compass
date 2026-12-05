# 第 30 课跟随开发指南：场景 Skill（下）脚本协同、文件自进化与高管看板

> [← 上一课：第 29 课](./lesson-29.md) · [返回总指南](../README.md) · [第 31 课待发布]

| 项                | 内容                                                                                                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 点亮 Web「看板」（`/boards`）与「报告空间」，构建声明式 `DashboardSpec` 看板报告资产引擎与双形态预计算刷新，升级 Skill 运行时支持沙箱只读挂载 `scripts/` 硬校验与工作区 `learned/` 受控文件自进化（四步 Evolution Gate），交付「高管经营看板与深度复盘报告构建 Skill」 |
| **唯一 SDD 目录** | `mai-specs/966-lesson-30-self-evolving-dashboard-skill`                                                                                                                                                                                                                |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 30 课）或本地打开 `../compass-ref/mai-specs/966-lesson-30-self-evolving-dashboard-skill/design/TECH_DESIGN.html`                                                                                               |
| **涉及子系统**    | `apps/agent`（`dashboards/` 资产与预计算刷新、`skills/` 脚本硬校验与 `learned/` 进化门禁、高管看板 Skill）、`apps/web`（对话预览与发布弹窗、`/boards` 看板页、报告空间、Skill 进化审核/回滚）、`contracts`                                                             |
| **数据库变更**    | Web 保持 `0010_knowledge_library`；**Agent `0023 → 0024`**（`0024_dashboard_assets_and_skill_evolution.py`：预计算看板、报告资产、工作区 Skill 进化版本与刷新目标表）                                                                                                  |
| **前置基线**      | 连贯流：个人 `my/L29-done` ｜ **直切流：`lesson-29-checkpoint-20261205`**（请使用最新修订版，替代早期 `lesson-29-checkpoint-20261201`）                                                                                                                                |
| **参考检查点**    | **`lesson-30-checkpoint-20261205`**（已合入第 29 课稳定性修复、第 30 课来源复核开关适配、课程阅读版方案与官网资源登记；请优先使用此版本，替代早期 `lesson-30-checkpoint-20261202`）                                                                                    |

---

## Step 1：确定起点与代码分支

- **方式 A（连贯演进流）**：继续在个人开发分支 `my-practice`（基于 `my/L29-done`）开发。
- **方式 B（单课直切流｜基于第 29 课最新官方检查点起步）**：
  ```bash
  git fetch --all --tags
  git checkout -b practice/lesson-30 lesson-29-checkpoint-20261205
  pnpm install --frozen-lockfile
  pnpm setup
  mai sync
  ```
  > 请优先基于 **`lesson-29-checkpoint-20261205`** 起步（已包含第 29 课归因 Skill 调优与运行时稳定性修复，替代早期 `lesson-29-checkpoint-20261201`）。

---

## Step 2：本课环境变量（`.env`）与 Sandbox 只读脚本挂载

- **环境变量**：本课无新增必填 `.env` 变量，沿用第 29 课的 `COMPASS_SKILLS_BUNDLE_ROOT=work/runtime/skills-bundles` 与 `COMPASS_SANDBOX_SKILLS_VOLUME=compass-skills-ro`。
- **基础设施核对**：高管看板 Skill 依赖 Sandbox 只读挂载 `scripts/` 执行确定性组装与硬校验，同时支持发布时配置每日定时预计算刷新，务必通过 `pnpm start`（自动拉起 PG / Redis / OpenSandbox + NFS / `sync_local_bundles.py` / Scheduler）运行。

---

## Step 3：本课数据库结构、迁移 SQL 与前置数据

- **Web 主库（`web/main`）**：保持 `0010_knowledge_library`。
- **Agent 主库（`agent/main`：`0023 → 0024`）**：
  - 新增迁移：`0024_dashboard_assets_and_skill_evolution.py`（新增预计算看板资产、报告资产、工作区 `learned/` 进化任务与版本表、定时刷新目标表）。
  - 派生增量 SQL：`apps/agent/db/main/sql/upgrades/0023__0024.sql`。
- **直切流（基于 `lesson-29-checkpoint-20261205`）**：若使用按 Tag 分库，在 `.env` 将库名改为 `compass_web_l30` / `compass_agent_l30` 并先跑 `pnpm db:up && pnpm db:provision -F web && pnpm db:provision -F agent && pnpm db:migrate && pnpm db:seed` 及教学/语义包。
- **实现完 `0024` 迁移后执行**：
  ```bash
  pnpm db:sql -F agent && pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  ```
- **★ 必做 PromptOps 发布**：本课新增高管看板与深度复盘报告 Skill（含配套 `scripts/`），启动后必须到 Web「平台管理 → PromptOps」预览导入并执行「整体发布」，确保只读卷同步最新脚本代次。

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/966-lesson-30-self-evolving-dashboard-skill/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html`（离线图解版）
3. `spec/PRD.md`（`AC-01` ～ `AC-06`）与 `spec/dashboard-skill-prototype.html`（对话发布弹窗、`/boards` 看板页、报告空间高保真原型）
4. `design/TECH_DESIGN.md`、`review/design_review.md`、`test/TEST_PLAN.md`、`test/EVALUATION.md`

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/966-lesson-30-self-evolving-dashboard-skill/review
cp ../compass-ref/mai-specs/966-lesson-30-self-evolving-dashboard-skill/BRIEF.md \
   mai-specs/966-lesson-30-self-evolving-dashboard-skill/
cp -R ../compass-ref/mai-specs/966-lesson-30-self-evolving-dashboard-skill/spec \
      ../compass-ref/mai-specs/966-lesson-30-self-evolving-dashboard-skill/design \
      ../compass-ref/mai-specs/966-lesson-30-self-evolving-dashboard-skill/test \
      mai-specs/966-lesson-30-self-evolving-dashboard-skill/
cp ../compass-ref/mai-specs/966-lesson-30-self-evolving-dashboard-skill/review/design_review.md \
   mai-specs/966-lesson-30-self-evolving-dashboard-skill/review/
# 不要复制 review/code_review.md；将 BRIEF.md Phase 改为 dev
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（5 批）

1. **批次 1（0024 数据层与声明式 `DashboardSpec` 引擎）**：落地 `0024_dashboard_assets_and_skill_evolution.py`、结构化 `DashboardSpec` Schema 校验、双形态预计算数据存储与按日/手动刷新调度绑定。
2. **批次 2（Skill 运行时只读 `scripts/` 协同硬校验）**：支持在 Sandbox 中只读挂载当前 Skill 代次的 `scripts/`，由确定性脚本执行指标对齐、口径自检与 Spec 组装，守住 L0 内核只读边界。
3. **批次 3（工作区 `learned/` 双层隔离与四步 `Evolution Gate` 自进化）**：实现用户纠偏后异步提取工作区增量经验并写入版本化 `learned/` 层（严格与个人长期记忆解耦、绝不改写内核 `SKILL.md`，支持人工审核修订与回滚）。
4. **批次 4（契约同步与高管看板 Skill 资产）**：落地「高管经营看板与深度复盘报告构建 Skill」及确定性校验脚本，运行 `pnpm contracts`。
5. **批次 5（Web 看板 `/boards`、报告空间与进化管理 UI）**：对照 `spec/dashboard-skill-prototype.html` 与 `docs/ui-style-guide.md`，使用受控 ECharts SVG 渲染看板，支持日期/渠道筛选、每日更新开关、授权 CSV 导出与 `learned/` 历史回滚。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md 与 mai-specs/966-lesson-30-self-evolving-dashboard-skill/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、review/design_review.md、test/TEST_PLAN.md、test/EVALUATION.md），并对照 spec/dashboard-skill-prototype.html 的界面设计。
请先做现状对齐并拆出 5 个可验证实施批次供我确认；确认后调用 /my-implement-code 逐批落地并同步派生 SQL 与契约，最后调用 /my-review-code 审查。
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

启动后务必到 Web「平台管理 → PromptOps」导入最新随包文件并执行「整体发布」。

### 6.2 本课业务验收与自进化实测（E2E 参考：`apps/web/tests/e2e/dashboard-assets.spec.ts`、`dashboard-generated.spec.ts`）

1. **对话构建、脚本硬校验与发布高管看板**：在 Chat 使用高管看板 Skill 生成一份多维度经营看板，观察执行时间线中 Sandbox 调用只读 `scripts/` 完成结构与数值硬校验；在对话卡片预览无误后点击「发布」，开启每日更新并跳转到 `/boards` 独立页面。
2. **交互筛选与报告空间导出**：在 `/boards` 切换日期与渠道维度筛选预计算数据、触发手动更新；进入「报告空间」查看复盘报告与明细，验证按当前授权导出 CSV，并验证无权成员无法越权读取。
3. **跨会话零重犯（`learned/` 自进化验证）**：在对话中对看板格式或口径习惯提出明确纠正（例如“高管周报金额统一保留两位小数并按华东/华南降序排列”），等待四步 `Evolution Gate` 生成并确认工作区 `learned/` 经验版本；**新开会话**再次生成同类看板，验证无需重复嘱咐即自动遵循该规范，并测试在管理界面一键回滚该经验版本后行为恢复基线。

### 6.3 复盘对照与保存个人检查点

对比最新远端检查点 **`lesson-30-checkpoint-20261205`**（替代早期 `lesson-30-checkpoint-20261202`），重点复盘：**为什么让 LLM 输出声明式 `DashboardSpec` JSON + 沙箱脚本硬校验比直接让 LLM 手写前端代码更可靠、L0 只读内核与 L1 工作区 `learned/` 双层隔离怎样避免指令腐化和多租户污染**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 30 课脚本协同、受控文件自进化与高管看板报告"
git tag my/L30-done
```

> 恭喜！到这里你已经完整跟随并亲手复现了 Compass 从第 14 课到第 30 课的完整企业级 DataAgent 架构演进。
>
> [← 上一课：第 29 课](./lesson-29.md) · [返回总指南](../README.md)
