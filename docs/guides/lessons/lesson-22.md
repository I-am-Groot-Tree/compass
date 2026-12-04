# 第 22 课跟随开发指南：企业经营语义治理

> [← 上一课：第 21 课](./lesson-21.md) · [返回总指南](../README.md) · [下一课：第 23 课 →](./lesson-23.md)

| 项                | 内容                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 在 Web 建立经营实体、术语、指标口径管理与双人审批发布流程，在 Agent 经内部 HTTP 读取固定语义发布清单，实现 Chat 同名指标澄清、按部门默认口径受控取数与开放分析保存私有草稿 |
| **唯一 SDD 目录** | `mai-specs/974-lesson-22-enterprise-semantic-governance`                                                                                                                   |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 22 课，含主方案与零售语义资产详解）                                                                                |
| **涉及子系统**    | `apps/web`（语义资产库、双人审批、发布清单、`web/main` 迁移与教学包）、`apps/agent`（`semantic/` 解析与 `query_metric`）、`contracts`                                      |
| **数据库变更**    | **Web `0003 → 0008`**（`0004_semantic_content` ～ `0008_semantic_asset_grants`）；**Agent `0016 → 0018`**（`0017_semantic_runtime`、`0018_semantic_cleanup`）              |
| **前置基线**      | 个人 `my/L21-done`（需已具备 PromptOps `S001` 与受管零售数据连接）                                                                                                         |

---

## Step 1：确认起点与代码分支

```bash
git status -sb
git tag -l "my/L*"
```

> 远端仓库 L22 无独立 Tag，需要对照最终形态可查看 `../compass-ref` 或第 23 课远端检查点 `lesson-23-checkpoint-20261122`。

---

## Step 2：本课环境变量（`.env`）与外部依赖

- **外部依赖**：无新增 Docker 容器。
- **本课新增 `.env` 变量**：

```dotenv
# 启用已发布经营语义 Registry 的工作区 UUID 白名单（多个用英文逗号分隔）
# 若使用 teaching 教学包，远山零售「经营总部」工作区 UUID 为 99500000-0000-4000-8000-000000000020
COMPASS_SEMANTIC_WORKSPACES=99500000-0000-4000-8000-000000000020

# 可选：本地已审批指标字典文件或含 current.json 的目录
COMPASS_METRIC_DICTIONARY_PATH=
```

> 务必填写 `COMPASS_SEMANTIC_WORKSPACES`，留空时 Chat 不会把已发布语义摘要装入 Context Runtime。

---

## Step 3：本课数据库结构、迁移 SQL 与零售语义教学包

本课同时涉及 **Web 主库**与 **Agent 主库**结构升级（严格遵守数据所有权：语义定义、审批与发布归 `web/main`，单次 Run 固定的语义清单快照与私有回执归 `agent/main`）：

- **Web 主库（`web/main`：`0003 → 0008`）**：
  - `0004_semantic_content.sql`（`semantic_source`、`semantic_scopes`、`semantic_assets`、`semantic_versions`、`semantic_aliases`、`semantic_relations`、`execution_bindings`、`semantic_policy`）
  - `0005_semantic_governance.sql`（`semantic_scope_memberships`、`semantic_scope_grants`、`semantic_reviews`、`semantic_release`、`semantic_release_head` 等）
  - `0006_semantic_search.sql`、`0007_semantic_cleanup.sql`、`0008_semantic_asset_grants.sql`
- **Agent 主库（`agent/main`：`0016 → 0018`）**：
  - `0017_semantic_runtime.py`、`0018_semantic_cleanup.py`（Run 语义快照与 `semantic_metric_offer`）
- **迁移校验与零售语义教学包三步完整安装**（在实现完 Web/Agent 迁移后按序执行）：

```bash
# 1. 生成并校验 Web / Agent 派生 SQL，再执行双库迁移
pnpm db:sql -F web && pnpm db:sql:check -F web
pnpm db:sql -F agent && pnpm db:sql:check -F agent
pnpm db:migrate

# 2. 确保已导入 teaching 基础教学身份（已有可安全重复执行）
pnpm db:seed -F web -- --fixture teaching

# 3. 按序安装零售经营语义教学包 v1 → v2 → v3（重复执行安全返回 already_installed）
pnpm db:seed -F web -- --fixture retail-semantics
pnpm db:seed -F web -- --fixture retail-semantics-v2
pnpm db:seed -F web -- --fixture retail-semantics-v3
```

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/974-lesson-22-enterprise-semantic-governance/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html` 与 `design/RETAIL_SEMANTIC_ASSETS.html`（双图解必看）
3. `spec/PRD.md`（16 项 AC）、`spec/SEMANTIC_CONTENT_PRD.md`、`spec/METRIC_WORKSPACE.html`（界面交互原型）
4. `design/TECH_DESIGN.md`、`design/RETAIL_SEMANTIC_ASSETS.md`、`review/design_review.md`、`test/TEST_PLAN.md`

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/974-lesson-22-enterprise-semantic-governance/review
cp ../compass-ref/mai-specs/974-lesson-22-enterprise-semantic-governance/BRIEF.md \
   mai-specs/974-lesson-22-enterprise-semantic-governance/
cp -R ../compass-ref/mai-specs/974-lesson-22-enterprise-semantic-governance/spec \
      ../compass-ref/mai-specs/974-lesson-22-enterprise-semantic-governance/design \
      ../compass-ref/mai-specs/974-lesson-22-enterprise-semantic-governance/test \
      mai-specs/974-lesson-22-enterprise-semantic-governance/
cp ../compass-ref/mai-specs/974-lesson-22-enterprise-semantic-governance/review/design_review.md \
   mai-specs/974-lesson-22-enterprise-semantic-governance/review/
# 注意：不要复制老师的 IMPLEMENTATION.md 和 review/code_review.md；将 BRIEF.md 的 Phase 改为 dev
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（5 批）

1. **批次 1（Web 语义数据层与教学包）**：落地 `web/main` `0004`～`0008` 迁移、派生 SQL 与 `retail-semantics` 教学包导入脚本。
2. **批次 2（Web 治理与双人审批发布台）**：实现实体/术语/指标口径 CRUD、部门默认项配置、执行绑定双人审批与发布清单生成及内部读取接口。
3. **批次 3（Agent 语义运行时与工具）**：落地 `agent/main` `0017`～`0018` 迁移、`resolve_semantics` 与 `query_metric` 工具（使用当前用户获准的只读连接执行，并支持开放分析保存私有草稿）。
4. **批次 4（契约同步与 Chat 指标卡片 UI）**：运行 `pnpm contracts`，落地同名指标单选澄清卡（含「都不合适，我来补充算法」）与多选保存草稿卡。
5. **批次 5（全链路权限复核）**：核验恢复、交付和回看时均重新复核当前成员口径授权。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md 与 mai-specs/974-lesson-22-enterprise-semantic-governance/（BRIEF.md、spec/PRD.md、spec/SEMANTIC_CONTENT_PRD.md、design/TECH_DESIGN.md、design/RETAIL_SEMANTIC_ASSETS.md、review/design_review.md、test/TEST_PLAN.md）。
注意严格遵守跨 app 数据归属：语义资产与审批发布归 apps/web，Run 快照归 apps/agent，两者仅通过内部 HTTP 通信。请先给出 5 个分批实施计划供我确认，确认后调用 /my-implement-code 逐批落地并同步 SQL 与契约，最后调用 /my-review-code 审查。
```

---

## Step 6：启动、验收、调优与打 Tag

### 6.1 工程门禁与启动

```bash
pnpm contracts
pnpm contracts:check
pnpm db:migrate
pnpm format
pnpm check
pnpm build

pnpm start
pnpm smoke --memory
```

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/semantics-governance.spec.ts`、`semantics-chat.spec.ts`）

1. **同一句“销售额”，不同部门自动采用不同口径（见 `docs/lesson-21-context-runtime.md` 第一题）**：用销售部与财务部两个身份分别发送同一提问，确认销售部自动解析为「支付 GMV（`sales.paid_gmv`）」，财务部自动解析为「确认收入（`finance.recognized_revenue`）」，且 `query_metric` 按各自口径返回真实数据。
2. **同名指标歧义澄清**：用未配置部门默认项的身份提问“销售额”，确认弹出单选澄清卡（含自定义补充算法），选择后在原轮次继续完成取数。
3. **双人审批与草稿沉淀**：在 Web 提交执行绑定变更，验证提交人不能自批、由第二审批人批准并发布后生效；在 Chat 中将确认过的开放分析计算逻辑保存为个人指标草稿。

### 6.3 复盘对照与保存个人检查点

对照 `../compass-ref`，重点复盘：**为什么语义治理放在 Web 而查询执行在 Agent、Run 受理时如何钉死语义发布清单防止中途漂移、执行绑定为什么要双人审批**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 22 课企业经营语义治理与受控指标查询"
git tag my/L22-done
```

> [← 上一课：第 21 课](./lesson-21.md) · [返回总指南](../README.md) · [下一课：第 23 课｜Agentic Search 与企业知识库 →](./lesson-23.md)
