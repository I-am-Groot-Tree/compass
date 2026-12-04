# 第 28 课跟随开发指南：轻量插件市场、云端 MCP 与 Tool Search

> [← 上一课：第 27 课](./lesson-27.md) · [返回总指南](../README.md) · [下一课：第 29 课 →](./lesson-29.md)

| 项                | 内容                                                                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **本课目标**      | 点亮 Web「插件 → 全部插件」，交付面向云端/内网 Streamable HTTP MCP 的轻量插件市场（预置目录 + 个人接入 + 双轨自动化机审质检门禁）、默认延迟发现与尾部激活的 `tool_search` 机制，并补齐 ContextOps 与执行时间线全链路观测 |
| **唯一 SDD 目录** | `mai-specs/969-lesson-28-custom-plugins-marketplace`                                                                                                                                                                     |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 28 课）                                                                                                                                                          |
| **涉及子系统**    | `apps/agent`（插件目录服务、双轨机审质检、Streamable HTTP MCP、`tool_search` 延迟发现与尾部激活、ContextOps 埋点）、`apps/web`（「插件 → 全部插件」与安装管理页）、`contracts`                                           |
| **数据库变更**    | Web 保持 `0010_knowledge_library`；**Agent `0021 → 0022`**（`0022_plugin_marketplace_lite.py`：插件市场目录与个人 MCP 质检门禁列）                                                                                       |
| **前置基线**      | 连贯流：个人 `my/L27-done` ｜ **直切流：`lesson-27-checkpoint-20261128`**                                                                                                                                                |

---

## Step 1：确定起点与代码分支

- **方式 A（连贯演进流）**：继续在个人开发分支 `my-practice`（基于 `my/L27-done`）开发。
- **方式 B（单课直切流｜基于第 27 课官方检查点起步）**：
  ```bash
  git fetch --all --tags
  git checkout -b practice/lesson-28 lesson-27-checkpoint-20261128
  pnpm install --frozen-lockfile
  pnpm setup
  mai sync
  ```

---

## Step 2：本课环境变量（`.env`）与外部依赖

- **外部依赖**：无新增 Docker 容器。
- **本课新增可调 `.env` 参数**（代码中均有安全默认值，按需在根 `.env` 覆写）：

```dotenv
# 设为 true 时强制要求所有 MCP 端点命中 COMPASS_MCP_ALLOWED_ORIGINS 白名单
COMPASS_MCP_ENFORCE_ALLOWLIST=false

# 本地开发允许接入内网 / 本机 Streamable HTTP MCP；共享部署请设为 false
COMPASS_MCP_ALLOW_PRIVATE_NETWORK=true

# Tool Search 延迟发现模式：auto（默认按工具数/声明字节触发）、always 或 off
COMPASS_TOOL_SEARCH_MODE=auto
COMPASS_TOOL_SEARCH_EAGER_LIMIT=6
COMPASS_TOOL_SEARCH_EAGER_BYTES=16384
```

---

## Step 3：本课数据库结构、迁移 SQL 与前置数据

- **Web 主库（`web/main`）**：保持 `0010_knowledge_library`。
- **Agent 主库（`agent/main`：`0021 → 0022`）**：
  - 新增迁移：`0022_plugin_marketplace_lite.py`（新增插件市场目录表及个人 MCP 连接质检状态/评分/审计列）。
  - 派生增量 SQL：`apps/agent/db/main/sql/upgrades/0021__0022.sql`。
- **直切流（基于 `lesson-27-checkpoint-20261128`）**：若使用按 Tag 分库，在 `.env` 将库名改为 `compass_web_l28` / `compass_agent_l28` 并先跑 `pnpm db:up && pnpm db:provision -F web && pnpm db:provision -F agent && pnpm db:migrate && pnpm db:seed` 及教学/语义包，并在 PromptOps 导入发布最新快照。
- **实现完 `0022` 迁移后执行**：
  ```bash
  pnpm db:sql -F agent && pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  ```

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/969-lesson-28-custom-plugins-marketplace/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html`（离线图解版）
3. `spec/PRD.md`（`AC-01` ～ `AC-06`）与 `spec/plugins-prototype.html`（高保真插件市场原型，浏览器打开对照）
4. `design/TECH_DESIGN.md`、`design/CODE_DESIGN.md`、`review/design_review.md`

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/969-lesson-28-custom-plugins-marketplace/review
cp ../compass-ref/mai-specs/969-lesson-28-custom-plugins-marketplace/BRIEF.md \
   mai-specs/969-lesson-28-custom-plugins-marketplace/
cp -R ../compass-ref/mai-specs/969-lesson-28-custom-plugins-marketplace/spec \
      ../compass-ref/mai-specs/969-lesson-28-custom-plugins-marketplace/design \
      mai-specs/969-lesson-28-custom-plugins-marketplace/
cp ../compass-ref/mai-specs/969-lesson-28-custom-plugins-marketplace/review/design_review.md \
   mai-specs/969-lesson-28-custom-plugins-marketplace/review/
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（4 批）

1. **批次 1（0022 数据层与双轨机审质检门禁）**：落地 `0022_plugin_marketplace_lite.py`、插件目录 CRUD 与针对工具描述注入/Schema 违规/高危参数的统一自动化机审引擎。
2. **批次 2（`tool_search` 延迟发现与尾部激活）**：实现超阈值或默认延迟装载的外部 MCP 工具仅暴露轻量索引、模型按需调用 `tool_search` 命中后再在工具数组尾部激活完整 Schema（保持前缀稳定保护 Prompt Cache）。
3. **批次 3（契约同步与全链路观测）**：运行 `pnpm contracts`，补齐 `tool_search` 在执行时间线、ContextOps 与 OTel/Langfuse 中的观测事件。
4. **批次 4（Web「插件 → 全部插件」市场 UI）**：对照 `spec/plugins-prototype.html` 与 `docs/ui-style-guide.md`，点亮插件市场浏览、一键安装、自定义 Streamable HTTP MCP 接入、机审结果报告展示与启停管理。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、apps/agent/AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md 与 mai-specs/969-lesson-28-custom-plugins-marketplace/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、design/CODE_DESIGN.md、review/design_review.md），并对照 spec/plugins-prototype.html 的界面设计。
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

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/plugins.spec.ts`）

1. **插件市场接入与机审报告**：打开 Web「插件 → 全部插件」，分别体验安装预置 MCP 插件与自定义添加一条本地/云端 Streamable HTTP MCP，查看自动化机审门禁输出；构造一个含可疑描述或非法 Schema 的测试 MCP，验证被机审拦截拒绝上架。
2. **Tool Search 延迟发现与尾部激活**：在 Chat 中挂载较多 MCP 工具（或临时设 `COMPASS_TOOL_SEARCH_MODE=always`），发送命中某外部工具的问题，在执行时间线与 ContextOps 中确认首轮未全量注入外部工具 Schema，模型先调用 `tool_search` 检索命中，下一轮再激活并调用目标工具。
3. **缓存与 Token 对比**：在 Langfuse 中对比 `COMPASS_TOOL_SEARCH_MODE=off` 与 `auto/always` 时的首轮工具声明字节数与输入 Token 节省效果。

### 6.3 复盘对照与保存个人检查点

对比 `lesson-28-checkpoint-20261129`，重点复盘：**为什么新激活的工具必须追加到声明数组尾部（Prefix-Stable）、工具数量膨胀后如何平衡召回率与上下文开销、双轨机审怎样防御 MCP Tool Poisoning**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 28 课轻量插件市场、云端 MCP 与 Tool Search"
git tag my/L28-done
```

> [← 上一课：第 27 课](./lesson-27.md) · [返回总指南](../README.md) · [下一课：第 29 课｜场景 Skill 渐进加载与归因调优 →](./lesson-29.md)
