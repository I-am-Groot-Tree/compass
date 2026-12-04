# 第 21 课跟随开发指南：系统提示词与 Context Runtime / PromptOps

> [← 上一课：第 20 课](./lesson-20.md) · [返回总指南](../README.md) · [下一课：第 22 课 →](./lesson-22.md)

| 项                | 内容                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 建立 Context Runtime（按租户、部门、任务与场景动态装配提示词、工具和 Skill）与 Web 平台「PromptOps」（随包资产导入、草稿编辑、单文件发布与整体不可变快照 `S001`） |
| **唯一 SDD 目录** | `mai-specs/975-lesson-21-context-runtime-promptops`                                                                                                               |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 21 课，含 Context Runtime 与 PromptOps 两份图解方案）                                                     |
| **课堂运行文档**  | [docs/lesson-21-context-runtime.md](../../lesson-21-context-runtime.md) · [提示词格式约定](../../prompt-format.md)                                                |
| **涉及子系统**    | `apps/agent`（`context_runtime/`、`promptops/`、随包提示词目录）、`apps/web`（平台管理 PromptOps 页面与 BFF）、`contracts`                                        |
| **数据库变更**    | Web 保持 `0003`；Agent `0015 → 0016`（`0016_prompt_context.py`：提示词草稿、不可变正文版本、清单、快照与活动指针）                                                |
| **前置基线**      | 个人 `my/L20-done`（参考历史提交：`c254c17`）                                                                                                                     |

---

## Step 1：确认起点与代码分支

```bash
git status -sb
git tag -l "my/L*"
```

> 远端仓库 L21 无独立 Tag，可参考 `origin/main` 历史提交 `c254c17`（`feat: 优化21课的技术方案文档,修复21课内容对应的bug`）与 `../compass-ref` 对应模块。

---

## Step 2：本课环境变量（`.env`）与外部依赖

- **外部依赖**：无新增 Docker 容器，沿用 PostgreSQL + Redis + Sandbox。
- **本课新增 `.env` 变量**：

```dotenv
# 开启 Context Runtime 按已发布清单组装运行上下文
COMPASS_CONTEXT_RUNTIME_ENABLED=true

# 开启上下文优化能力开关（第 24 课进一步深化）
COMPASS_CONTEXT_OPTIMIZATION_ENABLED=true

# 多副本共享的工具结果落盘私有目录（多机部署须配置共享绝对路径）
COMPASS_CONTEXT_RESULTS_ROOT=work/runtime/tool-results

# 按租户 / 工作区覆盖上下文装配规则的 JSON 数组（默认空数组）
COMPASS_CONTEXT_SCOPE_PROFILES=[]
```

---

## Step 3：本课数据库结构、迁移 SQL 与首次必做发布

- **Web 主库（`web/main`）**：无新增迁移（保持 `0003`）。
- **Agent 主库（`agent/main`）**：
  - 新增迁移：`0016_prompt_context.py`（独占提示词草稿、不可变正文版本、版本清单、快照、发布回执和活动指针；迁移会自动清空旧执行策略指纹，由新版消费者启动时重新登记）。
  - 执行校验与迁移：
    ```bash
    pnpm db:sql -F agent
    pnpm db:sql:check -F agent
    pnpm db:migrate -F agent
    ```
- **★ 首次启动后必做业务动作（漏做会导致受管分析任务被拒绝）**：
  1. 以平台管理员登录 <http://127.0.0.1:8100/login>。
  2. 进入「**平台管理 → PromptOps**」。
  3. 点击「**预览并导入随包文件**」，再执行「**整体发布**」。
  4. 确认生成首个生效快照 **`S001`** 后，再前往分析 Chat 提交任务。

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/975-lesson-21-context-runtime-promptops/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html` 与 `design/PROMPTOPS_TECH_DESIGN.html`（双图解必看）
3. `spec/PRD.md`、`spec/PROMPTOPS_PRD.md`、`spec/SCENARIO_REQUIREMENTS.md`
4. `design/TECH_DESIGN.md`、`design/PROMPTOPS_TECH_DESIGN.md`、`design/ASSET_MODEL_UPDATE.md`、`design/CODE_DESIGN.md`
5. `review/design_review.md`、`test/VERIFICATION.md`、`test/ASSET_MODEL_VERIFICATION.md`
6. [docs/lesson-21-context-runtime.md](../../lesson-21-context-runtime.md) 与 [docs/prompt-format.md](../../prompt-format.md)

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/975-lesson-21-context-runtime-promptops/review
cp ../compass-ref/mai-specs/975-lesson-21-context-runtime-promptops/BRIEF.md \
   mai-specs/975-lesson-21-context-runtime-promptops/
cp -R ../compass-ref/mai-specs/975-lesson-21-context-runtime-promptops/spec \
      ../compass-ref/mai-specs/975-lesson-21-context-runtime-promptops/design \
      ../compass-ref/mai-specs/975-lesson-21-context-runtime-promptops/test \
      mai-specs/975-lesson-21-context-runtime-promptops/
cp ../compass-ref/mai-specs/975-lesson-21-context-runtime-promptops/review/design_review.md \
   mai-specs/975-lesson-21-context-runtime-promptops/review/
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（4 批）

1. **批次 1（PromptOps 数据模型与 0016 迁移）**：落地 `0016_prompt_context.py`、随包提示词解析器、草稿保存、单文件发布与整体快照发布（`S001`）。
2. **批次 2（Context Runtime 动态装配引擎）**：实现按任务类型（经营问答 / 数据分析 / 看板 / 报告）、租户工作区与场景拼装固定快照清单，在 Run 受理时锁定生效快照。
3. **批次 3（契约同步与 Web PromptOps 管理台）**：运行 `pnpm contracts`，落地 Web 左侧目录树、Markdown/JSON 编辑器、随包导入预览、差异对比与发布按钮。
4. **批次 4（Chat 四类交付物集成与观测埋点）**：打通看板 JSON、Markdown 报告、引用来源与 `context.assemble` OTel Span。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/prompt-format.md、docs/ui-style-guide.md 与 mai-specs/975-lesson-21-context-runtime-promptops/（BRIEF.md、spec/PRD.md、spec/PROMPTOPS_PRD.md、design/TECH_DESIGN.md、design/PROMPTOPS_TECH_DESIGN.md、review/design_review.md）。
请对比当前工作区代码给出 4 个分批实施计划供我确认；确认后调用 /my-implement-code 逐批落地并跑通测试、派生 SQL 和 pnpm contracts，最后调用 /my-review-code 审查。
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

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/promptops.spec.ts`、`context-delivery.spec.ts`）

1. **首次导入与快照 `S001`**：在「平台管理 → PromptOps」预览导入随包提示词并执行「整体发布」，核对生成 `S001` 且旧 Run 不受新发布影响。
2. **同一问题改提示词版本验证（见 `docs/lesson-21-context-runtime.md` 第二题）**：保持身份、问题和业务事实完全不变，仅在 PromptOps 修改某条处理规则提示词并发布新版本，再次发送同一问题，确认新会话严格按新版规则输出，并在 Langfuse 的 `context.assemble` Span 中可查到对应快照版本号。
3. **权限与格式反例**：普通非平台管理员访问 PromptOps 被拒；提交非法 Frontmatter / JSON 格式的提示词草稿被服务端校验拦截。

### 6.3 复盘对照与保存个人检查点

对照 `../compass-ref/apps/agent/src/compass_agent/context_runtime/` 与 `promptops/`，重点复盘：**为什么 Run 受理时必须钉死当时的快照版本而不读活动指针、如何把通用模板与场景碎片解耦组合、提示词变更怎样做到可审计可回滚**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 21 课 Context Runtime 与 PromptOps"
git tag my/L21-done
```

> [← 上一课：第 20 课](./lesson-20.md) · [返回总指南](../README.md) · [下一课：第 22 课｜企业经营语义治理 →](./lesson-22.md)
