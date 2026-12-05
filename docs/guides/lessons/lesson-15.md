# 第 15 课跟随开发指南：搭建 Agent 执行内核

> [← 返回总指南](../README.md) · [前置：第 14 课前环境搭建](../pre-lesson-14-setup.md) · [下一课：第 16 课 →](./lesson-16.md)

| 项                | 内容                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **本课目标**      | 将分析 Chat 接入单 Agent 同步 ReAct 执行内核，实现多轮真实 Retail 只读查询、SSE 进度流、CSV 产物输出与按 Run ID 在途终止       |
| **唯一 SDD 目录** | `mai-specs/989-lesson-15-agent-execution-kernel`（建议顺带了解 `982-managed-data-connections`）                                |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 15 课）                                                                |
| **课堂运行文档**  | [docs/lesson-15-agent-run.md](../../lesson-15-agent-run.md) · [ADR 0002](../../adr/0002-agent-execution-kernel.md)             |
| **涉及子系统**    | `apps/agent`（执行内核、Retail 只读查询、产物与终止）、`apps/web`（BFF 与分析 Chat）、`contracts`（`compass.run` v1 流式协议） |
| **数据库变更**    | Web 保持 `0003`；Agent `0004 → 0005`（`retail_connection`），若合并 `982` 升至 `0006`（`data_connection`）                     |
| **前置基线**      | `compass/L14-complete`（个人起点标签 `my/L14-baseline`）                                                                       |

---

## Step 1：确认起点与代码分支

确认你已完成 [第 14 课前完整环境搭建](../pre-lesson-14-setup.md)，并且当前位于基于 `compass/L14-complete` 切出的个人开发分支：

```bash
# 确认当前分支与工作区干净
git status -sb
git branch --show-current

# 若尚未基于 L14 创建个人练习分支：
# git checkout -b my-practice compass/L14-complete
# 若尚未挂载 origin/main 只读参考目录：
# git worktree add --detach ../compass-ref origin/main
```

> 远端仓库 L15 无独立 Tag，参考实现可查阅 `origin/main` 历史提交 `9b62205` 或 `../compass-ref` 对应模块。

---

## Step 2：本课环境变量（`.env`）与前置依赖

### 2.1 本课新增 `.env` 变量

在根 `.env` 中补充以下配置（保留 L14 已配置好的基础连接、服务令牌与加密密钥）：

```dotenv
# 允许 Retail 查询连接的精确 PostgreSQL 主机与端口白名单
COMPASS_RETAIL_ALLOWED_ENDPOINTS=127.0.0.1:55432,localhost:55432,postgres:5432

# 若同期实现 982（多数据连接管理），追加通用 PostgreSQL/MySQL 白名单
COMPASS_DATA_ALLOWED_ENDPOINTS=127.0.0.1:5432,localhost:5432,127.0.0.1:3306,localhost:3306,mysql:3306

# 可选：发布本地受限 Retail 库时使用的独立管理连接（供 pnpm data:seed publish 使用）
COMPASS_RETAIL_ADMIN_URL=postgresql://compass:compass_local_only@127.0.0.1:55432/postgres

# 可选：若通过 pnpm db:seed -F agent 自动导入默认 Retail 连接，需成对配置以下两项
# （tenantId / workspaceId 必须与 Web 当前工作区 UUID 一致，release / contentHash / role 来自下方 2.2 的发布产物）
# COMPASS_RETAIL_RUN_SCOPE={"tenantId":"<Web租户UUID>","workspaceId":"<Web工作区UUID>","release":"diagnostic-v3-20261019","contentHash":"<active.json中的64位content_hash>","role":"<candidates中accounts.a_east.role>","retailTenantId":101,"schema":"core"}
# COMPASS_RETAIL_RUN_READONLY_DSN=postgresql://<a_east角色名>:<a_east密码>@127.0.0.1:55432/<active.json中的database>
```

### 2.2 准备受限 Retail 发布库与前置模型

1. 在 Web `/platform/models` 确认已启用至少 1 个**支持 Tool Calling** 的主生成模型（详见 [模型接入指南](../model-providers.md)）。
2. **区分两类 Retail 数据库**：
   - 第 14 课前指南 4.3 导入的 `compass_retail`（来自 Git LFS `data/retail/compass-retail.sql.gz`）是扁平 `retail_course` 单文件库，用于 DBeaver 浏览和普通 SQL 练习，**不包含 `core` schema、强制 RLS 和 `*_a_east` 受限只读角色**。
   - 第 15 课的 Agent 运行时受限查询需要带 `core` schema、RLS 与 `*_a_east` 角色的独立发布库。直接使用仓库内置的 `pnpm data:seed`（`compass-retail-3`）在本机发布即可，**不需要**寻找早期历史记录中提过的 `retail-dev-20261022b`（`compass-retail-1`）旧包：
     ```bash
     # 确保根 .env 已配置 COMPASS_RETAIL_ADMIN_URL 且 pnpm db:up 已就绪
     cp deploy/retail-local.example.json work/data-seed/local-config.json

     # 推荐直接生成 diagnostic-v3-20261019（11 万单，后续第 22–30 课通用）；
     # 若只想快速验证第 15 课，可用 --profile dev --release retail-dev-local（1 万单）
     pnpm data:seed generate --profile diagnostic --seed 20261019 \
       --output work/data-seed/diagnostic-full --release diagnostic-v3-20261019

     pnpm data:seed validate work/data-seed/diagnostic-full

     pnpm data:seed publish work/data-seed/diagnostic-full \
       --config work/data-seed/local-config.json --state work/data-seed/local-state
     ```
   - 发布完成后，从 `work/data-seed/local-state/active.json` 读取 `release_id`、`content_hash` 和新库名 `sources[0].database`，从 `work/data-seed/local-state/candidates/<database>.json` 读取 `accounts.a_east.role` 与密码，填入 2.1 的 `COMPASS_RETAIL_RUN_SCOPE` / `COMPASS_RETAIL_RUN_READONLY_DSN`（若同步实现 `982`，也可在 Web「数据与语义 → 数据连接」页面直接配置并测试连接）。
   - **实现注意**：参照 `main` 分支 `apps/agent/src/compass_agent/settings.py`，`RetailRunScopeConfig` 的 `release` 应校验为通用非空字符串，`contentHash` 校验为通用 64 位 SHA-256，保留 `*_a_east` 角色、`schema="core"`、只读事务与 RLS 校验，不要硬编码历史快照 `retail-dev-20261022b`。

---

## Step 3：本课数据库结构与迁移 SQL

- **Web 主库（`web/main`）**：本课无新迁移，保持 `0003_model_invocation_permission`。
- **Agent 主库（`agent/main`）**：
  - 核心迁移：`0004_reliable_execution` → **`0005_retail_connection`**（新增 `retail_connection` 表，按工作区保存加密的 Retail 只读连接配置）。
  - 延伸迁移（若本课一并做 `982-managed-data-connections`）：继续升至 **`0006_data_connections`**（升级为支持多条 PostgreSQL / MySQL 的 `data_connection` 目录表）。
- **个人分支开发时的执行顺序**：
  在 AI 编写完 Alembic 迁移脚本后，务必运行受管 SQL 生成与迁移命令（严禁绕过受管入口手改表结构）：
  ```bash
  pnpm db:sql -F agent
  pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  pnpm db:seed -F agent
  ```

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档（动手前先读 20 分钟）

从 `../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/` 阅读：

1. `BRIEF.md`（一句话范围与边界）
2. `design/TECH_DESIGN.html`（图解方案，优先浏览器打开）
3. `spec/PRD.md`（15 项 AC 验收标准）
4. `design/STREAM_PROTOCOL.md`（`compass.run` v1 SSE 事件流与终止契约）
5. `design/TECH_DESIGN.md`、`design/CODE_DESIGN.md`、`test/TEST_PLAN.md`
6. 如打算顺带完成管理端数据连接配置，一并浏览 `../compass-ref/mai-specs/982-managed-data-connections/BRIEF.md` 与 `design/TECH_DESIGN.md`。

### 4.2 复制当课 SDD（路径 B 使用；路径 A 仅作参考不复制）

```bash
mkdir -p mai-specs/989-lesson-15-agent-execution-kernel
cp ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/BRIEF.md \
   mai-specs/989-lesson-15-agent-execution-kernel/
cp -R ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/spec \
      ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/design \
      ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/test \
      mai-specs/989-lesson-15-agent-execution-kernel/
# 注意：不要复制老师已完成后的 IMPLEMENTATION.md；若 BRIEF.md 中 Phase 为 done，请改为 dev
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（4 批）

1. **批次 1（数据与连接管理）**：新增 `0005`（及可选 `0006`）迁移、加密连接存储与只读连接预检（含 libpq `cancel_safe` 校验）。
2. **批次 2（Agent 执行内核与 Retail 只读查询）**：实现同步 ReAct 循环、Run/Step 生命周期控制、固定 Retail 只读查询、有界 CSV 产物与全链路取消清理。
3. **批次 3（流式协议与契约同步）**：落地 `POST /v1/analysis/runs` 与 `cancel` 路由，运行 `pnpm contracts` 同步 OpenAPI / JSON Schema / Web TS 类型。
4. **批次 4（Web BFF 与 Chat 过程展示）**：接入 BFF SSE 严校验转发、前端查询卡片、CSV 下载与停止按钮。

### 可直接复制的启动 Prompt（路径 B 示例；路径 A 改用 `/my-auto-feature`）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md、docs/lesson-15-agent-run.md 与 mai-specs/989-lesson-15-agent-execution-kernel/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、design/STREAM_PROTOCOL.md、test/TEST_PLAN.md）。
当前分支是我从 compass/L14-complete 起步的个人开发分支，第 15 课尚未实现。
关于 Retail 数据源：本机使用仓库自带 pnpm data:seed（compass-retail-3）发布的带 core schema、强制 RLS 与 *_a_east 只读角色的独立发布库（如 diagnostic-v3-20261019），不需要寻找历史文档里提过的 retail-dev-20261022b 旧包；实现 RetailRunScopeConfig 时将 release 与 contentHash 保持为通用非空字符串和 64 位 SHA-256，保留 *_a_east、schema="core"、只读事务与 RLS 强校验。
请先对比当前工作区代码与 TECH_DESIGN.md，给出 4 个可独立验证的实施批次与适配说明；经我确认后，使用 /my-implement-code 逐批实现。每批完成后运行对应应用的 lint/typecheck/test；改完 Agent 路由/DTO 后运行 pnpm contracts 与 pnpm contracts:check；新增迁移后运行 pnpm db:sql -F agent 与 pnpm db:sql:check -F agent；全部完成后调用 /my-review-code 审查。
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

# 启动服务（L15 阶段仍使用 pnpm dev）
pnpm dev
# 另开终端执行链路 smoke
pnpm smoke
```

### 6.2 本课业务验收要点（对照 `docs/lesson-15-agent-run.md` 与 `TEST_PLAN.md`）

1. **多轮真实取数**：在分析 Chat 发送一条需要查 Retail 数据的经营问题（如查询某时段各渠道 GMV 对比），观察 SSE 时间线依次出现路由、Step、查询工具卡片与最终 Markdown 回答。
2. **CSV 产物下载**：确认返回有界 CSV 产物可正常下载且校验当前登录身份权限。
3. **在途终止（Cancel）**：发送较复杂问题，在执行中途点击「停止」，确认在途模型请求与数据库查询均被及时取消，且不完整结果不污染上下文。
4. **权限反例**：用缺少 `models.invoke` 或无该工作区权限的账号测试，确认 BFF 明确拒绝且不泄露连接串。

### 6.3 复盘对照与保存个人检查点

对比 `../compass-ref` 中 `apps/agent/src/compass_agent/runtime/` 与 `apps/web` BFF SSE 校验，重点复盘：**如何把数据库只读身份隔离在服务端、取消信号怎样穿透到模型流与数据库查询、为什么 BFF 要重编 SSE 序号**。确认无误后打本地标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 15 课 Agent 执行内核与 Retail 查询"
git tag my/L15-done
```

> [← 返回总指南](../README.md) · [下一课：第 16 课｜受控自主执行 →](./lesson-16.md)
