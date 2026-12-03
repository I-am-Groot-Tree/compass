# Compass 第 15～30 课跨课增量环境与检查点切换手册

本文面向《企业级Agent工程架构实战营》学员，承接 [第 14 课前完整环境搭建与系统跑通指南](./pre-lesson-14-setup-guide.md)，系统梳理从第 15 课到第 30 课新增的全部环境变量、容器基础设施、数据库迁移版本、种子数据与初始化动作。

两类场景均可直接查阅本文：

1. **从 `compass/L14-complete` 逐课累加开发**：进入每一课前，先对照本文第二节补齐该课新增的 `.env` 与基础设施。
2. **直接切入或升级到 `lesson-23`～`lesson-30` 远端检查点**：直接按第三节的「检查点直切速通 SOP」一次配齐全部增量，避免因沿用旧 `.env` 或漏做发布动作而报错。

---

## 一、L14 → L30 基础设施、端口与命令演进全景

从第 14 课到第 30 课，Compass 的本地拓扑逐步引入了 Redis、OpenSandbox/NFS、多副本 Agent + Scheduler、PromptOps 快照发布、语义治理与 Skill 只读卷同步。核心变化一览如下：

| 维度                       | `compass/L14-complete` 基线                                         | `lesson-30-checkpoint-20261202` 完整态                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **日常启动命令**           | `pnpm dev`（单副本、无 Scheduler）                                  | `pnpm start` / `pnpm start --langfuse` / `pnpm restart` / `pnpm stop`（L20 起引入）                                                                                                                 |
| **本地数据与中间件容器**   | PostgreSQL 17（`127.0.0.1:55432`）+ 可选 Langfuse（`8104`）         | PostgreSQL 17（`55432`，含 `pgvector`）+ **Redis 8**（`127.0.0.1:56379`，L19 起）+ **OpenSandbox / NFS-Ganesha**（控制面 `127.0.0.1:8112`、数据段 `20000～29999`，L18 起）+ 可选 Langfuse（`8104`） |
| **本地必填加密密钥**       | 2 项：`COMPASS_AGENT_SERVICE_TOKEN`、`COMPASS_MODEL_ENCRYPTION_KEY` | 额外新增 **1 把独立 Fernet 密钥**：`COMPASS_RUNTIME_STATE_KEY`（L19 起），以及可选 `COMPASS_RUNTIME_EVENT_TOKEN`、`COMPASS_SCHEDULER_TOKEN`（L20 起）                                               |
| **Web 数据库迁移版本**     | `0003_model_invocation_permission`                                  | `0010_knowledge_library`（L22～L23 新增语义与知识库向量表）                                                                                                                                         |
| **Agent 数据库迁移版本**   | `0004_reliable_execution`                                           | `0024_dashboard_assets_and_skill_evolution`（覆盖数据连接、工作流、工具、持久 Run、调度、PromptOps、Goal、ContextOps、插件市场、Skill 与看板资产）                                                  |
| **首次启动必做业务初始化** | 创建管理员账号 + 接入模型 Provider                                  | 除上述外，还需：**PromptOps 导入并发布快照 `S001`**（L21+）、按需安装 **零售语义教学包**（L22+）与 **企业知识库**（L23+）                                                                           |

---

## 二、按课次拆解增量 `.env`、基础设施与初始化动作

下面仅列出**相较于 `compass/L14-complete` 新增或发生变化**的配置；L14 已有基础项请见 [上篇指南](./pre-lesson-14-setup-guide.md)。

### 第 15 课：Agent 执行内核与 Retail 业务查询（及 Feature 982 数据连接）

- **新增 `.env` 变量**：
  | 变量名                             | 默认值 / 示例                                                            | 说明                                                                                                                                                       |
  | ---------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `COMPASS_RETAIL_ALLOWED_ENDPOINTS` | `127.0.0.1:55432,localhost:55432,postgres:5432`                          | 允许 Retail 查询连接的精确 `host:port` 白名单。                                                                                                            |
  | `COMPASS_DATA_ALLOWED_ENDPOINTS`   | `127.0.0.1:5432,localhost:5432,127.0.0.1:3306,localhost:3306,mysql:3306` | 通用 PostgreSQL/MySQL 数据连接额外允许的端点白名单；接远程库时在此追加 `host:port`。                                                                       |
  | `COMPASS_RETAIL_RUN_SCOPE`         | 可选 JSON（详见 `.env.example`）                                         | 仅在通过 `pnpm db:seed -F agent` 自动导入默认 Retail 连接时与下方 DSN 成对配置；JSON 中的 `tenantId` / `workspaceId` 必须与 Web 当前工作区 UUID 精确匹配。 |
  | `COMPASS_RETAIL_RUN_READONLY_DSN`  | 可选 PostgreSQL 只读 DSN                                                 | 受限只读零售库连接串（禁止复用应用库或管理员账号）。                                                                                                       |
- **数据库与页面动作**：
  1. 执行 `pnpm db:migrate -F agent`（升级至 `0005` / `0006`）。
  2. 准备好已导入的独立 Retail PostgreSQL，并在 Web 工作区的「数据与语义 → 数据连接」新增、测试并启用只读数据连接（或按 `.env.example` 成对配置后执行 `pnpm db:seed -F agent`）。详见 [第 15 课复现说明](./lesson-15-agent-run.md)。

### 第 16 课：受控自主执行（Plan-and-Execute 与预算）

- **新增 `.env` 变量**（演示 Token/费用计量硬预算时按需开启，普通 Todo / 轮次 / 时限控制默认已开放）：
  | 变量名                                  | 默认值     | 说明                                                                                                                                                                                                                                                     |
  | --------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `COMPASS_CONTROLLED_AUTONOMY_ENABLED`   | `false`    | 设为 `true` 后启用按模型档案核验的 Token 与费用硬上限。                                                                                                                                                                                                  |
  | `COMPASS_AUTONOMY_MODEL_PROFILES`       | `[]`       | JSON 数组，逐一登记实际使用的 Flash 和主模型计费上界（`provider_id`、`binding_version`、`sdk_model`、`api_base`、`input_tokens`、`output_tokens`、`input_microusd`、`output_microusd`）。字段规范见 [第 16 课说明](./lesson-16-controlled-autonomy.md)。 |
  | `COMPASS_AUTONOMY_TOKEN_BUDGET`         | `10000000` | 单 Run 默认 Token 预算上限。                                                                                                                                                                                                                             |
  | `COMPASS_AUTONOMY_COST_BUDGET_MICROUSD` | `10000000` | 单 Run 默认费用上限（微美元）。                                                                                                                                                                                                                          |

### 第 17 课：混合编排（JS Workflow + SubAgent）

- **依赖变更**：新增 `apps/agent/workflow-runner`（QuickJS 编排执行器）。升级代码后务必重新运行一次：
  ```bash
  pnpm setup
  ```
  该命令会自动执行 `npm ci --prefix apps/agent/workflow-runner --ignore-scripts` 与契约同步。
- **数据库迁移**：执行 `pnpm db:migrate -F agent`（升级至 `0007` / `0012` / `0014`）。

### 第 18 课：统一工具执行、MCP 与本地 OpenSandbox / NFS

- **新增基础设施（Docker OpenSandbox + NFS-Ganesha）**：
  在 Compass 根目录首次执行初始化并拉起沙箱服务：
  ```bash
  # 1. 生成权限为 0600 的本地沙箱私有配置 work/sandbox/local.env（已有则保留）
  pnpm sandbox init

  # 2. 构建 Python/NAS 镜像、校验 16 个带标签 NFS 卷并启动控制面 (127.0.0.1:8112)
  pnpm sandbox up
  pnpm sandbox status
  ```
  - 单独用 `pnpm dev -F agent` 调试时，需先加载沙箱配置：
    ```bash
    set -a && source work/sandbox/local.env && set +a
    pnpm dev -F agent
    ```
  - 从第 20 课起使用 `pnpm start` 时，脚本会自动调用 `pnpm sandbox up` 并加载 `work/sandbox/local.env`（首次仍需先有 `pnpm sandbox init`）。
- **新增 `.env` 变量**：
  | 变量名                                                                              | 默认值                                           | 说明                                                                         |
  | ----------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------- |
  | `COMPASS_SANDBOX_ENABLED`                                                           | `false`                                          | 由 `work/sandbox/local.env` 覆盖为开启；未启沙箱时 Python 分析工具不可用。   |
  | `COMPASS_SANDBOX_DOMAIN`                                                            | `127.0.0.1:8112`                                 | OpenSandbox 控制面地址（另预留宿主机 `20000～29999` 作为数据端口段）。       |
  | `COMPASS_SANDBOX_IMAGE`                                                             | `compass-sandbox-python:lesson18`                | 隔离 Python 计算镜像（含锁定版 NumPy / Matplotlib）。                        |
  | `COMPASS_SANDBOX_HOST_ID`、`COMPASS_SANDBOX_SLOTS`、`COMPASS_SANDBOX_VOLUME_PREFIX` | `lesson18-local` / `16` / `compass-sandbox-slot` | 本机沙箱节点标识、槽位数与 NFS 卷前缀。                                      |
  | `COMPASS_MCP_ALLOWED_ORIGINS`                                                       | 留空                                             | 允许个人 MCP 远端接入的 HTTPS Origin 白名单（逗号分隔）。                    |
  | `COMPASS_MCP_LOCAL_FIXTURE_ORIGINS`                                                 | 留空                                             | 仅限本地测试夹具使用的 Origin，共享环境保持留空。                            |
  | `COMPASS_TOOL_BATCH_MODE`                                                           | `serial`                                         | 工具批次模式：`serial`（默认）或 `parallel`（演示同轮并行时改 `parallel`）。 |
  | `COMPASS_TOOL_FAILURE_MODE`                                                         | `stop`                                           | 工具失败策略：`stop`（默认）或 `continue`。                                  |
- 详见 [第 18 课工具与沙箱说明](./lesson-18-tool-runtime.md)。

### 第 19 课：持久运行、Redis Streams 与 Human-in-the-Loop（关键跃迁）

- **新增基础设施（Redis 8）**：Compose 新增 `redis` 服务（宿主机端口 **`127.0.0.1:56379`**，开启 AOF）。单独启动可使用：
  ```bash
  docker compose --env-file .env -f deploy/compose/compose.yaml up -d --wait postgres redis
  ```
- **新增必填安全密钥与 `.env` 变量**：
  ```bash
  # 生成独立的运行私有状态加密密钥 COMPASS_RUNTIME_STATE_KEY（不要与 COMPASS_MODEL_ENCRYPTION_KEY 混用，务必单独备份）
  uv run python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"

  # 可选：生成外部受信任事件回调令牌 COMPASS_RUNTIME_EVENT_TOKEN
  uv run python -c "import secrets; print(secrets.token_urlsafe(32))"
  ```
  | 变量名                        | 默认值 / 建议值                                         | 说明                                                                                  |
  | ----------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
  | `COMPASS_REDIS_URL`           | `redis://127.0.0.1:56379/0`                             | 本地 Redis Streams 地址。                                                             |
  | `COMPASS_REDIS_PASSWORD`      | `compass_redis_local_only`                              | 本地 Compose Redis 密码。                                                             |
  | `COMPASS_RUNTIME_STATE_KEY`   | **必填**（独立 Fernet 密钥）                            | 用于加密持久 Checkpoint 与运行私有续接状态；更换会使未完成 Run 的历史检查点无法恢复。 |
  | `COMPASS_RUNTIME_EVENT_TOKEN` | 可选随机令牌                                            | 供 `/runs/{runId}/events` 外部事件入口校验，留空时该入口关闭。                        |
  | `COMPASS_WEB_AUTHZ_URL`       | `http://127.0.0.1:8100/api/internal/analysis/authorize` | Agent 在恢复、交付与回看时向 Web 实时复核当前权限的内部接口地址。                     |
- 详见 [第 19 课持久运行说明](./lesson-19-durable-runtime.md)。

### 第 20 课：多副本 Agent、Scheduler 与一键 `pnpm start`

- **新增 `.env` 变量**：
  | 变量名                                                                                                                                                                                              | 默认值                                                                                                          | 说明                                                                       |
  | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
  | `COMPASS_AGENT_REPLICAS`                                                                                                                                                                            | `2`                                                                                                             | `pnpm start` 在 `8102` 上拉起的本地 Agent Worker 进程数。                  |
  | `COMPASS_RUNTIME_CONSUMER_SLOTS`                                                                                                                                                                    | `1`                                                                                                             | 每个 Agent 副本的后台 Run 消费槽数。                                       |
  | `COMPASS_RUNTIME_KEY_VERSION`                                                                                                                                                                       | `local-v1`                                                                                                      | 运行加密密钥版本标识。                                                     |
  | `COMPASS_SCHEDULER_DATABASE_URL`                                                                                                                                                                    | `postgresql+psycopg://compass_agent_scheduler:compass_agent_scheduler_local_only@127.0.0.1:55432/compass_agent` | Scheduler 专用数据库角色连接（由 `pnpm db:provision -F agent` 自动供应）。 |
  | `COMPASS_SCHEDULER_AGENT_URL`                                                                                                                                                                       | `http://127.0.0.1:8102`                                                                                         | Scheduler 触发定时 Run 时调用的 Agent 内部地址。                           |
  | `COMPASS_SCHEDULER_TOKEN`                                                                                                                                                                           | `compass_scheduler_local_only`（建议至少 16 字符，独立于 `COMPASS_AGENT_SERVICE_TOKEN`）                        | Scheduler 内部触发令牌。                                                   |
  | `COMPASS_RUNTIME_MAX_ACTIVE`、`COMPASS_RUNTIME_MAX_BACKLOG`、`COMPASS_RUNTIME_TENANT_ACTIVE`、`COMPASS_RUNTIME_TENANT_BACKLOG`、`COMPASS_RUNTIME_TENANT_OVERRIDES`、`COMPASS_RUNTIME_LEASE_SECONDS` | `1000` / `3000` / `200` / `20` / `{}` / `15`                                                                    | 集群与每租户并发租约、积压配额、租户覆写与租约续期秒数。                   |
- **日常命令升级为 `pnpm start`（自动帮做的事 vs 仍需手工做的事）**：
  - `pnpm start`（加 `--langfuse` 可一并开启观测）会自动完成：检查/拉起 Docker Desktop → 启动 PostgreSQL 与 Redis → 执行 `pnpm sandbox up` 并加载 `work/sandbox/local.env` → 后台启动 Skill 只读卷同步（L29+）→ 供应 Agent 角色并执行 Web/Agent 迁移 → 拉起 Web / Home / Memory / 多副本 Agent → 等待 `/readyz` 就绪 → 拉起 Scheduler。
  - 仍需首次手工完成的动作：创建 `.env` 并填入安全密钥、`pnpm sandbox init`、`pnpm db:provision -F web`、创建管理员账号（或教学 fixture）、以及下述 L21～L23 业务资产发布。
- **策略指纹注意**：多副本共享集群执行策略指纹。若你修改了配额参数导致 Agent `/readyz` 返回 503，按 [第 20 课运行说明](./lesson-20-production-runtime.md) 先停全部 Agent 和 Scheduler，将 `compass_agent` 库中 `agent_runtime_control` 表 `key='execution'` 的 `policy_sha256` 置空后再重启。

### 第 21 课：Context Runtime 与 PromptOps（首次必做发布！）

- **新增 `.env` 变量**：
  | 变量名                                 | 默认值                      | 说明                                                             |
  | -------------------------------------- | --------------------------- | ---------------------------------------------------------------- |
  | `COMPASS_CONTEXT_RUNTIME_ENABLED`      | `true`                      | 开启 Context Runtime 上下文装配。                                |
  | `COMPASS_CONTEXT_OPTIMIZATION_ENABLED` | `true`                      | 开启大结果外置按需回读与上下文优化（L24 深化）。                 |
  | `COMPASS_CONTEXT_RESULTS_ROOT`         | `work/runtime/tool-results` | 多副本共享的工具结果落盘私有目录（多机部署须使用共享绝对路径）。 |
  | `COMPASS_CONTEXT_SCOPE_PROFILES`       | `[]`                        | 按租户/工作区覆盖上下文规则的 JSON 数组。                        |
- **首次启动必做动作（漏做会导致 Chat 提交任务报错）**：
  1. 用平台管理员（`local.admin` 或 `teaching.platform`）登录 <http://127.0.0.1:8100/login>。
  2. 进入「**平台管理 → PromptOps**」。
  3. 点击「**预览并导入随包文件**」，确认导入无误后执行「**整体发布**」。
  4. 确认已生成首个生效快照 **`S001`**，随后即可正常发起受管分析任务。

### 第 22 课：企业经营语义层

- **新增 `.env` 变量**：
  | 变量名                           | 默认值 / 示例                                                      | 说明                                                                                                    |
  | -------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
  | `COMPASS_SEMANTIC_WORKSPACES`    | 逗号分隔的工作区 UUID（如 `99500000-0000-4000-8000-000000000020`） | **启用已发布经营语义 Registry 的工作区白名单**。留空时，Chat 不会注入已发布口径摘要与部门默认口径解析。 |
  | `COMPASS_METRIC_DICTIONARY_PATH` | 可选本地路径                                                       | 可选本地已审批指标字典文件或包含 `current.json` 的目录。                                                |
- **必做数据初始化**：
  在完成 Web 教学身份初始化（`--fixture teaching`）与迁移后，安装两租户的零售经营术语、指标口径及查询绑定教学包：
  ```bash
  pnpm db:seed -F web -- --fixture retail-semantics
  ```
  （也可直接执行单文件 SQL `apps/web/db/main/seeds/retail-v1.sql`。）

### 第 23 课：Agentic Search 与企业知识库向量检索

- **新增 `.env` 变量**：
  | 变量名                          | 默认值 / 示例                | 说明                                                                                                                                                                                                                                                      |
  | ------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `COMPASS_EMBEDDING_PROVIDER_ID` | 可选（OpenAI Provider UUID） | 指定用于 `text-embedding-3-small`（1024 维）的已启用 OpenAI Provider UUID。**若平台只启用了恰好 1 个 `vendor=openai` 的 Provider，可留空自动选用；启用多个 OpenAI Provider 时必须填写此项**，详见 [模型供应商接入指南](./model-provider-setup-guide.md)。 |
  | `COMPASS_DOCUMENTS_ROOT`        | 可选绝对路径                 | Web 托管文档根目录。                                                                                                                                                                                                                                      |
  | `COMPASS_DOCUMENTS_PIN_DIR`     | 可选绝对路径                 | 文档版本钉选目录。                                                                                                                                                                                                                                        |
- **知识库初始化**：
  - 支持在工作区「管理与治理 → 数据与语义 → 知识文档」手工上传 Markdown / TXT / 文本型 PDF（单文件上限 5 MB）。
  - 教学环境可直接导入华东课堂知识库：
    ```bash
    uv run --env-file .env python examples/showcases/lesson-23-east-gmv-rag/import_library.py
    ```
  - 未配置 OpenAI Embedding 时，文档检索会自动降级为纯词法检索（`retrievalMode: "lexical"`）；配通 Embedding 后启用混合检索（`hybrid`）。

### 第 24～25 课：动态上下文选择压缩 & 长任务上下文治理

- **增量要求**：无新增外部容器与必填环境变量；执行 `pnpm db:migrate -F agent` 升至 `0019_goal_ledger` 即可。分析页输入框开头键入 `/` 或 `/goal` 即可激活目标模式与子任务下钻。

### 第 26 课：ContextOps 与上下文安全体系

- **新增 `.env` 变量**：
  | 变量名                              | 默认值    | 说明                                                                                                      |
  | ----------------------------------- | --------- | --------------------------------------------------------------------------------------------------------- |
  | `COMPASS_CONTEXT_SNAPSHOT_TTL_DAYS` | `14`      | 脱敏上下文快照保留天数（1～365）。                                                                        |
  | `COMPASS_CONTEXT_SECURITY_MODE`     | `enforce` | 在线安全拦截 PEP 模式：`enforce`（生产默认强制拦截）或 `audit_only`（仅允许在 `local`/`test` 环境开启）。 |
  | `COMPASS_CONTEXTOPS_MCP_ENABLED`    | `true`    | 开启只读 ContextOps MCP 接口。                                                                            |
- **启动方式**：如需在 ContextOps 页面点击跳转到 Langfuse Trace 详情，使用 `pnpm start --langfuse` 启动，脚本会自动装配观测地址与公开项目链接。

### 第 27～28 课：内建工具动态组装、意图重构 & 轻量插件市场 / Tool Search

- **数据库迁移**：Agent 升至 `0021_shared_sandbox`（L27）与 `0022_plugin_marketplace_lite`（L28）。
- **新增可调运行参数**（均有安全默认值，按需覆写）：
  | 变量名                                            | 默认值        | 说明                                                                             |
  | ------------------------------------------------- | ------------- | -------------------------------------------------------------------------------- |
  | `COMPASS_MCP_ENFORCE_ALLOWLIST`                   | `false`       | 设为 `true` 后强制校验 `COMPASS_MCP_ALLOWED_ORIGINS` 白名单。                    |
  | `COMPASS_MCP_ALLOW_PRIVATE_NETWORK`               | `true`        | 本地开发允许接入内网/本机 Streamable HTTP MCP；共享部署请设为 `false`。          |
  | `COMPASS_TOOL_SEARCH_MODE`                        | `auto`        | Tool Search 延迟发现模式：`auto`（默认按工具数/字节数触发）、`always` 或 `off`。 |
  | `COMPASS_TOOL_SEARCH_EAGER_LIMIT` / `EAGER_BYTES` | `6` / `16384` | 自动模式下常驻工具数与声明字节阈值。                                             |
- **注意（L27 同期 Feature 968 意图重构）**：从 L27 起废弃旧的 40 场景字典，升级为正交的「10 任务意图 × 7 业务域 × 复杂度」体系；升级后建议在 Web「PromptOps」重新核对并发布最新随包提示词快照。

### 第 29～30 课：内置场景 Skill 渐进加载、脚本协同与高管看板自进化

- **数据库迁移**：Agent 升至 `0023_skill_observability_summary`（L29）与 `0024_dashboard_assets_and_skill_evolution`（L30）。
- **Skill 只读卷与脚本挂载参数**（`pnpm start` 会自动处理，单独调试时需了解）：
  | 变量名                          | 默认值                                          | 说明                                                                                                       |
  | ------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
  | `COMPASS_SKILLS_BUNDLE_ROOT`    | `work/runtime/skills-bundles`                   | PromptOps 发布的 Skill 不可变代次本地归档目录。                                                            |
  | `COMPASS_SANDBOX_SKILLS_VOLUME` | `compass-skills-ro`（由 `pnpm start` 自动注入） | Ganesha NFSv4 只读挂载到 Sandbox 的 Skill 卷名，确保计算容器可执行 `scripts/` 硬校验且无法篡改内核 Skill。 |
- **运行提醒**：`pnpm start` 会自动启动 `deploy/sandbox/sync_local_bundles.py` 将已发布的 Skill 代次同步到只读卷；若在 Web「PromptOps」修订了内置 Skill 或切换了 L29/L30 检查点，务必重新导入并发布新快照。

---

## 三、直切远端检查点（`lesson-23` ～ `lesson-30`）速通 SOP

想跳过中间课次、直接从某个远端 checkpoint 起步（例如练第 28 课就基于 `lesson-27-checkpoint-20261128` 切分支），先核对目标节点的数据库版本：

| 远端 Tag                        | 适合作为哪一课的起点          | Web 目标版本                       | Agent 目标版本                              |
| ------------------------------- | ----------------------------- | ---------------------------------- | ------------------------------------------- |
| `compass/L14-complete`          | 第 15 课起步（全量演进）      | `0003_model_invocation_permission` | `0004_reliable_execution`                   |
| `lesson-23-checkpoint-20261122` | 第 24 课起步                  | `0010_knowledge_library`           | `0018_semantic_cleanup`                     |
| `lesson-24-checkpoint-20261123` | 第 25 课起步                  | `0010_knowledge_library`           | `0018_semantic_cleanup`                     |
| `lesson-25-checkpoint-20261125` | 第 26 课起步                  | `0010_knowledge_library`           | `0019_goal_ledger`                          |
| `lesson-26-checkpoint-20261126` | 第 27 课起步                  | `0010_knowledge_library`           | `0020_context_ops`                          |
| `lesson-27-checkpoint-20261128` | 第 28 课起步                  | `0010_knowledge_library`           | `0021_shared_sandbox`                       |
| `lesson-28-checkpoint-20261129` | 第 29 课起步                  | `0010_knowledge_library`           | `0022_plugin_marketplace_lite`              |
| `lesson-29-checkpoint-20261201` | 第 30 课起步                  | `0010_knowledge_library`           | `0023_skill_observability_summary`          |
| `lesson-30-checkpoint-20261202` | 最新完整体验 / 第 31 课前基线 | `0010_knowledge_library`           | `0024_dashboard_assets_and_skill_evolution` |

### 从旧基线或空白环境直切 `lesson-23`～`lesson-30` 的标准步骤

以直切 `lesson-27-checkpoint-20261128` 准备开发第 28 课为例：

```bash
# 1. 拉取远端标签并基于目标检查点创建新分支
git fetch --all --tags
git checkout -b practice/lesson-28 lesson-27-checkpoint-20261128

# 2. 对照新版 .env.example 补齐缺失的增量环境变量（务必保留你原有的 COMPASS_MODEL_ENCRYPTION_KEY！）
# 重点核对是否已补齐：
#   - COMPASS_RUNTIME_STATE_KEY（用 Fernet 生成独立密钥）
#   - COMPASS_REDIS_URL / COMPASS_REDIS_PASSWORD
#   - COMPASS_SCHEDULER_DATABASE_URL / COMPASS_SCHEDULER_TOKEN
#   - COMPASS_WEB_AUTHZ_URL
#   - COMPASS_SEMANTIC_WORKSPACES（如需第 22 课语义口径，填入工作区 UUID）
diff -u .env.example .env || true

# 3. 同步前端、Python、Workflow Runner 依赖与前后端契约
pnpm install --frozen-lockfile
pnpm setup
mai sync

# 4. 首次启用 Sandbox 时初始化本地沙箱密钥（已有 work/sandbox/local.env 可跳过）
pnpm sandbox init

# 5. 确保 PostgreSQL 已启动并供应 Web / Agent 数据库与账号
pnpm db:up
pnpm db:provision -F web
pnpm db:provision -F agent
pnpm db:migrate
pnpm db:seed

# 6. 若为全新空库，初始化教学账号与语义包（老库已有数据则跳过 create-user）
# pnpm db:seed -F web -- --fixture teaching
# pnpm db:seed -F web -- --fixture retail-semantics
# 或手动建管理员：
# pnpm db:manage -F web -- create-user --login-name local.admin --display-name 本地管理员 --platform-admin true

# 7. 一键启动全部应用、Redis、Sandbox、两副本 Agent 与 Scheduler（需 Langfuse 加 --langfuse）
pnpm start
```

启动完成后，再完成两步页面核对：

1. 打开 <http://127.0.0.1:8100/login>，进入「**平台管理 → PromptOps**」，导入随包提示词并执行「**整体发布**」（确认生成最新快照）。
2. 新开终端运行 `pnpm smoke --memory` 验证全链路健康；如为跨度很大的版本切换导致老库迁移链冲突，可按 [上篇指南 Q8](./pre-lesson-14-setup-guide.md#q8本地数据库搞乱了怎么干净重置-compass_web-和-compass_agent) 重置数据卷后重新执行第 5～7 步。

---

## 四、高频增量排障清单

| 报错 / 现象                                              | 常见根因                                                                                    | 解决方式                                                                                                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm start` 报端口 `8100`～`8103` 被占用                | 之前手动启动的 `pnpm dev` 或残留进程未退出                                                  | 直接执行 `pnpm restart`（如需观测执行 `pnpm restart -- --langfuse`），脚本会自动优雅清理端口再重启。                                                 |
| `pnpm start` 报找不到 `work/sandbox/local.env`           | 未做过第 18 课沙箱首次初始化                                                                | 先执行 `pnpm sandbox init`，再重新执行 `pnpm start`。                                                                                                |
| Chat 发送受管分析任务被拒，提示缺少提示词快照            | 未在 Web 完成第 21 课 PromptOps 首次导入与发布                                              | 用平台管理员进入「平台管理 → PromptOps」预览导入随包文件并点击「整体发布」。                                                                         |
| 持久 Run 启动或恢复失败，提示状态密钥缺失/解密失败       | `.env` 漏填 `COMPASS_RUNTIME_STATE_KEY`，或切换环境时换了不同的 Fernet 密钥                 | 生成独立 Fernet 密钥填入 `COMPASS_RUNTIME_STATE_KEY` 并妥善保存，重启服务。                                                                          |
| Agent `/readyz` 返回 503 且日志提示策略指纹失配          | 调整了集群并发/积压配额环境变量，与数据库既有 `policy_sha256` 不一致                        | 先执行 `pnpm stop`，在 `compass_agent` 库执行 `UPDATE agent_runtime_control SET policy_sha256 = NULL WHERE key = 'execution';` 后重新 `pnpm start`。 |
| 提问“销售额”时未触发部门口径解析                         | `COMPASS_SEMANTIC_WORKSPACES` 留空，或未导入 `retail-semantics` 教学包                      | 运行 `pnpm db:seed -F web -- --fixture retail-semantics`，把目标工作区 UUID 写入 `.env` 的 `COMPASS_SEMANTIC_WORKSPACES` 并重启。                    |
| 第 23 课知识库检索只走 `lexical`，未走 `hybrid` 向量检索 | 未启用 OpenAI Provider，或启用了多个 OpenAI Provider 但未填 `COMPASS_EMBEDDING_PROVIDER_ID` | 按 [模型供应商接入指南](./model-provider-setup-guide.md) 确认 OpenAI Provider 与 `COMPASS_EMBEDDING_PROVIDER_ID` 配置。                              |
