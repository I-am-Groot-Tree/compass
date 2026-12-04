# 第 20 课跟随开发指南：异步调度、多副本接管与资源治理

> [← 上一课：第 19 课](./lesson-19.md) · [返回总指南](../README.md) · [下一课：第 21 课 →](./lesson-21.md)

| 项                | 内容                                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 实现 Agent 多副本消费持久队列与跨实例租约接管、同镜像 Scheduler 定时任务触发交付、集群/租户配额与策略指纹校验，并交付日常一键启停入口 `pnpm start / stop / restart` |
| **唯一 SDD 目录** | `mai-specs/984-lesson-20-production-agent-runtime`（延伸参考 `980-generic-agent-runtime`、`976-runtime-model-metadata`）                                            |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 20 课）                                                                                                     |
| **课堂运行文档**  | [docs/lesson-20-production-runtime.md](../../lesson-20-production-runtime.md) · [ADR 0005](../../adr/0005-production-run-scheduler.md)                              |
| **涉及子系统**    | `apps/agent`（队列消费、租约心跳与接管、`scheduler/`）、`apps/web`（定时任务页面与 Chat 定时工具）、`scripts/`（`start/stop/restart`）、`deploy/`、`contracts`      |
| **数据库变更**    | Web 保持 `0003`；Agent `0009 → 0010`（`0010_run_scheduler.py`）与 `0015`（`0015_scheduled_tasks.py`）；若补齐 `976` 另含 `0013_model_generation_profile.py`         |
| **前置基线**      | 个人 `my/L19-done`（参考历史提交：`d5d36e5` 为进入 L21 前的完整状态）                                                                                               |

---

## Step 1：确认起点与代码分支

```bash
git status -sb
git tag -l "my/L*"
```

---

## Step 2：本课环境变量（`.env`）与启动入口升级

### 2.1 在根 `.env` 中补充本课新增变量

```dotenv
# 多副本与消费槽配置
COMPASS_AGENT_REPLICAS=2
COMPASS_RUNTIME_CONSUMER_SLOTS=1
COMPASS_RUNTIME_KEY_VERSION=local-v1

# Scheduler 专用数据库角色、内部地址与独立令牌（令牌至少 16 字符，独立于 COMPASS_AGENT_SERVICE_TOKEN）
COMPASS_SCHEDULER_DATABASE_URL=postgresql+psycopg://compass_agent_scheduler:compass_agent_scheduler_local_only@127.0.0.1:55432/compass_agent
COMPASS_SCHEDULER_AGENT_URL=http://127.0.0.1:8102
COMPASS_SCHEDULER_TOKEN=compass_scheduler_local_only

# 集群与每租户并发租约、积压配额与租约续期秒数
COMPASS_RUNTIME_MAX_ACTIVE=1000
COMPASS_RUNTIME_MAX_BACKLOG=3000
COMPASS_RUNTIME_TENANT_ACTIVE=200
COMPASS_RUNTIME_TENANT_BACKLOG=20
COMPASS_RUNTIME_TENANT_OVERRIDES={}
COMPASS_RUNTIME_LEASE_SECONDS=15
```

### 2.2 一键启停命令（本课落地后替代手工多终端启动）

```bash
pnpm start                 # 自动拉起 PG/Redis/Sandbox、迁移并启动 Web/Home/Memory/两副本 Agent/Scheduler
pnpm start --langfuse      # 同时拉起并接入本地 Langfuse（8104）
pnpm restart               # 自动清理 8100~8103 端口占用并重启
pnpm stop                  # 停止全部应用与依赖容器，保留数据卷
```

---

## Step 3：本课数据库结构与迁移 SQL

- **Web 主库（`web/main`）**：无新增迁移（保持 `0003`）。
- **Agent 主库（`agent/main`）**：
  - 核心迁移：`0010_run_scheduler.py`（队列与租户公平调度）→ `0015_scheduled_tasks.py`（定时计划、触发记录、运行控制与 `agent_runtime_control` 策略指纹表）。
  - 建议同步补做 `976-runtime-model-metadata`（`0013_model_generation_profile.py`，为第 24 课上下文窗口预算提前准备好模型元数据）。
- **重要：先重新供应 Scheduler 角色再迁移**：
  ```bash
  pnpm db:provision -F agent   # 供应 compass_agent_scheduler 角色及最小权限
  pnpm db:sql -F agent
  pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  ```
- **策略指纹提示**：若之后调整了配额参数导致 Agent `/readyz` 返回 503，先 `pnpm stop`，在 `compass_agent` 库执行 `UPDATE agent_runtime_control SET policy_sha256 = NULL WHERE key = 'execution';` 再重启。

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/984-lesson-20-production-agent-runtime/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html`（离线图解版）
3. `spec/PRD.md`（21 项 AC）
4. `design/TECH_DESIGN.md`、`design/CODE_DESIGN.md`、`review/design_review.md`、`review/runtime-failure-config.md`
5. `test/TEST_PLAN.md`、`test/FAILURE_MATRIX.md`、`test/ACCEPTANCE.md`
6. [docs/lesson-20-production-runtime.md](../../lesson-20-production-runtime.md)

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/984-lesson-20-production-agent-runtime/review
cp ../compass-ref/mai-specs/984-lesson-20-production-agent-runtime/BRIEF.md \
   mai-specs/984-lesson-20-production-agent-runtime/
cp -R ../compass-ref/mai-specs/984-lesson-20-production-agent-runtime/spec \
      ../compass-ref/mai-specs/984-lesson-20-production-agent-runtime/design \
      ../compass-ref/mai-specs/984-lesson-20-production-agent-runtime/test \
      mai-specs/984-lesson-20-production-agent-runtime/
cp ../compass-ref/mai-specs/984-lesson-20-production-agent-runtime/review/design_review.md \
   ../compass-ref/mai-specs/984-lesson-20-production-agent-runtime/review/runtime-failure-config.md \
   mai-specs/984-lesson-20-production-agent-runtime/review/
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（5 批）

1. **批次 1（数据库迁移与角色供应）**：落地 `0010`、`0015` 迁移及 `compass_agent_scheduler` 角色供应，同步校验派生 SQL。
2. **批次 2（多副本消费队列与租约接管）**：实现持久队列领取、心跳续租、租约过期后另一副本安全接管、集群/租户配额与策略指纹检查。
3. **批次 3（独立 Scheduler 进程与定时触发）**：实现 `compass_agent.scheduler.main`（支持 `--check`）扫描到期 Cron + IANA 时区计划并经内部 HTTP 幂等交付给 Agent。
4. **批次 4（契约同步与 Web/Chat 定时任务管理）**：运行 `pnpm contracts`，落地 Web「定时任务」页面及 Chat 内查询/修改定时计划（带确认审批卡）。
5. **批次 5（一键启停与部署编排）**：落地 `scripts/start.mjs` / `stop.mjs` / `restart.mjs` 与 `deploy/compose` 多副本网关配置。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/lesson-20-production-runtime.md 与 mai-specs/984-lesson-20-production-agent-runtime/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、review/design_review.md、test/FAILURE_MATRIX.md、test/TEST_PLAN.md）。
当前工作区已完成第 19 课。请先做现状对齐并拆出 5 个可验证实施批次供我确认；确认后调用 /my-implement-code 逐批落地，同步生成派生 SQL 与前后端契约，最后调用 /my-review-code 审查。
```

---

## Step 6：启动、验收、调优与打 Tag

### 6.1 工程门禁与一键启动

```bash
pnpm contracts
pnpm contracts:check
pnpm db:provision -F agent
pnpm db:migrate -F agent
pnpm format
pnpm check
pnpm build

# 验证 Scheduler 独立检查与全栈一键启动
uv run --locked --env-file .env --package compass-agent python -m compass_agent.scheduler.main --check
pnpm start
# 另开终端执行全链路验收
pnpm smoke --memory
```

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/production-runtime.spec.ts`）

1. **多副本接管验证**：启动 2 个 Agent 副本，发起一个多步分析 Run，手动杀掉正在执行该 Run 的那个 Worker 进程，等待租约到期（默认 15 秒）后观察另一副本接管并推进完成，无重复提交副作用。
2. **Web + Chat 联动定时任务**：在 Web「定时任务」新建带 Cron 和 `Asia/Shanghai` 时区的任务并触发；再在 Chat 中查询同名计划、修改触发时间并在确认卡批准，回到 Web 核对版本号递增与执行历史。
3. **策略失配反例**：故意用不同配额启动第二副本，验证其 `/readyz` 返回 503 拒绝接单。

### 6.3 复盘对照与保存个人检查点

对照 `../compass-ref`，重点复盘：**为什么 Scheduler 通过内部 HTTP 走统一受理入口而绝不绕过准入直接插 Run、租约接管怎样防止双脑并发执行、为什么所有副本必须强制对齐策略指纹**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 20 课异步调度、多副本接管与定时任务"
git tag my/L20-done
```

> [← 上一课：第 19 课](./lesson-19.md) · [返回总指南](../README.md) · [下一课：第 21 课｜Context Runtime 与 PromptOps →](./lesson-21.md)
