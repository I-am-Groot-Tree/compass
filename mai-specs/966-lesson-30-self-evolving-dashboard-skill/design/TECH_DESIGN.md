# 第 30 课｜DataAgent 场景 Skill（下）：脚本协同、文件自进化与高管看板报告构建 技术方案

> Feature：966 | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | 预审记录：[review/design_review.md](../review/design_review.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@ab2e238`（逻辑依赖第 29 课 `0023`） | 状态：待评审

> Compass 项目规则：[数据所有权与 SQL 迁移管理规范](../../../docs/database-migrations.md) · [Agent 局部规则](../../../apps/agent/AGENTS.md) · [Web UI 样式规范](../../../docs/ui-style-guide.md)

## 需求依据与验收

本方案以 [PRD.md](../spec/PRD.md) 为唯一有效需求源，完整覆盖 `FR-01～FR-09`、`FR-C01～FR-C03`、`BR-01～BR-09`、`NFR-01～NFR-04` 与 `AC-01～AC-06`，并落实 [design_review.md](../review/design_review.md) 已确认的全部 P0/P1 收敛口径与 4 项减法决策：

| 验收标准 | 对应需求与核心能力 | 本方案落地模块 |
|---|---|---|
| AC-01 | 沙箱脚本协同组装与五类硬校验 `100%` 拦截、OS 只读隔离 | §2.3.1 Sandbox 只读镜像、§2.3.2 双核心脚本与 `run_skill_script` 原语 |
| AC-02 | 对话预览一键发布、Web「看板」「报告空间」交互、权限复核与 `CP-02` 遮蔽 | §2.3.3 宿主回执与权限复核、§2.3.6 Web 看板与报告空间 |
| AC-03 | 异步自进化四步 `Evolution Gate`、临时指令过滤、红队拦截、跨会话零重犯与租户隔离 | §2.3.4 持久队列与 `SkillEvolutionPipeline` |
| AC-04 | Web「插件 → Skill」`scripts/` 只读检视、`learned/` 版本 Diff、人工修订与一键回滚 | §2.1.3 进化治理 API、§2.3.6 Skill 治理抽屉 |
| AC-05 | 静态脚本增益与三阶段时序序列评测可复现，生产代码零评测硬编码 | §2.3.7 双维评测套件 |
| AC-06 | `agent/main` `0023 → 0024` 迁移、完整/增量 SQL 一致性、`pnpm contracts:check` 零漂移 | §2.1.1 数据模型与迁移、§4 兼容性与发布恢复 |

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **生产级可靠性**：校验回执由 Agent 宿主进程签发并绑定内容哈希；异步自进化基于 PostgreSQL 持久队列与事务级 advisory lock 串行提交，支持多副本接管与自动坏版本熔断。
2. **稳定性优先**：报告正文文数核验采用结构化显式行内锚定标记（`[[ref:card_id:metric_key|显示值]]`），消除纯正则抽取中文报告的误报拦截；看板周期刷新执行全板权限预检与原子快照替换。
3. **高性能与槽位保护**：同一 Run 复用热 OpenSandbox 会话；后台 `Evolution Gate` Gate 3 配方微回归在 Agent 进程内纯 Python 受限运行，绝不抢占在线用户 4 槽位 OpenSandbox；看板列表与报告空间列表均采用摘要列投影，限制 `DashboardSpec` 体积与 SVG 点数上限。
4. **全链路可观测**：复用 `observability/observer.py`、`privacy.py` 与 `runtime/execution_trace.py`，将异步进化作业与源 `trace_id / source_run_id` 关联，暴露校验通过率、规则拦截分布、沙箱冷热耗时、进化门禁裁决与回滚率指标。
5. **最小化改动与不过度设计**：零新增数据库实例、零新增 `web/main` 迁移、零权限目录版本升级、零新增动态卷挂载设施；仅建 `agent/main` **4 张强类型核心表**，收口单一扁平工具原语 `run_skill_script` 保护模型 Prefix Cache，不引入重型微内核或万能 EAV 表。
6. **机制与场景严格分层（依赖反转）**：通用平台机制层（`run_skill_script`、`SkillEvolutionEngine`、通用校验基座、前端图表渲染容器）零硬编码具体 Skill 名称、文件名或零售指标；场景定制层通过声明式 Skill 清单（`skill.yaml`）与 3 个极简静态注册表（`ArtifactReceiptRegistry`、`EvolutionValidatorRegistry`、`CardRendererRegistry`）向上插拔，确保未来扩展新 Skill 或新行业看板零修改底座。

**明确复用的现有能力**：
- 第 18 课 `SandboxBackend`（[shared.py](../../../apps/agent/src/compass_agent/tools/sandbox/shared.py)）与 `SharedAllocations`（[shared_allocations.py](../../../apps/agent/src/compass_agent/tools/sandbox/shared_allocations.py)）
- 第 20 课 `SchedulerRunner`（[runner.py](../../../apps/agent/src/compass_agent/scheduler/runner.py)）与 Chat 侧带审批流的 `schedule_write`（[schedule_write](../../../apps/agent/src/compass_agent/tools/builtin/schedule_write/model_schema.py)）
- 第 22 课受治理指标查询 `query_metric` 与语义权限清单
- 第 26 课 `observability/` 与 `execution_trace.py`
- 第 29 课 `SkillRegistry`、`load_skill` 渐进加载与 Web `plugins/skills` 详情抽屉
- Web 已有 `echarts`（`SVGRenderer`）、`UiPageHeading`、`UiCodeBlock`、`AnalysisMarkdown` 与 `DEFAULT_TEMPLATES` 权限体系

### 1.2 整体架构

本架构严格遵守**单向依赖（场景定制层 L2 → 通用平台机制层 L1）**：L1 仅定义执行协议、清单规范、持久队列与注册表接口；L2 提供零售高管看板 Skill 包、业务资产持久化处理器与页面视图。

```mermaid
flowchart TB
    subgraph L2["场景定制层（Scene-Specific · 可随业务独立演进）"]
        WebPages["apps/web 业务页\n看板（总览/渠道/库存）/ 报告空间 / Skill 治理台"]
        SkillPkg["Skill 包：executive_dashboard_and_report\nskill.yaml + SKILL.md + 零售衍生脚本与逆向指标字典"]
        BizHandlers["看板/报告领域适配\nDashboardReceiptHandler + DashboardEvoValidator"]
    end

    subgraph L1["通用平台机制层（Scene-Agnostic · 稳定复用）"]
        WebEngine["apps/web 通用底座\nBFF 权限复核/遮蔽 + CardRendererRegistry (ECharts SVG)"]
        ScriptRT["Skill 脚本运行机制\nrun_skill_script 原语（读清单白名单 & SHA-256）\n+ ArtifactReceiptRegistry 宿主签发"]
        EvoEngine["通用文件自进化引擎\nSKIP LOCKED 持久队列 + pg_advisory_xact_lock\n+ Gate 1/2/4 通用门禁 + Gate 3 插件校验接口"]
        SandboxCore["OpenSandbox 只读镜像层\n/opt/compass/lib/dashboard_validator_core.py（通用校验基座）\n+ /opt/compass/skills/（0555 只读脚本）+ runner/collector"]
        Obs["Observability\nTrace 关联 / SLO 指标 / Privacy 脱敏"]
    end

    subgraph PG["agent/main (PostgreSQL 17 · 0024)"]
        T1["dashboard_asset"]
        T2["report_asset"]
        T3["skill_learned_version"]
        T4["skill_evolution_job"]
    end

    WebPages --> WebEngine
    SkillPkg -->|"声明式清单注入"| ScriptRT
    SkillPkg -->|"声明 learned_files Schema"| EvoEngine
    BizHandlers -->|"静态注册 ReceiptHandler"| ScriptRT
    BizHandlers -->|"静态注册 Gate 3 Validator"| EvoEngine
    WebEngine -->|"内部 HTTP 契约"| ScriptRT
    ScriptRT --> SandboxCore
    ScriptRT --> T1
    ScriptRT --> T2
    ScriptRT -->|"Run 终态写信号"| T4
    EvoEngine --> T4
    EvoEngine -->|"原子提交/熔断/回滚"| T3
    ScriptRT -->|"按清单加载健康 active learned/"| T3
    L1 --> Obs
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| D-01 只读脚本交付 | 将签名 `scripts/*.py` 随沙箱镜像打进 `/opt/compass/skills/`（root `0555` 只读），运行前校验 SHA-256。零新卷设施，与现有 `runner.py` 一致。 | 脚本更新需重建沙箱镜像（与 BR-02/Scope 要求“脚本变更走研发发布”一致）；备选 OpenSandbox 动态只读 PVC 运维复杂度过高。 | 已确认（P0-01） | §2.3.1 |
| D-02 宿主签发校验回执 | 由 Agent 宿主进程根据 `collector.py` 输出计算 `SHA-256(spec + report + learned_version_id)` 存草稿表；发布仅传 `draft_id / receipt_id`。杜绝模型或前端伪造回执。 | 增加草稿态记录生命周期（自动过期清理）；备选由脚本返回明文回执给模型透传存在篡改风险。 | 已确认（P0-02） | §2.3.3 |
| D-03 权限判定与刷新语义 | 复用既有权限目录：`module.analysis + module.boards/reports` 判写权限，仅 `module.boards/reports` 判只读；刷新前全板权限预检，任一失权拒绝刷新。 | 不新增 `boards.write` 细粒度权限，保持 `PERMISSION_CATALOG_VERSION = "3"` 零破坏；后续若需独立“仅看板维护者”再扩目录。 | 已确认（P0-02） | §2.3.3 |
| D-04 持久进化队列与串行锁 | 新增 `skill_evolution_job` 表 + `SKIP LOCKED` 消费 + `pg_advisory_xact_lock` 短事务串行提交，支持多副本、幂等去重与成本配额。 | 多 1 张轻量任务表；备选 `BackgroundTasks` 重启丢任务且无并发保护。 | 已确认（P0-03） | §2.3.4 |
| D-05 坏版本自动熔断 | `learned_version` 生效后连续 3 次引发校验脚本配方冲突即标 `degraded` 并告警，允许 Run 降级 L0 基线。 | 需记录单版本连续失败计数；避免 LLM 误判污染整个工作区。 | 已确认（P0-04） | §2.3.4 |
| D-06 Gate 3 进程内校验 | 后台 `Evolution Gate` 的 Schema/配方兼容微回归在 Agent 进程内纯 Python 受限运行，绝不占在线 4 槽位 OpenSandbox。 | 需保持校验逻辑无副作用且设严格 CPU/内存边界；避免后台任务打爆在线沙箱配额。 | 已确认（P1-01） | §2.3.4 |
| D-07 显式行内文数锚定 | 报告正文使用 `[[ref:card_id:metric_key\|显示值]]` 标记，校验脚本按统一容差（`<= 0.5%`）做 `100%` 精确核验，前端直接渲染溯源角标。 | 需在 `SKILL.md` 规范该行内语法；彻底消除中文报告正则抓取年份/序号/约数的高误报。 | 已确认（P1-02） | §2.3.2 |
| D-08 单一工具原语 `run_skill_script` | 符合 `apps/agent/AGENTS.md` ACI 红线，工作循环内 `tools[]` 字节序列恒定保护 Prefix Cache，报错转 `ActionableToolError`。 | 需由服务端做 `skill_name`/`script_name` 白名单分发；备选每脚本一个工具会破坏缓存与跨版本恢复。 | 已确认（P1-05） | §2.1.3 |
| D-09 四项减法收缩 | 本期关闭 `curated_exemplar` 提炼（保留枚举）；无独立 Compaction 定时任务（写入超限时 Gate 2 同步合并）；仅建 4 张表（图表/数据视图做投影）；刷新原子覆盖快照不做分支树。 | 若后续有高频手动调优需求再单独开启标杆提炼或独立压缩作业。 | 已确认（S-01～S-04） | §2.1.1 / §2.3.4 |
| D-10 机制与场景分层解耦 | 通过 Skill 声明式清单（`skill.yaml`）+ 3 个启动期静态注册表（`ArtifactReceiptRegistry`、`EvolutionValidatorRegistry`、`CardRendererRegistry`）+ 沙箱通用校验基座实现依赖反转；`DashboardSpec` 增加 `spec_version: "1.0"`。 | 不增加新表、不引入动态插件微内核，代码量几乎零增长；消除 `tools/builtin/` 与进化引擎对看板场景的硬编码依赖。 | 已确认（第二轮复审） | §1.2 / §2.3 / §2.4 |
| D-11 看板每日定时更新双模式 | 复用既有 `SchedulerRunner` 与 `schedule_write` 审批流，拆分为**模式 A（`asset_refresh` 确定性数据刷新，零 LLM 成本，默认）**与**模式 B（`agent_run` 定时重跑看板 Skill 更新图表与复盘报告）**，配合 `bindings_json` 相对滑动时间窗。 | 仅向既有 `agent_schedule`/`agent_schedule_trigger` 追加 4 个可空/带默认列，零新建调度基础设施；通过通用 `/assets/{kind}/{id}/refresh` 投递保持 Scheduler 场景无关。 | 已确认（第三轮补充） | §2.1.1 / §2.3.3 / §2.4 |
| D-12 编译器双层契约、三列三版本分离与行级防串号 | ① 模型产出高层 `DashboardIntent`，由 `build_dashboard_bundle.py` 结合只读 `assets/component-catalog.json` 与模板编译出 12 列栅格 `DashboardSpec`；② `dashboard_asset` 内拆清 `spec_json`/`bindings_json`/`snapshot_json` 三列与三类版本号（不拆 7 表）；③ `snapshot_json` 绑定 `data_scope_fingerprint` 防跨区行级串号，定时刷新前核验指标版本防 `schema_drift`。 | 保持 4 张核心表与双脚本（不拆第 3 脚本、不做跨组件联动总线、不引入 `react-grid-layout`/`@tanstack/table`/`ajv`），以最小改动补齐生产安全与演进隔离。 | 已确认（第四轮收敛） | §2.1.1 / §2.3 / §2.4 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构与迁移设计

- **数据库所有权**：全部归属 `agent/main`（PostgreSQL 17）；`web/main` **零迁移**。
- **迁移唯一源**：`apps/agent/migrations/versions/0024_dashboard_assets_and_skill_evolution.py`（`down_revision = "0023"`，`revision = "0024"`）。
- **受管 SQL 交付路径**：
  - 完整初始化脚本：`apps/agent/db/main/sql/bootstrap.sql`（升级至 `0024`）
  - 增量升级脚本：`apps/agent/db/main/sql/upgrades/0023__0024.sql`
  - 摘要清单：`apps/agent/db/main/sql/manifest.json`（通过 `pnpm db:sql -F agent` 生成、`pnpm db:sql:check -F agent` 核验）
- **运行角色权限**：`compass_agent_runtime` 对 4 张新表仅授予 `SELECT, INSERT, UPDATE`（无 `DELETE`、无 DDL）；迁移同时清空 `agent_runtime_control.policy_sha256`，供新版消费者在锁内登记包含 `run_skill_script` 的执行策略指纹。
- **跨 App 逻辑引用**：`tenant_id`、`workspace_id`、`created_by_user_id`、`source_run_id`、`source_session_id` 均为逻辑 UUID，无跨库外键。

**核心 4 张表结构设计**：

1. **`dashboard_asset`（看板草稿与已发布资产，结构/查询/快照三列三版本分离）**
   - 主键与作用域：`id UUID PK`、`tenant_id UUID NOT NULL`、`workspace_id UUID NOT NULL`
   - 分类与状态：`category VARCHAR(32) NOT NULL`（应用导航映射 `overview | channels | inventory | custom`，数据库层不设死业务 ENUM 以便无迁移扩展新栏目）、`status VARCHAR(16) NOT NULL`（`draft | published | archived`）、`title VARCHAR(160) NOT NULL`
   - **三分离内容与独立版本号**：
     - `spec_json JSONB NOT NULL` + `spec_revision INTEGER NOT NULL DEFAULT 1`：纯声明式结构定义（含 `spec_version: "1.0"`、12 列栅格布局、组件类型/版本与 `dataset_id` 引用，不含业务数值数组），仅布局或组件变更时递增。
     - `bindings_json JSONB NOT NULL` + `query_revision INTEGER NOT NULL DEFAULT 1`：支持 `metric_query`（优先，记录 `metric_id` 与 `metric_version`）和受控参数化 `sql_query`（补充）两类查询计划，含滑动时间窗定义（`time_window_mode: "absolute" | "relative"` + `relative_expr`），仅口径或查询变化时递增。
     - `snapshot_json JSONB NOT NULL` + `snapshot_version INTEGER NOT NULL DEFAULT 1`：按 `dataset_id` 存共享聚合结果快照（多卡片共用同一 `dataset_id` 不重复存储，单条 `<= 256 KiB`），并记录生成时的 `data_scope_fingerprint CHAR(64)`（行级权限/区域范围指纹）；每日刷新仅原子替换 `snapshot_json` 与递增 `snapshot_version`，`spec_revision` 保持不变。
   - 摘要、校验与刷新健康：`summary_json JSONB NOT NULL`（顶栏 KPI 摘要、卡片数量与时间窗，专供列表投影查询）、`validation_receipt_sha256 CHAR(64) NOT NULL`、`validation_meta_json JSONB NOT NULL`、`refresh_health VARCHAR(24) NOT NULL DEFAULT 'healthy'`（`healthy | schema_drift | refresh_failed`）
   - 血缘与时间：`source_session_id UUID NOT NULL`、`source_run_id UUID NOT NULL`、`skill_name VARCHAR(64) NOT NULL`、`skill_version VARCHAR(32) NOT NULL`、`learned_version_id UUID`、`created_by_user_id UUID NOT NULL`、`published_at TIMESTAMPTZ`、`refreshed_at TIMESTAMPTZ`、`created_at TIMESTAMPTZ NOT NULL`、`updated_at TIMESTAMPTZ NOT NULL`
   - 索引：`idx_dashboard_asset_scope_cat (tenant_id, workspace_id, category, status, published_at DESC)`、`idx_dashboard_asset_run (source_run_id, status)`

2. **`report_asset`（深度复盘报告草稿与已发布资产）**
   - 主键与作用域：`id UUID PK`、`tenant_id UUID NOT NULL`、`workspace_id UUID NOT NULL`、`dashboard_id UUID REFERENCES dashboard_asset(id)`（同库关联）
   - 状态与内容：`status VARCHAR(16) NOT NULL`（`draft | published | archived`）、`title VARCHAR(160) NOT NULL`、`excerpt VARCHAR(300) NOT NULL`（仅脱敏/结构化概要，无权限时不返回）、`markdown_body TEXT NOT NULL`（`<= 128 KiB`，含 `[[ref:card_id:metric_key|显示值]]` 锚定标记）、`anchor_index_json JSONB NOT NULL`（已核验的锚点索引）、`validation_receipt_sha256 CHAR(64) NOT NULL`
   - 血缘：`source_session_id UUID NOT NULL`、`source_run_id UUID NOT NULL`、`learned_version_id UUID`、`created_by_user_id UUID NOT NULL`、`published_at TIMESTAMPTZ`、`created_at TIMESTAMPTZ NOT NULL`、`updated_at TIMESTAMPTZ NOT NULL`
   - 索引：`idx_report_asset_scope (tenant_id, workspace_id, status, published_at DESC)`、`idx_report_asset_dashboard (dashboard_id)`

3. **`skill_learned_version`（工作区 L1 进化文件不可变版本库）**
   - 主键与作用域：`id UUID PK`、`tenant_id UUID NOT NULL`、`workspace_id UUID NOT NULL`、`skill_name VARCHAR(64) NOT NULL`、`file_key VARCHAR(64) NOT NULL`（通用受控相对文件名，允许集合由各 Skill 自身 `skill.yaml` 声明；本课看板 Skill 声明 `dashboard_recipes.json`、`chart_and_narrative_rules.md`、`data_pitfalls.md`）
   - 版本与内容：`version_no INTEGER NOT NULL`、`parent_version_id UUID`、`is_active BOOLEAN NOT NULL DEFAULT FALSE`、`health_state VARCHAR(16) NOT NULL DEFAULT 'healthy'`（`healthy | degraded`）、`consecutive_failures INTEGER NOT NULL DEFAULT 0`、`content TEXT NOT NULL`、`content_sha256 CHAR(64) NOT NULL`、`token_count INTEGER NOT NULL`、`rule_count INTEGER NOT NULL`、`diff_unified TEXT NOT NULL`
   - 门禁与溯源：`signal_source VARCHAR(24) NOT NULL`（`baseline | user_revision | script_self_heal | curated_exemplar | admin_edit | admin_rollback`）、`gate_status VARCHAR(24) NOT NULL`（`committed | rejected_temporary | rejected_security | rejected_regression`）、`gate_reason TEXT`、`source_run_id UUID`、`actor_user_id UUID`、`created_at TIMESTAMPTZ NOT NULL`
   - 约束与索引：
     - 唯一约束：`uq_skill_learned_ver (tenant_id, workspace_id, skill_name, file_key, version_no)`
     - 部分唯一索引：`uq_skill_learned_active (tenant_id, workspace_id, skill_name, file_key) WHERE is_active = TRUE`（数据库层保证单文件任意时刻至多一个生效版本）
     - 查询索引：`idx_skill_learned_history (tenant_id, workspace_id, skill_name, file_key, created_at DESC)`

4. **`skill_evolution_job`（异步自进化持久化任务队列）**
   - 主键与幂等键：`id UUID PK`、`tenant_id UUID NOT NULL`、`workspace_id UUID NOT NULL`、`skill_name VARCHAR(64) NOT NULL`、`source_run_id UUID NOT NULL`、`source_trace_id VARCHAR(64)`、`signal_source VARCHAR(24) NOT NULL`、`signal_hash CHAR(64) NOT NULL`
   - 载荷与租约：`payload_json JSONB NOT NULL`（经 `privacy.py` 脱敏后的修订上下文与报错自愈摘要）、`status VARCHAR(16) NOT NULL`（`queued | running | succeeded | rejected | failed`）、`attempts INTEGER NOT NULL DEFAULT 0`、`max_attempts INTEGER NOT NULL DEFAULT 2`、`lease_owner VARCHAR(64)`、`lease_until TIMESTAMPTZ`、`last_error TEXT`、`result_version_ids JSONB`、`created_at TIMESTAMPTZ NOT NULL`、`updated_at TIMESTAMPTZ NOT NULL`
   - 约束与索引：
     - 幂等唯一约束：`uq_skill_evo_job_dedup (tenant_id, workspace_id, skill_name, source_run_id, signal_hash)`
     - 领取索引：`idx_skill_evo_job_poll (status, lease_until, created_at)`

5. **既有调度表兼容扩展（复用第 20 课 `SchedulerRunner`，零新建调度表）**
   - `agent_schedule` 追加：`target_kind VARCHAR(24) NOT NULL DEFAULT 'agent_run'`（`agent_run | asset_refresh`）、`target_asset_kind VARCHAR(32)`（如 `dashboard`）、`target_asset_id UUID`；存量计划平滑默认为 `agent_run`，零破坏。
   - `agent_schedule_trigger` 追加：`asset_refresh_id UUID`（唯一索引），并兼容更新 `ck_agent_trigger_state`：当 `delivery_status = 'submitted'` 时满足 `(run_id IS NOT NULL) OR (asset_refresh_id IS NOT NULL)`；`compass_agent_scheduler` 角色仅维持既有表读与状态更新权限，无需授予看板业务表访问权。

**`DashboardSpec` 与 `Snapshot` 体积与渲染硬约束**：
- `spec_json` 强制声明 `spec_version: "1.0"` 与 12 列栅格坐标（`(x, y, w, h)`）；单看板卡片 `1..12` 张；结构定义与数据快照彻底分离，单份 `snapshot_json <= 256 KiB`，单图表卡片数据点 `<= 500`，`ranking_table` 明细行 `<= 100` 行。
- 所有 `card.kind` 必须属于平台注册枚举：`kpi_card | dual_axis_combo | trend_line | stacked_composition | ranking_table`；禁止任何 HTML 字符串、`<script>`、回调函数字符串或未清洗富文本。
- 每张卡片通过 `datasetId` 引用共享快照，并声明 `binding: { datasetId, sourceQueryId, metricIds[], connectionId }`、`polarity: up_good | down_good | neutral` 与 `unit`。

#### 2.1.2 数据流设计

**主链路 1：对话构建 → 沙箱脚本组装/校验 → 宿主签发回执 → 一键发布**

```mermaid
sequenceDiagram
    participant U as 用户(Web)
    participant BFF as Web BFF
    participant RT as Agent Runtime
    participant SB as OpenSandbox (热复用)
    participant DB as agent/main

    U->>BFF: 请求构建全渠道看板与复盘报告
    BFF->>RT: 创建 Run (带当前成员授权清单)
    RT->>DB: 读取 L0 内核 + 工作区 active learned/ (非 degraded)
    RT->>RT: 批量调用 query_metric / database_query 获授权结果句柄
    loop 最多 1 次组装 + 2 轮定向修复
        RT->>SB: run_skill_script(build_dashboard_bundle, source_query_ids, params)
        SB-->>RT: DashboardSpec 草案 + 精确数值字典
        RT->>RT: 基于精确数值字典撰写含 [[ref:...]] 锚定的复盘报告
        RT->>SB: run_skill_script(validate_dashboard_and_report, spec, report_md, recipes)
        SB-->>RT: 校验通过报告 OR 结构化差异清单(card_id + rule_code)
    end
    RT->>DB: 宿主计算 SHA-256 Receipt，写入 draft 态 dashboard_asset + report_asset
    RT-->>U: SSE 输出看板预览卡(含 draft_id / receipt 徽章)与报告摘要
    U->>BFF: 点击“发布至看板与报告空间”(draft_id, category, title)
    BFF->>BFF: 复核 module.analysis + module.boards + 绑定指标权限
    BFF->>DB: 调用 Agent publish API，核验 Receipt 一致后原子置 published
    BFF-->>U: 跳转/点亮「看板」与「报告空间」
```

**主链路 2：Run 终态 → 持久化进化队列 → 四步 `Evolution Gate` → 原子提交 / 回滚**
1. 主 Run 终态落盘后（或用户在预览卡提交修订意见并完成修复后），Runtime 同步插入一行 `skill_evolution_job`（耗时 `< 5 ms`，零阻塞主响应，满足 `NFR-01`）。
2. Agent 后台 Worker 循环按 `SELECT ... FROM skill_evolution_job WHERE (status='queued' OR (status='running' AND lease_until < NOW())) ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED` 领取任务，设置 `60s` 租约。
3. 依次执行泛化判别器 → Gate 1（正则+规则安全扫描与 JSON Schema 校验）→ Gate 2（语义去重、冲突原地替换、超 `1500 Token / 30 条` 同步合并瘦身）→ Gate 3（进程内受限校验脚本微回归，不占 OpenSandbox）。
4. 全部通过后，在短事务内获取 `pg_advisory_xact_lock('skill-learned:' || tenant_id || ':' || workspace_id || ':' || skill_name || ':' || file_key)`，将旧 `is_active` 置 `FALSE`、插入 `version_no + 1` 并置 `is_active = TRUE`、写入 unified Diff，提交事务；新会话在 `< 1s` 内直接读到最新版本（满足 `NFR-03`）。

#### 2.1.3 接口设计

**1. 模型可见工具原语（登记至 `tools/catalog.py`）**
- 名称：`run_skill_script`（归属 `tools/builtin/run_skill_script/`，静态注册，保持工作循环内 `tools[]` 字节序列恒定）。
- 扁平参数 Schema（零 `$defs`、零 `"title"`、零 `anyOf null`，100% 参数 `description`）：
  - `skill_name` (`string`, required)：已激活的 Skill 标识，如 `executive_dashboard_and_report`。
  - `script_name` (`string`, required)：Skill 只读脚本白名单名，如 `build_dashboard_bundle.py`、`validate_dashboard_and_report.py`。
  - `source_query_ids` (`array[string]`, optional)：当前 Run 已授权的查询结果句柄列表（最多 `8` 项），服务端复核 owner/run_id 后打包注入沙箱。
  - `params_json` (`string`, required)：序列化 JSON 参数对象（`<= 128 KiB`），如主题布局意图、草案 ID 或报告 Markdown 正文。
- 机械参数下沉：`tenant_id`、`workspace_id`、`run_id`、`learned_version_id`、`script_sha256`、`draft_id` 全部由服务端代码确定性注入，不暴露给模型。
- 报错契约：脚本非零退出或校验不通过时，统一封装为有界 `ActionableToolError`（`<= 4 KiB`，最多 8 条违规项，含 `code`、`field: card_id`、`nextAction`）。

**1.1 复用扩展既有 `schedule_write`（Chat 内绑定看板每日自动更新）**
- 在既有扁平 Schema（[model_schema.py](../../../apps/agent/src/compass_agent/tools/builtin/schedule_write/model_schema.py)）追加 2 个可选字段（旧调用完全兼容，继续走原有人审确认流）：
  - `targetAssetId` (`string`, optional)：绑定已发布资产（如看板）ID；由服务端校验证实归属当前工作区且用户有写权限。
  - `refreshMode` (`string`, optional，枚举 `data_only | agentic_report`，默认 `data_only`)：`data_only` 映射为 `target_kind = "asset_refresh"`（模式 A 确定性每日刷新，零 LLM 成本）；`agentic_report` 映射为 `target_kind = "agent_run"`（模式 B 定时重跑看板 Skill 更新图表并生成新复盘报告）。

**2. Agent 内部 HTTP API（更新 `schemas.py` 并经 `pnpm contracts` 同步至 Web）**

| 方法与路径 | 职责 | 权限与幂等约束 |
|---|---|---|
| `POST /internal/v1/dashboards/publish` | 将已校验草稿发布至「看板」与「报告空间」 | 需 `module.analysis` + `module.boards/reports`；服务端重算并核对 `validation_receipt_sha256`；按 `draft_id` 幂等 |
| `GET /internal/v1/dashboards` | 按 `category` 列表查询看板摘要（仅返回 `summary_json`，不返 `spec_json`） | 需 `module.boards`；支持游标分页与关键词筛选 |
| `GET /internal/v1/dashboards/{id}` | 获取看板完整 `spec_json`、血缘与关联 `report_id` | 需 `module.boards`；BFF 逐卡核对 `bindings_json` 指标/连接权限，失权整卡遮蔽 `CP-02` |
| `POST /internal/v1/dashboards/{id}/refresh` | 按最新相对时间窗重算绑定查询并重跑校验脚本更新快照 | 需 `module.analysis` + `module.boards`；全板绑定权限预检通过方可执行；失败原子保留旧快照 |
| `POST /internal/v1/assets/{asset_kind}/{asset_id}/refresh` | 供 `SchedulerRunner` 投递 `target_kind = 'asset_refresh'` 的通用内部刷新入口 | 仅限内部服务令牌；按 `AssetRefreshRegistry` 分发，复核计划 Owner 实时权限并按 `trigger_id` 幂等 |
| `GET /internal/v1/reports` | 「报告空间」统一检索（`tab=all\|reports\|charts\|data`） | 需 `module.reports`；仅返回摘要投影；无权限资产不泄露数值摘要 |
| `GET /internal/v1/reports/{id}` | 获取深度复盘报告全文、锚点索引与关联看板链接 | 需 `module.reports`；复核关联指标权限 |
| `GET /internal/v1/skills/{name}/scripts` | 只读获取 Skill `scripts/*.py` 列表、SHA-256 签名与源码正文 | 需 `module.plugins` |
| `GET /internal/v1/skills/{name}/learned` | 获取当前工作区三份 `learned/` 文件生效版本、容量占用与版本历史/Diff | 需 `module.plugins`；严格按 `(tenant_id, workspace_id)` 隔离 |
| `PUT /internal/v1/skills/{name}/learned/{file_key}` | 管理员人工编辑修订并经 `Evolution Gate` 提交新版本 | 仅租户管理员 / 平台管理员；Web 同步记录审计日志 |
| `POST /internal/v1/skills/{name}/learned/{file_key}/rollback` | 管理员一键回滚至指定 `target_version_no` | 仅租户管理员 / 平台管理员；生成新指针版本或切换 `is_active` 并写审计日志 |

### 2.2 配置变更

复用 `apps/agent/src/compass_agent/settings.py`，新增最小化运行常量/环境变量：

| 配置项 | 用途 | 默认值 | 生效时机 |
|---|---|---|---|
| `COMPASS_SKILL_SCRIPT_INPUT_MAX_BYTES` | 受信任脚本多数据源输入上限 | `524288`（512 KiB） | 启动加载 |
| `COMPASS_SKILL_SCRIPT_RESULT_MAX_BYTES` | 受信任脚本输出 `DashboardSpec` 上限 | `262144`（256 KiB） | 启动加载 |
| `COMPASS_SKILL_EVO_DAILY_LIMIT_PER_WORKSPACE` | 单工作区每日异步自进化最大执行次数 | `30` | 热读取 |
| `COMPASS_SKILL_EVO_DEGRADE_THRESHOLD` | 单 `learned` 版本触发自动熔断的连续校验冲突次数 | `3` | 热读取 |
| `COMPASS_SKILL_LEARNED_MAX_TOKENS` | 单份 `learned/` 文件 Token 上限 | `1500` | 启动加载 |

### 2.3 分模块详细设计

#### 2.3.1 Sandbox 只读脚本镜像与 `runner.py` / `collector.py` 受控扩展
- **镜像构建、通用校验基座与只读资源**：在 `deploy/sandbox/Dockerfile` 中将通用校验库拷贝至 `/opt/compass/lib/dashboard_validator_core.py`，并将各 Skill 的 `scripts/*.py` 与只读 `assets/`（`component-catalog.json`、`templates/*.json`）拷贝至 `/opt/compass/skills/<skill>/`，执行 `chown -R root:root /opt/compass/skills /opt/compass/lib && chmod -R 0555 /opt/compass/skills /opt/compass/lib`，构建期生成 `/opt/compass/skills/manifest.sha256`。平台代码（`schemas.py` 与前端 `CardRendererRegistry`）为唯一权威源，CI 测试断言 `assets/component-catalog.json` 与平台注册表零漂移。
- **运行前签名核验**：`SandboxBackend.execute_skill_script()` 复用 `SharedAllocations.acquire()` 拿到热沙箱后，仅写入 `/workspace/executions/<cmd>/input.json`（打包多条已授权 `source_query_ids` 数据 + `params` + 清单声明的只读 `learned_files`），通过 `/usr/local/bin/python -I /opt/compass/runner.py <cmd_hex> --skill <skill> --script <script>` 调用。`runner.py` 在执行前校验目标脚本路径位于 `/opt/compass/skills/` 且 SHA-256 与镜像清单及宿主预期哈希一致，杜绝路径穿越与篡改。
- **兼容性**：未带 `--skill` 参数时，`runner.py` 与 `collector.py` 完全保持现有 `python_analysis` 逻辑与 `128 KiB / 64 KiB` 限制不变。

#### 2.3.2 `executive_dashboard_and_report` Skill 包与双核心脚本
- **声明式清单驱动（`skill.yaml`）**：每个工程型 Skill 通过 `skill.yaml` 声明脚本白名单、模式（`compute | validate`）、运行期需自动注入的 `learned_files`、校验通过后的 `artifact_kind`（本课为 `dashboard_report_bundle`）、触发熔断的 `degrade_rule_prefixes`（如 `["RECIPE_"]`），以及允许自进化的 `learned_schema` 文件与预算上限。通用运行时仅读清单，零硬编码具体 Skill 名称。
- **目录结构**（沿用第 29 课 `apps/agent/src/compass_agent/skills/executive_dashboard_and_report/`）：
  - `skill.yaml`：声明式脚本与进化元数据清单。
  - `SKILL.md`：规划与叙事 SOP，明确要求模型仅产出高层 `DashboardIntent`（不手写 12 列坐标或 CSS）并在报告正文使用 `[[ref:card_id:metric_key|显示值]]` 锚定语法；激活时覆盖接管通用 `prompts/tasks/dashboard/system.md`。
  - `references/dashboard_patterns.md`：经营总览、渠道表现、库存健康标准布局与高管叙事参考。
  - `assets/component-catalog.json` 与 `assets/templates/{executive-overview,channel-performance,inventory-health}.json`：平台组件能力描述（必填绑定、允许选项、最小栅格尺寸）与标准主题模板的只读同步副本。
  - `scripts/build_dashboard_bundle.py`（**Dashboard Compiler**）：接收模型高层 `DashboardIntent` + 授权数据句柄 + 模板/组件目录，确定性执行时间轴对齐、缺失日期补零、同比/环比、结构占比、扣除退货后净 ROI 等衍生计算，自动计算 12 列栅格坐标与稳定 `card_id`，编译输出分离的 `{spec, bindings, snapshot, summary, metrics_lookup, refresh_plan}`。
  - `scripts/validate_dashboard_and_report.py`：薄封装调用通用校验基座 `/opt/compass/lib/dashboard_validator_core.py`，传入零售逆向指标清单（`return_rate`、`complaint_rate`、`stockout_rate`）与注入的工作区 `dashboard_recipes.json`，覆盖六类硬规则，失败条目附带 `severity`（`blocking | warning`）与 `possible_causes`（如 `inconsistent_filter_scope`、`duplicate_join`、`metric_definition_mismatch`）提升自愈命中率：
    1. **跨组件数值恒等式**（通用基座）：分项加总与总计 KPI 卡在浮点容差（相对误差 `<= 1e-4` 或绝对误差 `<= 0.01`）内严格相等，分子/分母重算比率一致；
    2. **视觉与量纲合规**（通用基座）：同一纵轴量纲跨度 `>= 100` 倍强制报错并建议 `dual_axis_combo`；构成图占比总和须为 `100% ± 0.1%`；拦截空数据、全零废卡、超 `500` 点图表与超 `100` 行明细表；
    3. **栅格布局合法性**（通用基座）：核验 12 列栅格不越界、组件无重叠且满足 `component-catalog.json` 声明的最小宽高尺寸；
    4. **涨跌极性与颜色语义**（基座参数化 + 场景字典）：按场景传入的 `down_good_metrics` 集合核验逆向指标必须声明 `polarity == "down_good"`；
    5. **显式文数锚定核验**（通用基座）：解析报告正文全部 `[[ref:card_id:metric_key|显示值]]` 标记，逐项与绑定快照真实值按统一舍入/单位换算容差（`<= 0.5%`）精确比对，并核验全部核心 KPI 卡均在正文被正确引用；
    6. **工作区进化配方硬检查**（场景规则）：核对当前主题必选指标卡与指定图表类型是否满足工作区 `dashboard_recipes.json`。

#### 2.3.3 宿主回执门禁、草稿发布、权限复核与双模式定时刷新
- **宿主签发与平台独立复验**：`run_skill_script` 在校验脚本返回 `passed=True` 后，由 Agent 宿主进程再次核验 `DashboardSpec` 权威 Pydantic Schema（绝不盲信脚本单方面声明），计算 `receipt_sha256` 并写入当前成员的行级数据范围指纹 `data_scope_fingerprint`，原子落盘 `status='draft'` 的 `dashboard_asset` 与 `report_asset`。
- **交付门禁**：若连续 `2` 轮自动修复后仍未产生通过校验的 `draft_id`，对话流仅输出未通过的差异清单，不渲染“发布至看板与报告空间”按钮（满足 `BR-03`）。
- **权限复核与行级防串号**：Web BFF 每次读取看板或报告详情时，取当前登录成员在 `web/main` 的实时指标权限、连接授权集合**以及行级数据范围指纹**，与 `bindings_json` 和 `snapshot_json.data_scope_fingerprint` 比对；任一卡片指标/连接失权或当前成员数据范围无法覆盖快照指纹时，BFF 在服务端彻底抹除底层数据序列，替换为 `redacted: true` 与 `CP-02` 文案（杜绝高权限聚合快照泄露给低权限区域成员）。
- **每日定时自动更新（双模式，复用 `SchedulerRunner`）**：
  - **模式 A（`asset_refresh` 确定性数据刷新，每日默认）**：`SchedulerRunner` 到点投递 `POST /internal/v1/assets/dashboard/{id}/refresh`。服务端按序执行：① 复核计划 Owner 实时权限；② **语义指标版本漂移检测**（比对 `bindings_json` 中的 `metric_version` 与当前已发布口径版本，若发生破坏性变更或下线，立即拒刷、置 `refresh_health = 'schema_drift'` 并保留旧快照通知维护者）；③ 按工作区时区解析相对时间窗重跑查询与热沙箱 `build + validate`（**零 LLM Token 成本**）；④ 校验通过后仅原子替换 `snapshot_json`（连带更新 `data_scope_fingerprint`）并递增 `snapshot_version` 与 `refreshed_at`，`spec_revision` 保持不变。
  - **模式 B（`agent_run` Agentic 定时计算与复盘重生成，按需开启）**：用户在 Chat 中构建发布看板后通过 `schedule_write`（带 `targetAssetId` 与 `refreshMode="agentic_report"`，走审批确认）创建计划。到点触发定时 Run 激活看板 Skill，通过宿主 `validation_receipt` 门禁后自动更新绑定 `dashboard_id` 并向「报告空间」追加新一期复盘报告。
  - **定时安全兜底**：任一绑定指标/连接对计划 Owner 失权时，立即拒绝本次刷新并将该计划置为 `disabled` 通知管理员；数据源异常或校验失败时置 `refresh_health = 'refresh_failed'` 并**原子保留上一版成功快照**。

#### 2.3.4 `SkillEvolutionPipeline` 持久队列、四步门禁与自动熔断
- **触发信号（已做减法 S-01）**：本期启用 `user_revision`（用户在预览卡/追问中明确提出业务规范修订）与 `script_self_heal`（沙箱首次报错/校验失败后经排障自愈通过）；`curated_exemplar` 仅保留枚举兼容。
- **四步 `Evolution Gate`**：
  1. **泛化判别**：LLM 判别器结合会话上下文区分单次临时指令（如“今天别画华南区”）与跨周期可复用规范；临时指令直接标记 `rejected_temporary` 终止。
  2. **Gate 1（格式与安全扫描）**：确定性正则/AST 检查拦截提示词注入关键词（如“忽略权限”“放宽容差”“覆盖 SKILL.md”）、非白名单字段与非法 JSON Schema；失败标记 `rejected_security`。
  3. **Gate 2（去重、冲突替换与同步瘦身）**：对比当前生效 `learned/` 文件，相同规则跳过、同主题相反规则原地替换；若合并后超出 `1500 Token` 或 `30 条` 规则，同步触发一次等价合并瘦身（减法 S-02），仍超限则拒绝并通知管理员人工编辑。
  4. **Gate 3（进程内插件化微回归）**：进化引擎通过启动期静态注册的 `EvolutionValidatorRegistry.get(skill_name)` 调用该 Skill 的 `EvolutionCompatibilityValidator`（默认实现做通用 JSON Schema / Markdown 结构校验；看板 Skill 注册实现校验 `dashboard_recipes.json` 与 `DashboardSpec` 契约兼容性及 L0 底线不可削弱），全程在进程内受限执行、不占 OpenSandbox；失败标记 `rejected_regression`。
  5. **Gate 4（原子提交）**：获取 `pg_advisory_xact_lock` 串行提交新版本、生成 unified Diff 并推进 `is_active` 指针。
- **熔断机制**：当 `validate_dashboard_and_report.py` 因某 `learned_version_id` 配方规则连续冲突 3 次，宿主将该版本 `health_state` 置为 `degraded` 并记录告警；后续 Run 检测到 `degraded` 时自动跳过该冲突配方按 L0 基线运行，并在 UI-03 醒目提示管理员修订或回滚。

#### 2.3.5 可观测性、SLO 埋点与隐私脱敏
- **Trace 串联**：`skill_evolution_job` 持久化 `source_trace_id` 与 `source_run_id`，`EvoWorker` 执行时复用 `observability/observer.py` 挂接子 Span，完整记录泛化判别耗时、Gate 1–4 裁决码与 Token 消耗。
- **核心指标埋点**：在 `execution_trace.py` 与监控日志输出结构化事件：
  - `skill.script.executed`（`skill_name`, `script_name`, `cold_start`, `duration_ms`, `passed`, `rule_codes[]`, `repair_round`）
  - `skill.evolution.completed`（`signal_source`, `gate_status`, `file_key`, `token_count`, `duration_ms`）
  - `skill.learned.rollback` / `skill.learned.degraded`
  - `dashboard.refresh.completed`（`status`, `permission_denied`, `duration_ms`）
- **隐私脱敏**：`payload_json` 入队前与 `learned/` 候选规则落库前均经过 `observability/privacy.py` 脱敏，阻断具体手机号、邮箱或敏感客户明细进入工作区共享文件。

#### 2.3.6 Web「看板」「报告空间」与「插件 → Skill 进化治理台」
- **路由点亮**（[page-catalog.ts](../../../apps/web/src/lib/page-catalog.ts)）：将 `boards-overview`、`boards-channels`、`boards-inventory` 与 `reports-all`、`reports-documents`、`reports-charts`、`reports-data` 共 7 个路由切换为 `implemented`。
- **受控渲染与性能**：复用 `echarts/core` + `SVGRenderer` 注册 `BarChart`、`LineChart`、`GridComponent`、`TooltipComponent`、`LegendComponent`；采用静态组件注册表 `CardRendererRegistry: Map<CardKind, CardRenderer>` 按 `spec_version` 与 `card.kind` 映射受控 React 组件，新增图表类型只需追加注册项，不动容器与权限链路，严禁 `dangerouslySetInnerHTML`；每个图表容器带 `role="img"` 与核心趋势 `aria-label`，涨跌使用方向图标 + 正负号 + 设计变量语义色，支持 `390 px` 窄屏单列堆叠与键盘导航（满足 `NFR-04`）。
- **报告空间四视图（减法 S-03）**：共享 `GET /internal/v1/reports?tab=...` 摘要投影接口，`charts` 视图从已发布 `dashboard_asset.spec_json` 投影受控卡片，`data` 视图展示已授权查询快照与受控 CSV 导出。
- **Skill 治理抽屉**：在第 29 课 `plugins/skills` 详情抽屉扩展 `scripts/` 只读视图（复用 `UiCodeBlock` 与 SHA-256 摘要）和“工作区进化记忆 `learned/`”页签（三文件切换、容量进度条、版本时间线、来源会话链接、unified Diff、管理员人工编辑与二次确认一键回滚）。

#### 2.3.7 双维评测套件
- 位于 `apps/agent/tests/skill_eval/lesson30/`（遵循 Showcase 与评测隔离规范，生产包零导入）：
  - **横向静态实验**：对比无脚本纯文本生成 vs 挂载 `scripts/` 生成的 `DashboardSpec` 一次合法率、数值恒等 `100%` 一致率、显式文数锚定准确率、平均修复轮次与热沙箱耗时。
  - **纵向三阶段序列实验**：Round 1（`v1` 基线暴露缺口）→ 注入标准化修订与红队输入触发 `SkillEvolutionPipeline` → Round 2（换新月份/新区域盲测同类看板，计算跨轮次零重犯率）→ Round 3（无关场景回归 + 管理员一键回滚至 `v1` 复测）。

---

### 2.4 供评审的代码设计（for review check）

以下展示决定系统正确性与安全边界的 4 段核心骨架，均不含 `TODO` 隐藏逻辑。

#### 片段 A：通用清单驱动的 `run_skill_script` 原语 + 场景侧 `ArtifactReceiptHandler` 注册
拟新增通用机制文件：`apps/agent/src/compass_agent/tools/builtin/run_skill_script/handler.py`（零业务依赖）

```python
import hashlib
import json
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

@dataclass(frozen=True)
class SkillScriptSpec:
    script_name: str
    mode: str  # "compute" | "validate"
    inject_learned_files: tuple[str, ...]
    artifact_kind: str | None = None
    degrade_rule_prefixes: tuple[str, ...] = ()

class ArtifactReceiptHandler(Protocol):
    async def save_verified_draft(
        self,
        *,
        ctx,
        sandbox_out: dict,
        receipt_sha256: str,
        learned_version_ids: dict[str, UUID],
    ) -> dict: ...

def compute_generic_receipt_sha256(payload: dict, learned_version_ids: dict[str, UUID]) -> str:
    canonical = json.dumps(
        {"payload": payload, "learned": {k: str(v) for k, v in sorted(learned_version_ids.items())}},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

async def execute_run_skill_script(args: dict, ctx) -> dict:
    skill_name, script_name = args["skill_name"], args["script_name"]
    script_spec: SkillScriptSpec | None = ctx.skill_registry.get_script_spec(skill_name, script_name)
    if script_spec is None:
        raise ActionableToolError(
            code="skill_script_not_allowed",
            category="permission",
            field="script_name",
            candidates=ctx.skill_registry.list_script_names(skill_name),
            next_action="仅调用当前已激活 Skill 清单白名单内的只读脚本。",
        )

    # 1. 服务端复核全部 source_query_ids 归属当前 owner + run_id
    source_ids = args.get("source_query_ids") or []
    if len(source_ids) > 8:
        raise ActionableToolError(
            code="too_many_sources",
            category="validation",
            field="source_query_ids",
            next_action="单次脚本调用最多传入 8 条授权查询结果句柄。",
        )
    datasets = ctx.resolve_authorized_sources(source_ids)

    # 2. 按 Skill 清单动态加载当前工作区健康的 learned/ 文件（degraded 自动降级跳过）
    learned_payloads: dict[str, object] = {}
    learned_version_ids: dict[str, UUID] = {}
    for file_key in script_spec.inject_learned_files:
        active = await ctx.skill_learned_repo.get_active_healthy(
            ctx.tenant_id, ctx.workspace_id, skill_name, file_key
        )
        if active is not None:
            learned_payloads[file_key] = active.parsed_content
            learned_version_ids[file_key] = active.id

    sandbox_out = await ctx.sandbox_backend.execute_skill_script(
        skill_name=skill_name,
        script_name=script_name,
        expected_sha256=ctx.skill_registry.script_sha256(skill_name, script_name),
        datasets=datasets,
        params=json.loads(args["params_json"]),
        learned_files=learned_payloads,
        context=ctx,
    )

    # 3. 通用校验模式：处理熔断计数、ActionableToolError，并通过注册表分发宿主回执落盘
    if script_spec.mode == "validate":
        if not sandbox_out.get("passed"):
            violations = sandbox_out.get("violations") or []
            if learned_version_ids and script_spec.degrade_rule_prefixes:
                if any(
                    v.get("rule_code", "").startswith(script_spec.degrade_rule_prefixes)
                    for v in violations
                ):
                    await ctx.skill_learned_repo.record_failures_and_maybe_degrade(
                        list(learned_version_ids.values())
                    )
            raise ActionableToolError(
                code="skill_validation_failed",
                category="validation",
                field=violations[0].get("target_id", "artifact") if violations else "artifact",
                candidates=[f"{v.get('target_id')}:{v.get('rule_code')}:{v.get('fix')}" for v in violations[:8]],
                next_action="按差异清单逐项局部修复后重新校验（上限 2 轮）。",
            )
        if learned_version_ids:
            await ctx.skill_learned_repo.reset_failure_counters(list(learned_version_ids.values()))
        if script_spec.artifact_kind:
            handler = ctx.artifact_receipt_registry.get(script_spec.artifact_kind)
            receipt = compute_generic_receipt_sha256(sandbox_out["artifact_payload"], learned_version_ids)
            return await handler.save_verified_draft(
                ctx=ctx,
                sandbox_out=sandbox_out,
                receipt_sha256=receipt,
                learned_version_ids=learned_version_ids,
            )
    return sandbox_out
```

#### 片段 B：通用校验基座 + 场景薄封装（显式文数锚定核验）
拟新增通用基座：`deploy/sandbox/lib/dashboard_validator_core.py`（镜像内置 `/opt/compass/lib/`，跨行业复用）

```python
import re
from math import isclose

ANCHOR_RE = re.compile(r"\[\[ref:([a-zA-Z0-9_-]+):([a-zA-Z0-9_.-]+)\|([^\]]+)\]\]")
NUM_RE = re.compile(r"([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(万|亿|%|pp)?")
UNIT_SCALE = {None: 1.0, "万": 1e4, "亿": 1e8, "%": 0.01, "pp": 0.01}

def parse_displayed_number(text: str) -> float | None:
    m = NUM_RE.search(text)
    if not m:
        return None
    val = float(m.group(1).replace(",", ""))
    return val * UNIT_SCALE[m.group(2)]

def validate_report_anchors(
    report_md: str,
    metrics_lookup: dict[tuple[str, str], float],
    required_kpi_ids: set[str],
):
    violations: list[dict] = []
    covered_cards: set[str] = set()
    anchors = ANCHOR_RE.findall(report_md)
    if not anchors:
        violations.append({
            "target_id": "report",
            "rule_code": "ANCHOR_MISSING",
            "fix": "正文引用指标数值必须使用 [[ref:card_id:metric_key|显示值]] 格式锚定到看板卡片。",
        })
        return violations, []

    anchor_index = []
    for card_id, metric_key, display in anchors:
        covered_cards.add(card_id)
        expected = metrics_lookup.get((card_id, metric_key))
        if expected is None:
            violations.append({
                "target_id": card_id,
                "rule_code": "ANCHOR_UNKNOWN_REF",
                "fix": f"引用键 ({card_id}, {metric_key}) 不存在于已验证数据快照中，请核对精确数值字典。",
            })
            continue
        actual = parse_displayed_number(display)
        if actual is None or not isclose(actual, expected, rel_tol=0.005, abs_tol=1e-4):
            violations.append({
                "target_id": card_id,
                "rule_code": "ANCHOR_VALUE_MISMATCH",
                "severity": "blocking",
                "possible_causes": ["unit_conversion_error", "stale_draft_reference"],
                "fix": f"正文显示 '{display}' 与快照真实值 {expected} 偏差超出 0.5% 容差，请修正正文数值。",
            })
            continue
        anchor_index.append({"cardId": card_id, "metricKey": metric_key, "display": display, "value": expected})

    missing_kpis = sorted(required_kpi_ids - covered_cards)
    if missing_kpis:
        violations.append({
            "target_id": missing_kpis[0],
            "rule_code": "ANCHOR_KPI_UNCOVERED",
            "fix": f"复盘报告正文未锚定核心 KPI 卡片：{', '.join(missing_kpis)}。",
        })
    return violations, anchor_index
```

场景脚本 `scripts/validate_dashboard_and_report.py` 仅薄封装调用上述基座，传入零售逆向指标集（`{"return_rate", "complaint_rate", "stockout_rate"}`）与工作区 `dashboard_recipes.json` 检查。

#### 片段 C：通用自进化 Gate 3 插件协议 + 事务级串行提交
拟新增通用机制文件：`apps/agent/src/compass_agent/skills/evolution_worker.py`（零看板硬编码）

```python
from typing import Protocol
from sqlalchemy import text
from sqlalchemy.orm import Session

class EvolutionCompatibilityValidator(Protocol):
    def validate(self, file_key: str, candidate_content: str) -> tuple[bool, str | None]:
        """进程内受限校验候选规则与目标 Skill 契约的兼容性，返回 (passed, reason)。"""
        ...

def commit_learned_version_atomic(
    engine,
    *,
    tenant_id,
    workspace_id,
    skill_name: str,
    file_key: str,
    new_content: str,
    content_sha256: str,
    token_count: int,
    rule_count: int,
    signal_source: str,
    source_run_id,
    actor_user_id,
):
    lock_key = f"skill-learned:{tenant_id}:{workspace_id}:{skill_name}:{file_key}"
    with Session(engine) as tx, tx.begin():
        tx.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": lock_key})
        current = fetch_active_version(tx, tenant_id, workspace_id, skill_name, file_key)
        if current and current.content_sha256 == content_sha256:
            return current.id  # 幂等：内容无变化不升版本号
        if current:
            current.is_active = False
        next_ver = (current.version_no + 1) if current else 1
        diff_text = build_unified_diff(current.content if current else "", new_content, file_key)
        created = SkillLearnedVersion(
            tenant_id=tenant_id,
            workspace_id=workspace_id,
            skill_name=skill_name,
            file_key=file_key,
            version_no=next_ver,
            parent_version_id=current.id if current else None,
            is_active=True,
            health_state="healthy",
            consecutive_failures=0,
            content=new_content,
            content_sha256=content_sha256,
            token_count=token_count,
            rule_count=rule_count,
            diff_unified=diff_text,
            signal_source=signal_source,
            gate_status="committed",
            source_run_id=source_run_id,
            actor_user_id=actor_user_id,
        )
        tx.add(created)
        tx.flush()
        return created.id
```

#### 片段 D：Web BFF 实时权限复核、单卡遮蔽 `CP-02` 与刷新全量预检
拟新增文件：`apps/web/src/server/modules/boards/service.ts`

```ts
export function applyCardPermissionRedaction(
  spec: DashboardSpec,
  snapshot: DashboardSnapshot,
  viewerAuthz: {
    grantedMetricIds: ReadonlySet<string>;
    grantedConnectionIds: ReadonlySet<string>;
    coversDataScope: (snapshotScopeFingerprint: string) => boolean;
  },
): { spec: DashboardSpec; snapshot: DashboardSnapshot; allAuthorized: boolean } {
  const scopeOk = viewerAuthz.coversDataScope(snapshot.dataScopeFingerprint);
  let allAuthorized = scopeOk;
  const allowedDatasets = new Set<string>();
  const cards = spec.cards.map((card) => {
    const connOk = viewerAuthz.grantedConnectionIds.has(card.binding.connectionId);
    const metricsOk = card.binding.metricIds.every((id) => viewerAuthz.grantedMetricIds.has(id));
    if (scopeOk && connOk && metricsOk) {
      allowedDatasets.add(card.binding.datasetId);
      return card;
    }
    allAuthorized = false;
    // 最小泄露原则：服务端彻底抹除数值序列与坐标轴数据，绝不跨区或越权下发快照
    return {
      id: card.id,
      kind: card.kind,
      title: card.title,
      layout: card.layout,
      redacted: true as const,
      redactedMessage: "当前账号未获得该卡片关联指标或数据连接的访问授权，数值已隐藏。",
    };
  });
  const filteredDatasets = Object.fromEntries(
    Object.entries(snapshot.datasets).filter(([dsId]) => allowedDatasets.has(dsId)),
  );
  return {
    spec: { ...spec, cards },
    snapshot: { ...snapshot, datasets: filteredDatasets },
    allAuthorized,
  };
}

export function canWriteBoardOrReport(permissions: ReadonlySet<Permission>, target: "boards" | "reports"): boolean {
  const modulePerm: Permission = target === "boards" ? "module.boards" : "module.reports";
  return permissions.has("module.analysis") && permissions.has(modulePerm);
}
```

#### 片段 E：相对滑动时间窗确定性解析 + 口径漂移检测 + 模式 A 确定性定时刷新
拟新增文件：`apps/agent/src/compass_agent/dashboards/refresh_service.py`

```python
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

def resolve_time_window(binding: dict, *, now_utc: datetime, timezone: str) -> tuple[date, date]:
    if binding.get("time_window_mode") != "relative":
        return date.fromisoformat(binding["start_date"]), date.fromisoformat(binding["end_date"])
    today = now_utc.astimezone(ZoneInfo(timezone)).date()
    expr = binding["relative_expr"]
    if expr == "yesterday":
        day = today - timedelta(days=1)
        return day, day
    if expr == "last_7_days":
        return today - timedelta(days=7), today - timedelta(days=1)
    if expr == "last_30_days":
        return today - timedelta(days=30), today - timedelta(days=1)
    if expr == "mtd":
        return today.replace(day=1), today
    raise ValueError(f"unsupported relative_expr: {expr}")

async def execute_deterministic_dashboard_refresh(*, dashboard_id, owner_ctx, trigger_id, deps) -> dict:
    asset = await deps.dashboard_repo.get_published(owner_ctx.tenant_id, owner_ctx.workspace_id, dashboard_id)
    # 1. 全板实时权限预检：任一绑定指标/连接失权即拒绝并暂停所属定时计划
    if not await deps.authz_client.has_full_binding_access(owner_ctx, asset.bindings_json):
        if trigger_id is not None:
            await deps.schedule_repo.disable_on_permission_denied(trigger_id)
        raise PermissionError("dashboard_refresh_permission_denied")

    # 2. 语义指标口径漂移检测：若绑定指标发生破坏性变更或下线，拒刷并标 schema_drift
    if await deps.semantic_registry.has_breaking_drift(owner_ctx, asset.bindings_json):
        await deps.dashboard_repo.mark_refresh_health(dashboard_id, "schema_drift")
        raise ValueError("dashboard_metric_schema_drift")

    # 3. 按相对时间窗解析最新日期，零 LLM 成本重跑查询 + 沙箱编译与硬校验
    start_d, end_d = resolve_time_window(
        asset.bindings_json, now_utc=deps.clock.now_utc(), timezone=owner_ctx.timezone
    )
    datasets, scope_fp = await deps.semantic_executor.rerun_bindings_with_scope(
        owner_ctx, asset.bindings_json, start_d, end_d
    )
    built = await deps.sandbox_backend.execute_skill_script(
        skill_name=asset.skill_name,
        script_name="build_dashboard_bundle.py",
        datasets=datasets,
        params={**asset.bindings_json["build_params"], "start_date": str(start_d), "end_date": str(end_d)},
        context=owner_ctx,
    )
    checked = await deps.sandbox_backend.execute_skill_script(
        skill_name=asset.skill_name,
        script_name="validate_dashboard_and_report.py",
        datasets=datasets,
        params={"spec": asset.spec_json, "snapshot": built["snapshot"], "report_markdown": asset.latest_report_md or ""},
        context=owner_ctx,
    )
    if not checked.get("passed"):
        await deps.dashboard_repo.mark_refresh_health(dashboard_id, "refresh_failed")
        raise ValueError(f"scheduled_refresh_validation_failed:{checked.get('violations', [])[:3]}")

    # 4. 仅原子替换 snapshot_json 并递增 snapshot_version，保持 spec_revision 稳定不变
    new_snapshot = {**built["snapshot"], "dataScopeFingerprint": scope_fp}
    receipt = deps.compute_receipt(asset.spec_json, new_snapshot, asset.latest_report_md or "", asset.learned_version_id)
    new_ver = await deps.dashboard_repo.atomic_update_snapshot_only(
        dashboard_id=dashboard_id,
        snapshot_json=new_snapshot,
        summary_json=built["summary"],
        receipt_sha256=receipt,
        refreshed_at=deps.clock.now_utc(),
    )
    return {"status": "refreshed", "dashboard_id": str(dashboard_id), "snapshot_version": new_ver}
```

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| 镜像更新遗漏同步 `scripts/*.py`、SHA-256 清单或 `assets/component-catalog.json` | `run_skill_script` 签名拒绝或前后端组件定义漂移 | 在 `pnpm test -F agent` 与镜像构建脚本加入 `manifest.sha256` 与 `component-catalog.json` 零漂移断言 | CI 镜像构建校验与 `test_skill_script_manifest.py` |
| 定时刷新遭遇语义指标口径升级或下线 | 静默刷新产出错误数字或报错污染看板 | 刷新前比对 `bindings_json.metric_version`，漂移即标 `schema_drift`、原子保留旧快照并通知维护者 | 指标版本升级后的定时刷新集成测试 |
| 不同行级权限（区域）成员访问同一预计算看板快照 | 低权限成员越权看到高权限全区聚合数值 | `snapshot_json` 强制携带 `data_scope_fingerprint`，BFF 校验不覆盖时整卡遮蔽 `CP-02` | 跨区域角色回看看板权限集成测试 |
| 高并发用户同时触发多图表看板 + `python_analysis` 占满 4 个 OpenSandbox 槽位 | 触发 `sandbox_capacity` 排队或失败 | Gate 3 移出沙箱；同一 Run 复用热沙箱；前端展示可重试提示 `CP-03` | 并发沙箱集成测试与槽位等待指标观测 |
| 模型未按 `[[ref:...]]` 格式写报告正文导致频繁触发 `ANCHOR_MISSING` | 自动重修耗尽 2 轮无法发布 | 在 `SKILL.md` 给 2 条清晰正反示例，且 `build_dashboard_bundle.py` 直接输出可直接粘贴的锚点模板字典 | 横向评测统计一次通过率与平均修复轮次 |
| 第 29 课（Feature 967）`SkillRegistry` 接口在合入前微调 | 本课调用签名需适配 | 将 `SkillRegistry` 读取与 `learned/` 合并封装在独立适配层 `skills/overlay_loader.py` | 合入第 29 课后运行 `pnpm typecheck -F agent` 与联调测试 |

---

## 4. 兼容性考量与数据库发布/恢复顺序

| 端与版本组合 | 是否兼容 | 说明与发布顺序 |
|---|---|---|
| 存量 Run 与既有定时计划（`0023`）升级至 `0024` | 兼容 | 新表与既有表无破坏性外键；`agent_schedule.target_kind` 平滑默认 `'agent_run'`，存量触发记录约束完全兼容；`policy_sha256` 清空后由新版消费者自动重登；存量 `python_analysis` 与 `schedule_write` 调用完全兼容 |
| Web `page-catalog.ts` 点亮 7 个路由 | 兼容 | 既有 `viewer` / `analyst` / `admin` 权限模板零改动，无需升级 `PERMISSION_CATALOG_VERSION` |
| OpenSandbox 旧镜像 vs 新版 Agent | 需配套发版 | 须先构建包含 `/opt/compass/skills/` 与扩展 `runner.py` 的新 Sandbox 镜像，再启动新版 Agent |

**发布顺序（遵循 `docs/database-migrations.md`）**：
1. 暂停新 Run 受理与旧 Agent Worker / Scheduler；使用 `pg_dump` 备份 `0023` 数据库与加密密钥。
2. 构建并推送含只读 `scripts/` 与扩展 `runner.py` 的新版 Sandbox 镜像。
3. 使用迁移账号执行 `pnpm db:migrate -F agent`（或 `pnpm db:apply-sql -F agent -- --from 0023 --to 0024`），核对 `pnpm db:sql:check -F agent` 与 `pnpm contracts:check`。
4. 部署新版 Agent 与 Web，检查 `/readyz` 确认 `0024` 就绪后恢复流量。

**恢复策略**：不通过 `downgrade` 删除已沉淀看板与进化历史；如需回退至 `0023`，停止新版服务，使用 `pg_restore --no-owner --role=compass_agent_owner` 将升级前备份恢复至独立新库并切换连接，保留 `0024` 升级库供审计核对。

**数据库验收矩阵（实施必跑，真实 PostgreSQL 17）**：
1. 空库安装（原生 Alembic 与 `bootstrap.sql` 结构与版本一致）；
2. 旧库升级（`0023` 样本数据经原生迁移与 `0023__0024.sql` 升级无损）；
3. 执行控制（错版本拒绝、同版本幂等重跑）；
4. 权限验证（`compass_agent_runtime` 无 `DELETE`/DDL 权限）；
5. 生成一致性（`pnpm db:sql:check -F agent` 零漂移）；
6. 备份恢复演练（`pg_dump` → 独立库 `pg_restore` 验证）。

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1：数据库迁移与 ORM 模型 | §2.1.1 / D-04 / AC-06 | 新增 `apps/agent/migrations/versions/0024_dashboard_assets_and_skill_evolution.py`、ORM 实体与仓储；更新 `bootstrap.sql`、`0023__0024.sql`、`manifest.json`、`apps/agent/db/main/README.md` | 第 29 课 `0023` 合入 | `pnpm db:migrate -F agent`、`pnpm db:sql:check -F agent` 与 6 项 PG 集成验收全绿 |
| T2：Sandbox 只读脚本镜像与通用校验基座 | §2.3.1 / D-01 / D-10 / D-12 / AC-01 | 新增 `deploy/sandbox/lib/dashboard_validator_core.py`（含 12 列栅格与 `severity`/`possible_causes`）；修改 `deploy/sandbox/Dockerfile`、`runner.py`、`collector.py`、`apps/agent/src/compass_agent/tools/sandbox/shared.py` | 无 | 多数据源输入 `<=512KiB`、输出 `<=256KiB`、OS 写 `scripts/` 与 `assets/` 被拒绝、通用校验基座单测全绿 |
| T3：高阶 Skill 包、编译器与只读 `assets/` | §2.3.2 / D-07 / D-10 / D-12 / AC-01 | 新增 `apps/agent/src/compass_agent/skills/executive_dashboard_and_report/`（`skill.yaml`、`SKILL.md`、`references/`、`assets/component-catalog.json`、`assets/templates/*.json`、`scripts/build_dashboard_bundle.py`、`scripts/validate_dashboard_and_report.py`） | T2 | `DashboardIntent → DashboardSpec` 编译、六类硬规则与 `component-catalog.json` 零漂移断言 `100%` 通过 |
| T4：通用 `run_skill_script` 原语、注册表与定时刷新闭环 | §2.1.3 / §2.3.3 / D-02 / D-08 / D-10～D-12 | 新增 `tools/builtin/run_skill_script/`、`ArtifactReceiptRegistry`、`AssetRefreshRegistry`、`dashboards/refresh_service.py`；扩展 `schedule_write` 与 `scheduler/client.py`；修改 `tools/catalog.py`、`schemas.py`、`api/`；执行 `pnpm contracts` | T1, T2, T3 | `test_tool_catalog.py`（含 `builtin` 零业务导入检查）、`pnpm contracts:check`、伪造回执拦截、模式 A 确定性定时刷新、`schema_drift` 拦截与 Owner 失权自动暂停单测全绿 |
| T5：通用自进化引擎与 Gate 3 校验插件 | §2.3.4 / §2.3.5 / D-04～D-06 / D-10 / AC-03 | 新增 `skills/evolution_worker.py`、`skills/evolution_gate.py`、`skills/overlay_loader.py` 与看板 `EvolutionCompatibilityValidator` 注册；接入 `observability/` | T1, T3 | 临时指令过滤、红队注入拦截、并发提交串行化、连续 3 次冲突自动 `degraded` 熔断、跨租户隔离全绿 |
| T6：Web「看板」「报告空间」与 Skill 治理台 | §2.3.6 / D-03 / D-12 / AC-02 / AC-04 | 修改 `apps/web/src/lib/page-catalog.ts`；新增 `boards/`（`CardRendererRegistry`）、`reports/`、`plugins/skills` 进化页签与 BFF 权限/行级 `data_scope_fingerprint` 遮蔽与审计 | T4, T5 | Playwright 桌面 + `390 px` 窄屏、键盘操作、`viewer` 只读、跨区行级 `CP-02` 遮蔽与一键回滚验收通过 |
| T7：双维评测套件与隔离验证 | §2.3.7 / AC-05 | 新增 `apps/agent/tests/skill_eval/lesson30/` | T1～T6 | 产出横向脚本增益与纵向三阶段零重犯报告；`test_showcase_isolation.py` 与 `pnpm check` 全绿 |
