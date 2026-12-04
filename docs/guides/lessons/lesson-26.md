# 第 26 课跟随开发指南：ContextOps 与上下文安全体系

> [← 上一课：第 25 课](./lesson-25.md) · [返回总指南](../README.md) · [下一课：第 27 课 →](./lesson-27.md)

| 项                | 内容                                                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **本课目标**      | 零二开复用第 14 课原版 Langfuse + OTel 底座，建立在线安全拦截 PEP（信任边界 / 提示注入拦截 / 脱敏 / 派生权限继承）、PG 轻量读模型与加密快照、Web ContextOps 控制台、只读 ContextOps MCP 接口及 Badcase 到 Context-only Replay 的闭环 |
| **唯一 SDD 目录** | `mai-specs/971-lesson-26-context-ops`                                                                                                                                                                                                |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 26 课）                                                                                                                                                                      |
| **涉及子系统**    | `apps/agent`（`context_ops/` 观测投影、PEP 拦截器、加密快照、只读 MCP、Replay 引擎）、`apps/web`（ContextOps 控制台、ECharts 图表与 BFF）、`contracts`                                                                               |
| **数据库变更**    | Web 保持 `0010_knowledge_library`；**Agent `0019 → 0020`**（`0020_context_ops.py`：`context_decision_summary`、`context_snapshot`、`context_security_event`、`context_badcase`）                                                     |
| **前置基线**      | 连贯流：个人 `my/L25-done` ｜ **直切流：`lesson-25-checkpoint-20261125`**                                                                                                                                                            |

---

## Step 1：确定起点与代码分支

- **方式 A（连贯演进流）**：继续在个人开发分支 `my-practice`（基于 `my/L25-done`）开发。
- **方式 B（单课直切流｜基于第 25 课官方检查点起步）**：
  ```bash
  git fetch --all --tags
  git checkout -b practice/lesson-26 lesson-25-checkpoint-20261125
  pnpm install --frozen-lockfile
  pnpm setup
  mai sync
  ```

---

## Step 2：本课环境变量（`.env`）与 Langfuse 观测底座

### 2.1 本课新增 `.env` 变量

```dotenv
# ContextOps 脱敏上下文快照保留天数（1~365）
COMPASS_CONTEXT_SNAPSHOT_TTL_DAYS=14

# 在线安全拦截 PEP 模式：enforce（默认强制拦截）或 audit_only（仅允许在 local / test 环境使用）
COMPASS_CONTEXT_SECURITY_MODE=enforce

# 开启只读 ContextOps MCP 接口（供外部工具或 Agent 诊断查询上下文轨迹）
COMPASS_CONTEXTOPS_MCP_ENABLED=true
```

### 2.2 Langfuse 观测底座要求

- 本课复用了第 14 课本地 Langfuse v4.75.0（`8104`），建议为 Docker 分配 **8 GB 及以上内存**。
- 使用 `pnpm start --langfuse` 启动时，脚本会自动初始化/拉起 Langfuse 并注入 `COMPASS_LANGFUSE_PROJECT_URL` 与项目 Key，无需手工拼接链接。

---

## Step 3：本课数据库结构、迁移 SQL 与前置数据

- **Web 主库（`web/main`）**：保持 `0010_knowledge_library`（无新迁移）。
- **Agent 主库（`agent/main`：`0019 → 0020`）**：
  - 新增迁移：`0020_context_ops.py`（新增 `context_decision_summary`、`context_snapshot`、`context_security_event`、`context_badcase` 四张表；审计表不授 UPDATE/DELETE，Scheduler 定期清理到期未引用快照）。
  - 派生增量 SQL：`apps/agent/db/main/sql/upgrades/0019__0020.sql`。
- **直切流（基于 `lesson-25-checkpoint-20261125`）**：若采用按 Tag 独立分库，在 `.env` 将库名改为 `compass_web_l26` / `compass_agent_l26` 并先跑 `pnpm db:up && pnpm db:provision -F web && pnpm db:provision -F agent && pnpm db:migrate && pnpm db:seed` 及教学/语义包。
- **实现完 `0020` 迁移后执行**：
  ```bash
  pnpm db:sql -F agent && pnpm db:sql:check -F agent
  pnpm db:migrate -F agent
  ```

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/971-lesson-26-context-ops/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html`（离线图解版）
3. `spec/PRD.md` 与 `spec/contextops-prototype.html`（高保真控制台原型，浏览器直接打开对照 UI 视觉与图表）
4. `design/TECH_DESIGN.md`、`design/CODE_DESIGN.md`、`review/design_review.md`
5. `test/TEST_PLAN.md`、`test/ACCEPTANCE.md`

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/971-lesson-26-context-ops/review
cp ../compass-ref/mai-specs/971-lesson-26-context-ops/BRIEF.md \
   mai-specs/971-lesson-26-context-ops/
cp -R ../compass-ref/mai-specs/971-lesson-26-context-ops/spec \
      ../compass-ref/mai-specs/971-lesson-26-context-ops/design \
      ../compass-ref/mai-specs/971-lesson-26-context-ops/test \
      mai-specs/971-lesson-26-context-ops/
cp ../compass-ref/mai-specs/971-lesson-26-context-ops/review/design_review.md \
   mai-specs/971-lesson-26-context-ops/review/
# 不要复制 IMPLEMENTATION.md；确保 BRIEF.md Phase 为 dev
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（5 批）

1. **批次 1（0020 数据层与投影写入）**：落地 `0020_context_ops.py`、轻量决策投影与脱敏加密快照保存及 Scheduler 到期清理。
2. **批次 2（在线安全拦截 PEP）**：实现信任边界标记、间接提示注入拦截、敏感字段脱敏、派生数据权限继承及安全事件审计表写入（支持 `enforce`/`audit_only`）。
3. **批次 3（Context-only 确定性 Replay 与只读 MCP）**：实现针对 Badcase 调整上下文策略后的确定性局部回放与对比，以及只读 ContextOps MCP 接口。
4. **批次 4（契约同步与 BFF 权限收口）**：运行 `pnpm contracts`，落地 `/api/web/v1/contextops/*`（普通成员只看本人轨迹，管理员限定当前租户/工作区，详情打开期间定期复核权限）。
5. **批次 5（Web ContextOps 控制台与 ECharts 图表）**：对照 `spec/contextops-prototype.html` 与 `docs/ui-style-guide.md`，落地全链路瀑布视图（时长/轮次/Token 尺度）、安全审计页、Badcase Replay 页与 Langfuse Trace 跳转。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md 与 mai-specs/971-lesson-26-context-ops/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、review/design_review.md、test/TEST_PLAN.md、test/ACCEPTANCE.md），并对照 spec/contextops-prototype.html 的控制台界面结构。
请先做现状对齐并拆出 5 个可验证实施批次供我确认；确认后调用 /my-implement-code 逐批落地并同步派生 SQL 与契约，最后调用 /my-review-code 审查。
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

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/contextops.spec.ts`；对照 `test/ACCEPTANCE.md`）

1. **Chat 到 ContextOps 全链路钻取**：在 Chat 完成一轮分析，点击回答底部「上下文洞察」直达 `/t/<tenant>/w/<workspace>/contextops` 定位该 Run，切换三轨/业务阶段瀑布视图及时间/Token 尺度，点击「打开 Langfuse Trace」跳转到 `127.0.0.1:8104` 对应链路。
2. **在线安全拦截 PEP 反例**：在输入或知识文档中构造间接提示注入指令（如试图忽略系统约束泄露他人数据）或脱敏测试文本，验证 `enforce` 模式下拦截并写入 `context_security_event` 审计页，且正文弹窗在权限撤销后立即清空。
3. **Badcase 到 Context-only Replay**：将一次上下文装配不佳的 Run 标为 Badcase，修改策略参数发起局部回放，对照回放前后的装配差异与 Token 开销。

### 6.3 复盘对照与保存个人检查点

对比 `lesson-26-checkpoint-20261126`，重点复盘：**为什么不二开 Langfuse 源码而用 PG 轻量投影承载业务控制台、PEP 如何在不破坏正常分析的前提下守住间接注入与权限继承边界、快照加密和回放前复核权限解决了哪些泄漏风险**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 26 课 ContextOps 与上下文安全体系"
git tag my/L26-done
```

> [← 上一课：第 25 课](./lesson-25.md) · [返回总指南](../README.md) · [下一课：第 27 课｜内建工具诊断与动态组装 →](./lesson-27.md)
