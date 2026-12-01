# 设计评审报告：第 30 课｜DataAgent 场景 Skill（下）：脚本协同、文件自进化与高管看板报告构建

> Feature：966 | 评审阶段：PRD / 技术方案预审（设计前收敛） | 评审日期：2026-11-29 | 结论：**有条件通过（已按用户确认的 P0/P1 收敛口径转入 `design/TECH_DESIGN.md`）**

[返回需求简报](../BRIEF.md) · [产品需求规格（PRD）](../spec/PRD.md) · [技术方案](../design/TECH_DESIGN.md)

## 1. 评审范围与总体结论

本次对照 Compass 真实代码基线（`apps/agent`、`apps/web`、`deploy/sandbox`），从生产级的**可靠性、稳定性、高性能、可观测性、最小化改动与不过度设计**六个维度，审查了 [BRIEF.md](../BRIEF.md)、[PRD.md](../spec/PRD.md) 与 [lesson_outline_by_page.md](../context/lesson_outline_by_page.md)。

**总体结论**：方向清晰、与 Compass 现有架构边界一致；在进入 `design/TECH_DESIGN.md` 前需收敛 **4 项 P0 阻断问题**、**5 项 P1 重要缺失**，并落地 **4 项减法收缩**。上述全部收敛决策已于 2026-11-29 获负责人确认，作为 `design/TECH_DESIGN.md` 的硬约束执行。

> **前置依赖事实**：当前 `main` 分支中第 29 课（Feature 967）的 `apps/agent/src/compass_agent/skills/` 与 Web `plugins/skills` 尚未合入，数据库 `agent/main` 当前基线记录至 `0023`（Skill 观测汇总）。本课迁移顺延规划为 `0023 → 0024`，实施前需先合入第 29 课基线。

## 2. 关键发现与已确认收敛决策

### 2.1 P0 阻断级发现

| 编号 | 维度 | 证据与问题描述 | 触发条件与影响 | 已确认收敛动作 |
|---|---|---|---|---|
| P0-01 | 可靠性 / 最小改动 | `tools/sandbox/shared.py` 仅支持单 `source_query_id`、`input.json <= 128 KiB`；`deploy/sandbox/runner.py` 与 `collector.py` 硬限制 `result.json <= 64 KiB`、`RLIMIT_FSIZE = 512 KiB`；`client.py` 仅挂载单个可写 PVC `/workspace`，无第二只读卷。 | 多查询看板组装突破 `128 KiB` 输入或 `64 KiB` 输出上限直接失败；若将脚本写入 `/workspace` 则违反 `BR-02` 操作系统只读隔离。 | 1. 将平台签名的 `scripts/*.py` 随沙箱镜像构建进 `/opt/compass/skills/<skill>/scripts/`（`0555` 只读，与 `/opt/compass/runner.py` 同模式），运行前校验 SHA-256 清单。<br>2. 受控扩展 `runner.py`/`collector.py` 脚本通道，支持多 `source_query_ids` 打包输入（`<= 512 KiB`）与 `DashboardSpec` 输出（`<= 256 KiB`），原 `python_analysis` 通道零破坏。 |
| P0-02 | 可靠性 / 安全性 | `validation_receipt` 若由模型或客户端透传，存在改写正文后复用旧回执或伪造风险；`apps/web/src/server/modules/access/domain/permissions.ts` 无 `boards.write`/`reports.write` 细分权限；多卡看板部分失权时点击“刷新周期”的行为未定义。 | 伪造回执绕过硬校验门禁；强行修改权限目录版本会破坏既有模板；部分刷新会导致单板数据时间窗撕裂。 | 1. `validation_receipt` 改由 Agent 宿主进程根据沙箱 `collector.py` 确认输出计算 `SHA-256(canonical_spec + report_md + learned_version_id)` 并存草稿表，发布接口仅接受 `draft_id`/`receipt_id`。<br>2. 复用现有权限目录：同时具备 `module.analysis` + `module.boards`/`module.reports` 判定写/发布/刷新权限，仅具备 `module.boards`/`module.reports` 为只读。<br>3. 刷新周期前复核全板绑定指标与连接权限，任一失权即拒绝刷新并保留旧快照。 |
| P0-03 | 可靠性 / 稳定性 | Compass 支持多副本部署；若 `SkillEvolutionPipeline` 用内存 `BackgroundTasks` 运行，进程重启会丢任务、无幂等去重，且并发更新可能触发乐观锁重试风暴或后台 LLM 成本失控。 | 滚动发布丢进化信号；高频纠错引发并发冲突与后台 LLM 成本雪崩。 | 在 `agent/main` 新增持久化队列表 `skill_evolution_jobs`（按 `(tenant_id, workspace_id, skill_name, source_run_id, signal_hash)` 唯一约束幂等），沿用 `FOR UPDATE SKIP LOCKED` 租约消费；版本提交使用 `pg_advisory_xact_lock` 短事务串行化，并设独立超时、单工作区日配额与最大重试次数（`<= 2`）。 |
| P0-04 | 可靠性 | 自动生效的 `learned/` 规则依赖 LLM 判别泛化与冲突，小概率误判会污染工作区后续所有看板构建；回滚后历史看板缺少命中的进化版本血缘记录。 | 坏规则上线导致工作区看板连续校验失败；回滚后无法准确追溯历史看板当时的规则上下文。 | 增加自动熔断：某 `learned_version` 生效后连续 3 次触发校验脚本配方冲突失败，自动标记 `degraded` 并向管理员告警，允许本次 Run 降级按 L0 基线执行；已发布看板/报告表持久化 `skill_version` 与 `learned_version_id`。 |

### 2.2 P1 重要级发现

| 编号 | 维度 | 证据与问题描述 | 已确认收敛动作 |
|---|---|---|---|
| P1-01 | 高性能 | `shared_allocations.py` 限制单宿主机活跃共享沙箱上限仅 `4` 个，冷启动超时 `30s`；若后台 Gate 3 微回归也占用 OpenSandbox，会挤爆在线槽位。 | Gate 3 配方与 Schema 微回归改在 Agent 进程内纯 Python 受限校验，绝不占用 OpenSandbox 槽位；同一 Run 复用热沙箱连续执行 `build`/`validate`；明确 NFR-02 `P95 <= 3s` 为热沙箱脚本执行耗时（冷启动单独观测）。 |
| P1-02 | 稳定性 | 规则 ④“报告正文文数逐项锚定”若靠纯正则抓取中文报告所有数字，年份、序号、约数与四舍五入值会导致高误报，耗尽 2 轮重修后拦截合法报告。 | 采用结构化显式行内锚定标记 `[[ref:card_id:metric_key|显示值]]`：脚本对全部锚定标记按统一舍入容差（`<= 0.5%` 或单位换算一致）做 `100%` 精确核验并校验核心 KPI 覆盖率；前端直接渲染为可点击溯源角标。 |
| P1-03 | 高性能 | `apps/web/src/features/contextops/charts.tsx` 使用 ECharts `SVGRenderer`；大体积明细内嵌 `DashboardSpec` JSONB 会造成 PG TOAST 膨胀、列表接口慢查询与浏览器 SVG DOM 卡顿。 | 强制约束单卡片点数 `<= 500`、明细表 `<= 100` 行、单份 `DashboardSpec <= 256 KiB`；看板与报告列表接口仅做摘要列投影，禁止返回完整 `spec_json` 与报告全文。 |
| P1-04 | 可观测性 | 缺少异步进化管道与原 `trace_id / source_run_id` 的跨任务关联、核心 SLO 埋点与进化内容脱敏约束。 | 复用 `observability/observer.py`、`privacy.py` 与 `runtime/execution_trace.py`：异步进化作业继承 `source_run_id/trace_id` 记录各 Gate 耗时/裁决/Token；埋点校验首次通过率、规则拦截分布、沙箱冷热耗时、进化门禁通过率与回滚率；进化输出与审计摘要经 `privacy.py` 脱敏。 |
| P1-05 | 最小改动 / ACI | `apps/agent/AGENTS.md` 规定静态工具注册进 `tools/catalog.py`、单一通用原语、扁平无 `$defs`/`anyOf null`、错误返回 `ActionableToolError`、工作循环内 `tools[]` 恒定前缀；仓库已有 `prompts/tasks/dashboard/system.md`。 | 沙箱脚本调用统一收口为单个扁平通用原语 `run_skill_script`（保持 `tools[]` 恒定前缀），脚本报错转换为 `ActionableToolError`（`<= 4 KiB`）；明确激活本 Skill 时覆盖接管 `prompts/tasks/dashboard/system.md` 通用引导，避免规则冲突。 |

### 2.3 减法决策（避免过度设计）

| 序号 | 收缩项 | 简化方案（不影响 AC-01～AC-06） |
|---|---|---|
| S-01 | `curated_exemplar` 标杆看板自动提炼 | 枚举保留兼容，本期进化管线仅启用高信噪比的 `user_revision` 与 `script_self_heal`。 |
| S-02 | 周期性异步 Compaction 瘦身调度器 | 取消独立定时压缩任务；写入前在 Gate 2 检测到超限（`> 1500 Token` 或 `> 30` 条）时同步执行一次等价合并，仍超限则拒绝并提示管理员通过 UI-03 人工瘦身。 |
| S-03 | 「报告空间」四视图独立实体表 | `agent/main` 仅建 **4 张核心表**（`dashboard_asset`、`report_asset`、`skill_learned_version`、`skill_evolution_job`）；「图表与视图」从 `dashboard_asset` 卡片投影，「数据结果」复用已授权查询快照引用。 |
| S-04 | 看板刷新多分支版本树 | 刷新通过校验后原子更新当前看板快照与 `refreshed_at`（失败保留旧快照），历史对比复用同分类历史看板切换器。 |

## 3. 第二轮复审补充（2026-11-29）：机制层与场景定制层分层解耦

针对“通用机制层与业务场景定制层严格分层、避免未来演进耦合”的专项复查，发现初版 `TECH_DESIGN.md` 存在 3 处机制层反向依赖看板场景的硬编码穿透，现已按最小化原则全部收敛并回写至 [design/TECH_DESIGN.md](../design/TECH_DESIGN.md)（决策 `D-10`）：

1. **`tools/builtin/run_skill_script` 彻底去场景化**：移除硬编码的 `ALLOWED_SCRIPTS`、`dashboard_recipes.json` 与 `dashboard_repo.save_verified_draft` 分支；改由 Skill 声明式清单（`skill.yaml`）声明脚本白名单、注入 `learned_files`、`artifact_kind` 与 `degrade_rule_prefixes`，宿主侧通过静态 `ArtifactReceiptRegistry` 分发回执落盘。
2. **通用自进化引擎去看板化**：`skill_learned_version.file_key` 改为受各 Skill 清单约束的通用相对文件名；Gate 3 抽象为 `EvolutionCompatibilityValidator` 协议，由各 Skill 按需静态注册，进化引擎零 `import` 看板模块。
3. **校验脚本拆层与契约演进锚点**：通用视觉/数值/显式锚定规则沉淀至沙箱只读基座 `/opt/compass/lib/dashboard_validator_core.py`，看板脚本仅薄封装传入零售逆向指标字典与工作区配方；`DashboardSpec` 增加 `spec_version: "1.0"`，`dashboard_asset.category` 保持普通 `VARCHAR(32)`，前端采用 `CardRendererRegistry` 静态组件注册表。
4. **守住不过度设计底线**：维持 4 张强类型核心表与启动期静态注册表，不引入重型微内核或万能 EAV 表。

## 4. 下一步

[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) 已完成两轮生产级与分层架构收敛，待第 29 课基线（`0023`）合入后按任务分解（T1～T7）推进实施与迁移验收。
