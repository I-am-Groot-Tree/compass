# 第 17 课跟随开发指南：混合编排（Workflow + Agent）

> [← 上一课：第 16 课](./lesson-16.md) · [返回总指南](../README.md) · [下一课：第 18 课 →](./lesson-18.md)

| 项                | 内容                                                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 交付 QuickJS Workflow Runner、动态工作流生成/试跑/保存/换参复用为个人工具、独立 SubAgent 调度与 Web Workflow 管理页                           |
| **唯一 SDD 目录** | `mai-specs/987-lesson-17-hybrid-workflow`（**合并参考** `mai-specs/977-dynamic-workflow-subagent`）                                           |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 17 课）                                                                               |
| **涉及子系统**    | `apps/agent`（`workflow-runner`、`workflows/`、SubAgent 调度、工作流资产表）、`apps/web`（Chat 保存确认卡与 Workflow 管理页）、`contracts`    |
| **数据库变更**    | Web 保持 `0003`；Agent `0006 → 0007`（`0007_workflow_assets`，若同步合并 `977` 另含 `0012_dynamic_workflow`、`0014_workflow_asset_deletion`） |
| **前置基线**      | 个人 `my/L16-done`（参考历史提交：`b7d0358`）                                                                                                 |

---

## Step 1：确认起点与代码分支

```bash
git status -sb
git tag -l "my/L*"
```

> 远端仓库 L17 无独立 Tag，可参考 `origin/main` 的历史提交 `b7d0358`（`feat: 17课完成备份`）及 `../compass-ref/apps/agent/workflow-runner/`。

---

## Step 2：本课环境变量（`.env`）与外部依赖

- **环境变量**：本课无新增必填 `.env` 变量，沿用上一课 `.env`。
- **新增子依赖（QuickJS Workflow Runner）**：本课会新增 `apps/agent/workflow-runner`（Node / QuickJS 脚本执行进程）。搭建完该目录后，根 `package.json` 的 `setup` 脚本需同步包含：
  ```bash
  npm ci --prefix apps/agent/workflow-runner --ignore-scripts
  ```
  之后统一通过 `pnpm setup` 即可一次安装前端、Python 与 Workflow Runner 全部依赖。

---

## Step 3：本课数据库结构与迁移 SQL

- **Web 主库（`web/main`）**：无新增迁移（保持 `0003`）。
- **Agent 主库（`agent/main`）**：
  - 核心迁移：`0007_workflow_assets.py`（版本化保存动态 Workflow 脚本资产与来源元数据）。
  - 如同期合并 `977-dynamic-workflow-subagent` 的工具契约与软删除能力，可一并引入 `0012_dynamic_workflow.py`（不可变工具参数契约）与 `0014_workflow_asset_deletion.py`（软删除保留历史引用）。
- 新增迁移后务必执行：
  ```bash
  pnpm db:sql -F agent
  pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  ```

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

1. `../compass-ref/mai-specs/987-lesson-17-hybrid-workflow/`：`BRIEF.md`、`design/TECH_DESIGN.html`、`spec/PRD.md`、`design/TECH_DESIGN.md`、`design/CODE_DESIGN.md`。
2. `../compass-ref/mai-specs/977-dynamic-workflow-subagent/`：`BRIEF.md`、`spec/PRD.md`、`design/TECH_DESIGN.html`、`design/TECH_DESIGN.md`（补充了“自主探索 → 生成 DSL → 保存为个人工具 → 换参自主复用”的完整动态闭环，建议与 `987` 一起看）。

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/987-lesson-17-hybrid-workflow
cp ../compass-ref/mai-specs/987-lesson-17-hybrid-workflow/BRIEF.md \
   mai-specs/987-lesson-17-hybrid-workflow/
cp -R ../compass-ref/mai-specs/987-lesson-17-hybrid-workflow/spec \
      ../compass-ref/mai-specs/987-lesson-17-hybrid-workflow/design \
      mai-specs/987-lesson-17-hybrid-workflow/

# 同步参考 977 动态工作流补充规格
mkdir -p mai-specs/977-dynamic-workflow-subagent
cp ../compass-ref/mai-specs/977-dynamic-workflow-subagent/BRIEF.md \
   mai-specs/977-dynamic-workflow-subagent/
cp -R ../compass-ref/mai-specs/977-dynamic-workflow-subagent/spec \
      ../compass-ref/mai-specs/977-dynamic-workflow-subagent/design \
      mai-specs/977-dynamic-workflow-subagent/
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（4 批）

1. **批次 1（QuickJS Runner 与宿主桥接）**：搭建 `apps/agent/workflow-runner`，实现无网络/无文件系统隔离的确定性 JS 编排执行与宿主工具调用桥。
2. **批次 2（独立 SubAgent 与动态工作流持久化）**：实现子 Agent 独立上下文执行、Workflow 资产表迁移（`0007`）与按用户/工作区加载为模型可用工具。
3. **批次 3（保存邀请与契约同步）**：实现试跑后产出工作流保存邀请卡（脚本预览、参数契约、确认保存与去重），运行 `pnpm contracts`。
4. **批次 4（Web Workflow 管理页与 Chat 联调）**：落地 Workflow 列表、改名、启停、导出脚本与确认删除弹窗。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md，以及 mai-specs/987-lesson-17-hybrid-workflow/ 和 mai-specs/977-dynamic-workflow-subagent/ 的 BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md。
请对比当前工作区代码，提出 4 个分批实施计划供我确认；确认后调用 /my-implement-code 逐批实现，同步生成派生 SQL 与前后端契约，完成后调用 /my-review-code 审查。
```

---

## Step 6：启动、验收、调优与打 Tag

### 6.1 工程门禁与启动

```bash
pnpm setup
pnpm contracts
pnpm contracts:check
pnpm db:migrate -F agent
pnpm format
pnpm check
pnpm build
pnpm dev
```

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/hybrid-workflow.spec.ts`）

1. **动态生成并试跑工作流**：在 Chat 要求 Agent 针对一个可复用经营分析流程（如按区域与时间段做多步对比）编写并试跑 Workflow，观察时间线中 Workflow 节点与独立 SubAgent 调用。
2. **确认保存并换参复用**：在保存邀请卡确认保存为个人工作流；新开会话换一组日期/区域参数提问，确认模型能自主选中并复用刚才保存的 Workflow 工具。
3. **管理页操作与安全反例**：在 Web「Workflow」页验证改名、停用（停用后新会话不再装载）、导出脚本和确认删除；尝试在脚本中访问本地文件或外部网络确认被 QuickJS 沙箱拒绝。

### 6.3 复盘对照与保存个人检查点

对照 `../compass-ref/apps/agent/src/compass_agent/workflows/`，重点思考：**什么时候该让模型自主 ReAct、什么时候该沉淀成确定性 Workflow、为什么子 Agent 需要独立消息上下文**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 17 课混合编排、动态工作流与 SubAgent"
git tag my/L17-done
```

> [← 上一课：第 16 课](./lesson-16.md) · [返回总指南](../README.md) · [下一课：第 18 课｜统一工具与 Sandbox →](./lesson-18.md)
