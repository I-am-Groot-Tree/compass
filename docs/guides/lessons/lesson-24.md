# 第 24 课跟随开发指南：动态上下文选择与压缩

> [← 上一课：第 23 课](./lesson-23.md) · [返回总指南](../README.md) · [下一课：第 25 课 →](./lesson-25.md)

| 项                | 内容                                                                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 实现大工具结果落盘外置与按需回读、按当前问题动态选择相关历史轮次，以及在上下文窗口接近水位时执行结构化摘要压缩并接回最近完整轮，保证关键事实不丢、任务质量不降 |
| **唯一 SDD 目录** | `mai-specs/972-lesson-24-context-selection-compression`                                                                                                        |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 24 课）                                                                                                |
| **涉及子系统**    | `apps/agent`（上下文水位计算、大工具结果外置与回读工具、历史选择器与摘要压缩器）、`apps/web`（长对话展示与提示）                                               |
| **数据库变更**    | 本课无新表迁移（沿用 Web `0010_knowledge_library`、Agent `0018_semantic_cleanup`）                                                                             |
| **前置基线**      | 连贯流：个人 `my/L23-done` ｜ **直切流：`lesson-23-checkpoint-20261122`**                                                                                      |

---

## Step 1：确定起点与代码分支

- **方式 A（连贯演进流）**：继续在个人开发分支 `my-practice`（基于 `my/L23-done`）开发。
- **方式 B（单课直切流｜基于第 23 课官方检查点起步）**：
  ```bash
  git fetch --all --tags
  git checkout -b practice/lesson-24 lesson-23-checkpoint-20261122
  pnpm install --frozen-lockfile
  pnpm setup
  mai sync
  ```

---

## Step 2：本课环境变量（`.env`）与前置依赖

- **连贯流（从 `my/L23-done` 继续）**：本课无新增环境变量，确认根 `.env` 中以下两项保持开启且目录可写：
  ```dotenv
  COMPASS_CONTEXT_RUNTIME_ENABLED=true
  COMPASS_CONTEXT_OPTIMIZATION_ENABLED=true
  COMPASS_CONTEXT_RESULTS_ROOT=work/runtime/tool-results
  ```
- **直切流（刚从 `lesson-23-checkpoint-20261122` 切入）**：用 `diff -u .env.example .env` 核对并补齐 `COMPASS_RUNTIME_STATE_KEY`（独立 Fernet 密钥）、Redis、Scheduler、`COMPASS_WEB_AUTHZ_URL`、`COMPASS_SEMANTIC_WORKSPACES`，如尚未初始化沙箱先运行 `pnpm sandbox init`。

---

## Step 3：本课数据库结构、迁移 SQL 与前置数据

- **本课迁移变化**：Web 保持 `0010_knowledge_library`，Agent 保持 `0018_semantic_cleanup`（无新迁移）。
- **连贯流注意**：本课依赖各模型的上下文窗口上限元数据，若你在 L20 期间未补做 `976-runtime-model-metadata`（`0013_model_generation_profile.py`），请先确认模型配置具备输入/输出 Token 上限字段。
- **直切流数据库对齐（基于 `lesson-23-checkpoint-20261122`）**：
  - 如为新分库（推荐，避免与旧分支冲突），在 `.env` 将库名改为 `compass_web_l24` 与 `compass_agent_l24`（`PROVISION_DATABASE_URL` 仍指 `/compass`，`COMPASS_REDIS_URL` 可换 `/1`），然后执行：
    ```bash
    pnpm db:up
    pnpm db:provision -F web
    pnpm db:provision -F agent
    pnpm db:migrate
    pnpm db:seed
    # 新库按需导入教学账号与三版语义包：
    pnpm db:seed -F web -- --fixture teaching
    pnpm db:seed -F web -- --fixture retail-semantics
    pnpm db:seed -F web -- --fixture retail-semantics-v2
    pnpm db:seed -F web -- --fixture retail-semantics-v3
    ```
  - 首次启动后别忘到 Web「平台管理 → PromptOps」导入随包提示词并发布快照 `S001`。

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/972-lesson-24-context-selection-compression/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html`（离线图解版，重点看「大结果外置 → 历史选择 → 阈值摘要压缩」三层漏斗）
3. `spec/PRD.md`（`AC-01` ～ `AC-06`）
4. `design/TECH_DESIGN.md`、`review/design_review.md`

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/972-lesson-24-context-selection-compression/review
cp ../compass-ref/mai-specs/972-lesson-24-context-selection-compression/BRIEF.md \
   mai-specs/972-lesson-24-context-selection-compression/
cp -R ../compass-ref/mai-specs/972-lesson-24-context-selection-compression/spec \
      ../compass-ref/mai-specs/972-lesson-24-context-selection-compression/design \
      mai-specs/972-lesson-24-context-selection-compression/
cp ../compass-ref/mai-specs/972-lesson-24-context-selection-compression/review/design_review.md \
   mai-specs/972-lesson-24-context-selection-compression/review/
# 不要复制 IMPLEMENTATION.md 与 review/code_review.md；确保 BRIEF.md Phase 为 dev
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（3 批）

1. **批次 1（大工具结果外置与按需回读）**：超大工具返回写入 `COMPASS_CONTEXT_RESULTS_ROOT` 私有目录，向模型仅返回结构化预览与结果句柄，并提供按切片/关键词回读原件的工具。
2. **批次 2（按问题动态选择历史轮次）**：多轮长会话中结合当前问题与 JEV / 轻量策略筛选真正相关的历史轮次，剔除无关噪音。
3. **批次 3（高水位结构化摘要与热尾保留）**：基于模型真实上下文窗口计算预算水位，触及阈值时压缩远端历史为带关键数值/结论的结构化摘要，完整保留最近若干热尾轮次，并验证回退开关 `COMPASS_CONTEXT_OPTIMIZATION_ENABLED=false`。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md 与 mai-specs/972-lesson-24-context-selection-compression/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、review/design_review.md）。
当前分支尚未实现第 24 课。请先核对当前上下文组装与工具结果回传代码，给出 3 个分批实施计划供我确认；确认后调用 /my-implement-code 逐批落地并补齐单测，完成后调用 /my-review-code 审查。
```

---

## Step 6：启动、验收、调优与打 Tag

### 6.1 工程门禁与启动

```bash
pnpm format
pnpm check
pnpm build
pnpm start --langfuse
pnpm smoke --memory
```

### 6.2 本课业务验收与调优要点

1. **大结果外置按需回读**：让 Agent 查询一次返回上百行明细的 SQL 或大段文档，确认模型上下文中只注入精简预览与结果 ID，且在需要具体某行数据时能主动调用回读工具精准取出。
2. **长会话动态选历史与压缩保真**：在同一会话连续追问 6～8 轮不同主题的经营问题（或在测试配置中调低触发水位），验证历史选择命中相关轮次、触发摘要压缩后仍能准确复述前面几轮的关键指标金额、日期与口径，不发生数值篡改。
3. **对比优化前后 Token 消耗**：在 Langfuse 中对比开启与关闭 `COMPASS_CONTEXT_OPTIMIZATION_ENABLED` 时同题的输入 Token 增长曲线，按需微调预览阈值与压缩触发水位。

### 6.3 复盘对照与保存个人检查点

对比 `lesson-24-checkpoint-20261123`，重点复盘：**为什么先做大结果外置和历史选择、最后才触发摘要压缩，以及摘要模板怎样防止关键业务数字在压缩中失真**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 24 课动态上下文选择与压缩"
git tag my/L24-done
```

> [← 上一课：第 23 课](./lesson-23.md) · [返回总指南](../README.md) · [下一课：第 25 课｜长任务上下文治理 →](./lesson-25.md)
