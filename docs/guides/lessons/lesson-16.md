# 第 16 课跟随开发指南：受控自主执行（Plan-and-Execute）

> [← 上一课：第 15 课](./lesson-15.md) · [返回总指南](../README.md) · [下一课：第 17 课 →](./lesson-17.md)

| 项                | 内容                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 在同一 ReAct 循环中引入 Todo 驱动的 Plan-and-Execute、通用 `database_query` 探查与受控 SQL、以及轮次 / 时限 / Token / 费用执行预算与前端 Todo 浮条 |
| **唯一 SDD 目录** | `mai-specs/988-lesson-16-controlled-autonomy`                                                                                                      |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 16 课）                                                                                    |
| **课堂运行文档**  | [docs/lesson-16-controlled-autonomy.md](../../lesson-16-controlled-autonomy.md)                                                                    |
| **涉及子系统**    | `apps/agent`（Run 规划控制、Todo 工具、通用 SQL 工具、预算账本）、`apps/web`（Chat 约束输入与输入框上方 Todo 浮条）                                |
| **数据库变更**    | 本课无新增表迁移（沿用 Web `0003`、Agent `0005`/`0006`）                                                                                           |
| **前置基线**      | 个人 `my/L15-done`（需已具备第 15 课 ReAct 执行内核与受管只读数据连接）                                                                            |

---

## Step 1：确认起点与代码分支

```bash
# 在个人开发分支确认 L15 已提交并打标签
git status -sb
git tag -l "my/L*"
```

> 远端仓库 L16 无独立 Tag，需要对照代码时可查看 `../compass-ref` 中对应的预算、Todo 与 `database_query` 模块。

---

## Step 2：本课环境变量（`.env`）与外部依赖

- **外部依赖**：无新增容器或第三方服务。
- **本课新增 `.env` 变量**（普通 Todo 计划、`maxSteps` 轮次和 `timeoutSeconds` 时限默认生效；如需演示**按费率档案的 Token 与费用硬上限**，在根 `.env` 追加以下 4 项）：

```dotenv
# 设为 true 开启按模型费率档案核验的硬预算（普通开发联调可先保持 false）
COMPASS_CONTROLLED_AUTONOMY_ENABLED=false

# 登记实际使用的 Flash 和主生成模型计费上界（JSON 数组，字段说明见 docs/lesson-16-controlled-autonomy.md）
# 字段：provider_id, binding_version, sdk_model, api_base, input_tokens, output_tokens, input_microusd, output_microusd
COMPASS_AUTONOMY_MODEL_PROFILES=[]

# 单 Run 默认 Token 与费用（微美元）硬预算上限
COMPASS_AUTONOMY_TOKEN_BUDGET=10000000
COMPASS_AUTONOMY_COST_BUDGET_MICROUSD=10000000
```

> 提醒：修改模型绑定版本后，若开启了 `COMPASS_CONTROLLED_AUTONOMY_ENABLED=true`，须同步核对 `COMPASS_AUTONOMY_MODEL_PROFILES` 中的 `binding_version`，否则会在出站前被预算守卫拦截。

---

## Step 3：本课数据库结构与迁移 SQL

- **Web 主库（`web/main`）**：无新增迁移（保持 `0003`）。
- **Agent 主库（`agent/main`）**：本课本身无新增迁移（若第 15 课尚未补做 `982-managed-data-connections` 的 `0006_data_connections`，建议在本课开始前顺手补齐并执行 `pnpm db:migrate -F agent`，让 `database_query` 可按 `connectionId` 列出并查询受管连接）。

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/988-lesson-16-controlled-autonomy/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html`（离线图解版）
3. `spec/PRD.md`（`AC-01` ～ `AC-11`）
4. `design/TECH_DESIGN.md`、`design/CODE_DESIGN.md`、`review/design_review.md`
5. 搭配阅读 [docs/lesson-16-controlled-autonomy.md](../../lesson-16-controlled-autonomy.md) 了解页面交互与预算字段细节。

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/988-lesson-16-controlled-autonomy/review
cp ../compass-ref/mai-specs/988-lesson-16-controlled-autonomy/BRIEF.md \
   mai-specs/988-lesson-16-controlled-autonomy/
cp -R ../compass-ref/mai-specs/988-lesson-16-controlled-autonomy/spec \
      ../compass-ref/mai-specs/988-lesson-16-controlled-autonomy/design \
      mai-specs/988-lesson-16-controlled-autonomy/
cp ../compass-ref/mai-specs/988-lesson-16-controlled-autonomy/review/design_review.md \
   mai-specs/988-lesson-16-controlled-autonomy/review/
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（4 批）

1. **批次 1（Todo 状态与工具）**：在 Agent 实现 `todo_write` 计划工具、状态推进校验及 SSE 进度事件。
2. **批次 2（通用受限 `database_query`）**：支持列连接、列 schema/表/字段注释、受限单条 `SELECT`（含 CTE/JOIN/窗口/LIMIT）与行数/体积/超时边界。
3. **批次 3（执行预算与停止守卫）**：接入 `maxSteps`、`timeoutSeconds`、最大工具派发数，以及可选的 Token / 微美元费用预算预留与结算。
4. **批次 4（Web 约束面板与 Todo 浮条）**：运行 `pnpm contracts` 同步契约，在 Chat 输入框上方实现可折叠 Todo 浮条、约束开关与键盘可访问性（遵守 `docs/ui-style-guide.md`）。

### 可直接复制的启动 Prompt（路径 B）

```text
请阅读根 AGENTS.md、docs/ui-style-guide.md、docs/lesson-16-controlled-autonomy.md 与 mai-specs/988-lesson-16-controlled-autonomy/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、review/design_review.md）。
当前工作区已完成第 15 课，尚未实现第 16 课。请先做现状对齐并拆出 4 个可验证实施批次供我确认；确认后使用 /my-implement-code 逐批落地，改完契约运行 pnpm contracts && pnpm contracts:check，完成后调用 /my-review-code 审查。
```

---

## Step 6：启动、验收、调优与打 Tag

### 6.1 工程门禁与启动

```bash
pnpm contracts
pnpm contracts:check
pnpm format
pnpm check
pnpm build
pnpm dev
```

### 6.2 本课业务验收要点

1. **先列计划**：在 Chat 勾选/触发先列计划，发送复杂经营分析题，观察模型先调用 `todo_write` 登记步骤，输入框上方浮动条实时更新环形进度与当前步名，悬停或点击可展开完整清单。
2. **临时 SQL 探查**：依次提问「当前有哪些可查的数据表」「查看 `core.spu`（或 `retail_course.spu`）的字段」「按渠道统计某月订单数」，验证 `database_query` 自动先查结构再执行受限 `SELECT`。
3. **预算硬停止（反例）**：把最大轮次设为 `2` 轮发送多步问题，确认 Run 在 2 轮后干净停止并返回明确停止原因；测试发送 `DELETE` / `DROP` 等写 SQL 确认被严格拦截。

### 6.3 复盘对照与保存个人检查点

对比 `../compass-ref`，重点复盘：**为什么不把 Planner 拆成死板独立阶段而放在同一 ReAct 循环内用 Todo 驱动、预算预留怎样处理未知 Token 回执、受限 SQL 如何防越权和防大结果撑爆内存**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 16 课受控自主执行、Todo 与预算控制"
git tag my/L16-done
```

> [← 上一课：第 15 课](./lesson-15.md) · [返回总指南](../README.md) · [下一课：第 17 课｜混合编排 →](./lesson-17.md)
