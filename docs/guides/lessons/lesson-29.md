# 第 29 课跟随开发指南：场景 Skill（上）渐进式加载与归因调优

> [← 上一课：第 28 课](./lesson-28.md) · [返回总指南](../README.md) · [下一课：第 30 课 →](./lesson-30.md)

| 项                | 内容                                                                                                                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 深化内置 Skill 三级渐进式加载（L1 元数据目录 → L2 正文按需挂载 → L3 附属资源/脚本只读挂载）、PromptOps / Ganesha NFSv4 不可变代次同步、四维触发（含输入框 `/` 指定与 AI 自发挂载）、多模态归因产物持久化展示、ContextOps Skill 专属观测，以及商业归因 Skill 12 题量化调优闭环 |
| **唯一 SDD 目录** | `mai-specs/967-lesson-29-skill-loader-attribution-skill`                                                                                                                                                                                                                      |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 29 课，含技术方案、SOP 调优手册、12 题实测可视化报告）                                                                                                                                                                |
| **涉及子系统**    | `apps/agent`（Skill Loader、PromptOps 不可变代次发布、ContextOps Skill 投影）、`deploy/sandbox`（`sync_local_bundles.py` 与 NFS 只读卷）、`apps/web`（`/` Skill 触发、多模态归因卡片与 ContextOps 观测）、`contracts`                                                         |
| **数据库变更**    | Web 保持 `0010_knowledge_library`；**Agent `0022 → 0023`**（`0023_skill_observability_summary.py`：ContextOps Skill 观测摘要列与索引）                                                                                                                                        |
| **前置基线**      | 连贯流：个人 `my/L28-done` ｜ **直切流：`lesson-28-checkpoint-20261129`**                                                                                                                                                                                                     |
| **参考检查点**    | **`lesson-29-checkpoint-20261205`**（已合入归因 Skill 调优、运行时与来源复核开关修复及 12 题三轮实测报告；请优先使用此版本，替代早期 `lesson-29-checkpoint-20261201`）                                                                                                        |

---

## Step 1：确定起点与代码分支

- **方式 A（连贯演进流）**：继续在个人开发分支 `my-practice`（基于 `my/L28-done`）开发。
- **方式 B（单课直切流｜基于第 28 课官方检查点起步）**：
  ```bash
  git fetch --all --tags
  git checkout -b practice/lesson-29 lesson-28-checkpoint-20261129
  pnpm install --frozen-lockfile
  pnpm setup
  mai sync
  ```

---

## Step 2：本课环境变量（`.env`）与 Skill NFS 只读卷同步

- **本课新增运行参数**（`pnpm start` 会自动注入并拉起同步进程，单独调试 Agent 时需了解）：

```dotenv
# PromptOps 发布的 Skill 不可变代次本地归档目录
COMPASS_SKILLS_BUNDLE_ROOT=work/runtime/skills-bundles

# Ganesha NFSv4 只读挂载到 Sandbox 的 Skill 卷名（pnpm start 默认设为 compass-skills-ro）
COMPASS_SANDBOX_SKILLS_VOLUME=compass-skills-ro
```

- **同步守护进程**：`pnpm start` 会自动在后台启动 `uv run --locked python deploy/sandbox/sync_local_bundles.py`，将已发布的 Skill 代次同步到 Sandbox 只读卷（若此前未初始化沙箱，请先运行 `pnpm sandbox init`）。

---

## Step 3：本课数据库结构、迁移 SQL 与前置数据

- **Web 主库（`web/main`）**：保持 `0010_knowledge_library`。
- **Agent 主库（`agent/main`：`0022 → 0023`）**：
  - 新增迁移：`0023_skill_observability_summary.py`（在 ContextOps 投影表新增 Skill 挂载/触发摘要列及索引）。
  - 派生增量 SQL：`apps/agent/db/main/sql/upgrades/0022__0023.sql`。
- **直切流（基于 `lesson-28-checkpoint-20261129`）**：若使用按 Tag 分库，在 `.env` 将库名改为 `compass_web_l29` / `compass_agent_l29` 并先跑 `pnpm db:up && pnpm db:provision -F web && pnpm db:provision -F agent && pnpm db:migrate && pnpm db:seed` 及教学/语义包。
- **实现完 `0023` 迁移后执行**：
  ```bash
  pnpm db:sql -F agent && pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  ```
- **★ 必做 PromptOps 发布**：本课随包新增商业归因核心 Skill 与目录资产，启动后必须到 Web「平台管理 → PromptOps」预览导入并执行「整体发布」，触发生成不可变 Skill 代次包。

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/967-lesson-29-skill-loader-attribution-skill/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html`、`design/SKILL_SOP_AND_TUNING.html`、`design/SKILL_BENCHMARK_REPORT.html`（三份图解建议全看，尤其调优手册极具实操价值）
3. `spec/PRD.md`（`AC-01` ～ `AC-06`）
4. `design/TECH_DESIGN.md`、`design/SKILL_SOP_AND_TUNING.md`、`design/CODE_DESIGN.md`、`review/design_review.md`

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/967-lesson-29-skill-loader-attribution-skill/review
cp ../compass-ref/mai-specs/967-lesson-29-skill-loader-attribution-skill/BRIEF.md \
   mai-specs/967-lesson-29-skill-loader-attribution-skill/
cp -R ../compass-ref/mai-specs/967-lesson-29-skill-loader-attribution-skill/spec \
      ../compass-ref/mai-specs/967-lesson-29-skill-loader-attribution-skill/design \
      mai-specs/967-lesson-29-skill-loader-attribution-skill/
cp ../compass-ref/mai-specs/967-lesson-29-skill-loader-attribution-skill/review/design_review.md \
   mai-specs/967-lesson-29-skill-loader-attribution-skill/review/
# 不要复制 IMPLEMENTATION.md 与 review/code_review.md；确保 BRIEF.md Phase 为 dev
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（4 批）

1. **批次 1（L1–L3 渐进式 Skill Loader 与不可变代次发布）**：实现首轮仅注入 L1 精简目录、四维触发（场景路由 / 租户归属 / 输入框 `/` 显式指定 / AI 自发调用加载工具）按需展开 L2 正文，落地 PromptOps 代次落盘与 `sync_local_bundles.py` 只读同步。
2. **批次 2（商业归因核心 Skill 与多模态产物闭环）**：落地归因分析 SOP（`SKILL.md` 及参考规范），打通诊断摘要 + 图表 PNG + 数据明细等多模态产物持久化。
3. **批次 3（0023 迁移、契约同步与 ContextOps Skill 观测）**：落地 `0023_skill_observability_summary.py`，运行 `pnpm contracts`，在 ContextOps 中记录与展示本轮命中的 Skill、触发来源、代次版本与耗时。
4. **批次 4（Web `/` 指定与归因产物展示 UI）**：在 Chat 输入框扩展 `/` 候选触发指定 Skill（兼容已有 `/goal`），并在消息区清晰渲染多模态归因产物与执行时间线 Skill 节点。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md 与 mai-specs/967-lesson-29-skill-loader-attribution-skill/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、design/SKILL_SOP_AND_TUNING.md、design/CODE_DESIGN.md、review/design_review.md）。
请先做现状对齐并拆出 4 个可验证实施批次供我确认；确认后调用 /my-implement-code 逐批落地并同步派生 SQL 与契约，最后调用 /my-review-code 审查。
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

启动后务必到 Web「平台管理 → PromptOps」预览导入最新随包文件并执行「整体发布」。

### 6.2 本课业务验收与 Skill 调优闭环（E2E 参考：`apps/web/tests/e2e/lesson29-skills.spec.ts`）

1. **双触发方式验证**：
   - 在 Chat 输入框键入 `/` 显式选中归因 Skill，提问如“拆解 2025 年某月华东区支付 GMV 波动的核心驱动因素”，观察执行时间线出现 Skill 挂载节点与结构化多模态归因报告/图表。
   - 新开会话不输入 `/`，直接用自然语言提出经营归因问题，验证 AI 自发按 L1 目录识别并按需挂载 L2 Skill 正文；再提一条普通闲聊或简单单指标查询，确认**不误触发**归因 Skill。
2. **ContextOps Skill 观测**：点开回答底部「上下文洞察」，核对 Skill 命中来源、代次版本号与加载 Token 开销。
3. **动手做一轮真实 Skill 调优**：对照 `design/SKILL_SOP_AND_TUNING.md` 挑 3 道典型归因题实测，记录暴露的薄弱点（如漏算同比/环比、漏做品类下钻、未附数据核对表），在 Web「PromptOps」中修订 `SKILL.md` 发布新代次，重跑同一批题目对比改进幅度。

### 6.3 复盘对照与保存个人检查点

对比最新远端检查点 **`lesson-29-checkpoint-20261205`**（替代早期 `lesson-29-checkpoint-20261201`，已含归因 Skill 调优、稳定性修复与最新 12 题三轮对比报告），重点复盘：**为什么 Skill 要按 L1–L3 渐进加载以减少系统提示词膨胀、不可变代次发布怎样避免在途 Run 读到半更新的 Skill 文件、如何量化评测一个无脚本 Skill 的调优收益**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 29 课内置 Skill 渐进式加载与归因 Skill 调优"
git tag my/L29-done
```

> [← 上一课：第 28 课](./lesson-28.md) · [返回总指南](../README.md) · [下一课：第 30 课｜脚本协同、文件自进化与高管看板 →](./lesson-30.md)
