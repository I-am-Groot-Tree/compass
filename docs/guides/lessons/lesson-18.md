# 第 18 课跟随开发指南：统一工具执行、MCP 与 Sandbox

> [← 上一课：第 17 课](./lesson-17.md) · [返回总指南](../README.md) · [下一课：第 19 课 →](./lesson-19.md)

| 项                | 内容                                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 构建统一 Tool Executor，收口内置工具（`in_process`）、个人远端 MCP 与本地 OpenSandbox/NFS 隔离 Python 计算，支持串并行批次策略、租约核对与 PNG 产物发布    |
| **唯一 SDD 目录** | `mai-specs/986-lesson-18-tool-execution-sandbox`（架构收敛参考 `979-tool-catalog`、`978-showcase-isolation`）                                              |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 18 课）                                                                                            |
| **课堂运行文档**  | [docs/lesson-18-tool-runtime.md](../../lesson-18-tool-runtime.md) · [ADR 0003](../../adr/0003-tool-sandbox.md)                                             |
| **涉及子系统**    | `apps/agent`（`tools/` 统一注册/调度/MCP/Sandbox）、`deploy/sandbox`（OpenSandbox + NFS-Ganesha）、`apps/web`（个人 MCP 配置与 PNG 产物展示）、`contracts` |
| **数据库变更**    | Web 保持 `0003`；Agent `0007 → 0008`（`0008_tool_runtime.py`：个人 MCP 连接与 Sandbox 分配/卷租约表）                                                      |
| **前置基线**      | 个人 `my/L17-done`                                                                                                                                         |

---

## Step 1：确认起点与代码分支

```bash
git status -sb
git tag -l "my/L*"
```

> 必读局部规则：开始改动 Agent 工具体系前，先阅读 `apps/agent/AGENTS.md`（或参考目录 `../compass-ref/apps/agent/AGENTS.md`）与 `../compass-ref/apps/agent/src/compass_agent/tools/README.md`，遵守工具目录独立存放与 `runtime/` 解耦约束。

---

## Step 2：本课环境变量（`.env`）与 OpenSandbox / NFS 基础设施

### 2.1 本课新增 `.env` 变量

```dotenv
# Sandbox 基础配置（执行 pnpm sandbox init 后会生成私有 work/sandbox/local.env 覆盖启用）
COMPASS_SANDBOX_ENABLED=false
COMPASS_SANDBOX_DOMAIN=127.0.0.1:8112
COMPASS_SANDBOX_IMAGE=compass-sandbox-python:lesson18
COMPASS_SANDBOX_HOST_ID=lesson18-local
COMPASS_SANDBOX_SLOTS=16
COMPASS_SANDBOX_VOLUME_PREFIX=compass-sandbox-slot

# 个人远端 MCP 接入 HTTPS Origin 白名单（逗号分隔；本地测试夹具另配 LOCAL_FIXTURE）
COMPASS_MCP_ALLOWED_ORIGINS=
COMPASS_MCP_LOCAL_FIXTURE_ORIGINS=

# 工具批次策略：serial（默认）/ parallel；失败策略：stop（默认）/ continue
COMPASS_TOOL_BATCH_MODE=serial
COMPASS_TOOL_FAILURE_MODE=stop
```

### 2.2 端口与本地隔离沙箱初始化（实现 `deploy/sandbox` 与 `scripts/sandbox.mjs` 后执行）

- 确认宿主机 `127.0.0.1:8112`（控制面）与 `20000～29999`（数据端口段）未被占用；默认 Docker 网络为 `172.29.18.0/24`（NAS `172.29.18.2`）。
- 初始化并启动 OpenSandbox + NFS-Ganesha（计算容器非 root UID 1000、1 CPU / 512 MiB、`dns+nft` 默认拒绝出网）：

```bash
# 1. 生成权限为 0600 的私有配置 work/sandbox/local.env（已有则保留）
pnpm sandbox init

# 2. 构建 Python / NAS 镜像、供应 16 个带标签 NFS 卷并启动控制面
pnpm sandbox up
pnpm sandbox status

# 3. 使用 pnpm dev 调试 Agent 时，加载沙箱配置后再启动
set -a && source work/sandbox/local.env && set +a
pnpm dev -F agent
```

> 停止沙箱用 `pnpm sandbox down`（保留卷）；查看沙箱日志用 `pnpm sandbox logs`。

---

## Step 3：本课数据库结构与迁移 SQL

- **Web 主库（`web/main`）**：无新增迁移（保持 `0003`）。
- **Agent 主库（`agent/main`）**：
  - 新增迁移：`0008_tool_runtime.py`（个人 MCP 连接加密凭据表、Sandbox 分配租约与卷归属表）。
  - 派生 SQL 校验与执行：
    ```bash
    pnpm db:sql -F agent
    pnpm db:sql:check -F agent
    pnpm db:migrate -F agent
    ```

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

1. `../compass-ref/mai-specs/986-lesson-18-tool-execution-sandbox/`：`BRIEF.md`、`design/TECH_DESIGN.html`、`spec/PRD.md`（13 项 AC）、`design/TECH_DESIGN.md`。
2. [docs/lesson-18-tool-runtime.md](../../lesson-18-tool-runtime.md)（包含完整的模块职责、Sandbox 生命周期超时上限、租约回收与 Python 绘图入参示例）。
3. 推荐延伸阅读 `../compass-ref/mai-specs/979-tool-catalog/design/TECH_DESIGN.html`（学习统一 `tools/builtin/<tool_name>/` 目录规范，一步写干净）。

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/986-lesson-18-tool-execution-sandbox
cp ../compass-ref/mai-specs/986-lesson-18-tool-execution-sandbox/BRIEF.md \
   mai-specs/986-lesson-18-tool-execution-sandbox/
cp -R ../compass-ref/mai-specs/986-lesson-18-tool-execution-sandbox/spec \
      ../compass-ref/mai-specs/986-lesson-18-tool-execution-sandbox/design \
      mai-specs/986-lesson-18-tool-execution-sandbox/
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（5 批）

1. **批次 1（`tools/` 分层与不可变 Run Registry）**：拆出独立 `tools/` 目录（不依赖 `runtime/`/`harness/`），实现 `ToolBatchPolicy`（16 工具 / 64 KiB 上限、先全批校验参数与审批、结果按模型原序回填）。
2. **批次 2（数据库迁移与个人 MCP 连接）**：落地 `0008_tool_runtime.py`、Fernet 加密凭据保存、分页发现与单连接并发配额。
3. **批次 3（本地 OpenSandbox / NFS 编排）**：落地 `deploy/sandbox` 与 `scripts/sandbox.mjs`（`init/up/status/logs/down`），启动验证 16 个 NFS 槽位与断网策略。
4. **批次 4（`python_analysis` 工具与 PNG 产物发布）**：基于 `source_query_id` 读取服务端授权快照，执行独立计算容器 + 只读取件容器，校验 PNG 尺寸与体积（≤512 KiB / 单 Run ≤2 MiB）后发布引用。
5. **批次 5（契约同步与 Web UI 接入）**：运行 `pnpm contracts`，接入个人 MCP 管理页、工具执行环境徽标与 Chat 内 PNG 图表渲染。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/lesson-18-tool-runtime.md 与 mai-specs/986-lesson-18-tool-execution-sandbox/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md）。
当前工作区已完成第 17 课。请先做现状对齐并拆分为 5 个可独立验证的实施批次；经我确认后调用 /my-implement-code 逐批实现，确保 tools/ 层与 runtime/、harness/ 保持单向依赖，并同步生成派生 SQL 与前后端契约，最后调用 /my-review-code 审查。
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

# 启动 Sandbox + 应用
pnpm sandbox up
set -a && source work/sandbox/local.env && set +a
pnpm dev
```

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/tool-runtime.spec.ts`）

1. **Python 隔离绘图主链**：在 Chat 要求先用 `database_query` 取某月各渠道销售额，再用 `python_analysis` 画柱状图输出 `/workspace/chart.png`，确认页面内正确渲染 PNG 图表且无残留计算容器。
2. **串并行批次对照**：将 `COMPASS_TOOL_BATCH_MODE` 改为 `parallel` 重启 Agent，发起需同时查多个维度的问题，验证独立查询并行完成且结果按模型调用原序回填。
3. **个人 MCP 工具**：在 Web 配置一条合规的远端 MCP 连接，新开会话触发发现并调用；验证未登记 Origin 被拦截、沙箱内 Python 访问外网被 `dns+nft` 拒绝。

### 6.3 复盘对照与保存个人检查点

对照 `../compass-ref/apps/agent/src/compass_agent/tools/`，重点复盘：**为什么取件要单独起只读取件容器而不直接复用计算容器、创建回包丢失时租约核对怎样避免泄漏、为什么 Agent 进程绝不能直接持有 Docker socket**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 18 课统一 Tool Executor、个人 MCP 与 OpenSandbox"
git tag my/L18-done
```

> [← 上一课：第 17 课](./lesson-17.md) · [返回总指南](../README.md) · [下一课：第 19 课｜持久运行与 HITL →](./lesson-19.md)
