# 第 19 课跟随开发指南：持久运行、Checkpoint 与 HITL

> [← 上一课：第 18 课](./lesson-18.md) · [返回总指南](../README.md) · [下一课：第 20 课 →](./lesson-20.md)

| 项                | 内容                                                                                                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 补齐 Session、消息、Run、Checkpoint 与产物全量持久化，引入 PostgreSQL Outbox + Redis Streams 实时续流、整页刷新完整恢复及 Human-in-the-Loop（HITL）人工确认暂停/继续                         |
| **唯一 SDD 目录** | `mai-specs/985-lesson-19-durable-runtime-hitl`（可选体验增强 `981-session-management`）                                                                                                      |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 19 课，含主方案与 HITL 增量方案）                                                                                                    |
| **课堂运行文档**  | [docs/lesson-19-durable-runtime.md](../../lesson-19-durable-runtime.md)                                                                                                                      |
| **涉及子系统**    | `apps/agent`（持久化服务、Outbox、Redis Streams、Checkpoint 恢复、HITL）、`deploy/compose`（Redis 8）、`apps/web`（稳定会话 URL、侧栏列表、恢复与审批卡）、`contracts`（`AgentResponse v2`） |
| **数据库变更**    | Web 保持 `0003`；Agent `0008 → 0009`（`0009_durable_runs.py`；若合并 `981` 另含 `0011_session_management.py`）                                                                               |
| **前置基线**      | 个人 `my/L18-done`                                                                                                                                                                           |

---

## Step 1：确认起点与代码分支

```bash
git status -sb
git tag -l "my/L*"
```

---

## Step 2：本课环境变量（`.env`）与 Redis 8 基础设施

### 2.1 生成本课新增的独立加密密钥与令牌

```bash
# 1. 生成独立的运行私有状态 Fernet 密钥（COMPASS_RUNTIME_STATE_KEY，不要与 COMPASS_MODEL_ENCRYPTION_KEY 混用，务必单独备份！）
uv run python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"

# 2. 生成外部受信任事件回调令牌（COMPASS_RUNTIME_EVENT_TOKEN，留空则关闭外部事件入口）
uv run python -c "import secrets; print(secrets.token_urlsafe(32))"
```

### 2.2 在根 `.env` 中补充本课新增变量

```dotenv
# 本地 Redis 8 Streams 配置（宿主机端口 56379）
COMPASS_REDIS_URL=redis://127.0.0.1:56379/0
COMPASS_REDIS_PASSWORD=compass_redis_local_only

# 独立 Fernet 密钥：加密持久 Checkpoint 与私有续接状态（必填）
COMPASS_RUNTIME_STATE_KEY=<粘贴刚才生成的第二把 Fernet 密钥>

# 外部受信任事件回调令牌（可选）
COMPASS_RUNTIME_EVENT_TOKEN=<粘贴随机令牌或留空>

# Agent 在恢复、交付与回看时向 Web 实时复核当前权限的内部地址
COMPASS_WEB_AUTHZ_URL=http://127.0.0.1:8100/api/internal/analysis/authorize
```

### 2.3 启动 Redis 8 容器（在 `deploy/compose/compose.yaml` 加入 `redis` 服务后执行）

```bash
docker compose --env-file .env -f deploy/compose/compose.yaml up -d --wait postgres redis
```

---

## Step 3：本课数据库结构与迁移 SQL

- **Web 主库（`web/main`）**：无新增迁移（保持 `0003`）。
- **Agent 主库（`agent/main`）**：
  - 核心迁移：`0009_durable_runs.py`（持久化 Session、Message、Run、Step、Attempt、Checkpoint、Outbox、命令回执、工具绑定、产物与 HITL 审批记录）。
  - 可选增强（`981-session-management`）：`0011_session_management.py`（会话语义标题与软删除）。
- 新增迁移后执行：
  ```bash
  pnpm db:sql -F agent
  pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  ```

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/985-lesson-19-durable-runtime-hitl/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html` 与 `design/HITL_DESIGN.html`（双图解方案，必看）
3. `spec/PRD.md`（19 项 AC）
4. `design/TECH_DESIGN.md`、`design/DATA_DESIGN.md`、`design/REDIS_DESIGN.md`、`design/HITL_DESIGN.md`、`design/CODE_DESIGN.md`
5. `review/design_review.md`、`test/TEST_PLAN.md`、`test/ACCEPTANCE.md`
6. [docs/lesson-19-durable-runtime.md](../../lesson-19-durable-runtime.md)

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/985-lesson-19-durable-runtime-hitl/review
cp ../compass-ref/mai-specs/985-lesson-19-durable-runtime-hitl/BRIEF.md \
   mai-specs/985-lesson-19-durable-runtime-hitl/
cp -R ../compass-ref/mai-specs/985-lesson-19-durable-runtime-hitl/spec \
      ../compass-ref/mai-specs/985-lesson-19-durable-runtime-hitl/design \
      ../compass-ref/mai-specs/985-lesson-19-durable-runtime-hitl/test \
      mai-specs/985-lesson-19-durable-runtime-hitl/
cp ../compass-ref/mai-specs/985-lesson-19-durable-runtime-hitl/review/design_review.md \
   mai-specs/985-lesson-19-durable-runtime-hitl/review/
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（5 批，本课改动较大，务必拆批验证）

1. **批次 1（基础设施与 0009 持久化数据层）**：在 Compose 新增 Redis 8（AOF 开启、端口 `56379`），落地 `0009_durable_runs.py` 与实体仓库。
2. **批次 2（Outbox + Redis Streams + `AgentResponse v2` 投影）**：实现关键状态先提交 PostgreSQL Outbox 再发布 Redis Streams，确保实时 SSE 与持久 Message 共用同一协议。
3. **批次 3（Checkpoint 加密保存、advisory lock 与中断恢复）**：用 `COMPASS_RUNTIME_STATE_KEY` 加密保存 Checkpoint，实现重启后待恢复展示、显式继续、已派发未知结果进入核对（绝不盲目重放副作用）。
4. **批次 4（HITL 人工审批与外部事件）**：落地审批等待点、批准/拒绝回执幂等、`COMPASS_WEB_AUTHZ_URL` 恢复前实时权限复核。
5. **批次 5（契约同步与 Web 持久会话 UI）**：运行 `pnpm contracts`，落地稳定会话 URL、侧栏会话列表、整页刷新完整恢复、暂停/继续按钮与 `.durable-approval` 审批卡。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md、docs/lesson-19-durable-runtime.md 与 mai-specs/985-lesson-19-durable-runtime-hitl/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、DATA_DESIGN.md、REDIS_DESIGN.md、HITL_DESIGN.md、review/design_review.md、test/TEST_PLAN.md）。
本课体量较大，请先做现状对齐并拆分为 5 个可独立测试的实施批次给我确认；确认后调用 /my-implement-code 逐批落地并验证，最后调用 /my-review-code 审查。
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

docker compose --env-file .env -f deploy/compose/compose.yaml up -d --wait postgres redis
pnpm sandbox up
set -a && source work/sandbox/local.env && set +a
pnpm dev
```

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/durable-history.spec.ts`）

1. **刷新零丢失**：发起一轮含多步工具调用与图表的分析，在运行中或完成后刷新浏览器页面，确认 URL 稳定、消息/执行时间线/图表与实时输出完全一致。
2. **进程重启恢复**：在 Run 执行中途重启 Agent 进程，确认页面显示「待恢复」；点击继续后从最近 Checkpoint 接续完成，不重复执行已完成工具。
3. **HITL 批准与拒绝正反例**：触发需要人工确认的动作，分别验证「批准后在原轮次继续完成」与「拒绝后安全停止、不执行副作用」，并验证成员权限被撤销后无法继续恢复。

### 6.3 复盘对照与保存个人检查点

对照 `../compass-ref/apps/agent/src/compass_agent/runtime/`，重点复盘：**Outbox 怎样消除数据库与 Redis 双写不一致、为什么恢复前必须重新回调 Web 复核权限、QuickJS 工作流如何靠冻结输入与已记录宿主结果确定性重放**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 19 课持久运行、Redis Streams 与 HITL"
git tag my/L19-done
```

> [← 上一课：第 18 课](./lesson-18.md) · [返回总指南](../README.md) · [下一课：第 20 课｜异步调度与多副本 →](./lesson-20.md)
