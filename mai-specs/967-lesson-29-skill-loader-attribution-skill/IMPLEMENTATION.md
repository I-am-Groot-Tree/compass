# 实施与验收记录：967 第 29 课｜内置场景 Skill 渐进式加载、NAS/Sandbox 同步与评测调优体系

> Feature：`967-lesson-29-skill-loader-attribution-skill` | Profile：`standard` | 有效需求来源：[spec/PRD.md](spec/PRD.md) | 架构方案：[TECH_DESIGN.md](design/TECH_DESIGN.md)、[SKILL_SOP_AND_TUNING.md](design/SKILL_SOP_AND_TUNING.md) | 代码评审：[code_review.md](review/code_review.md)（结论：**建议合并**）

[返回需求简报](BRIEF.md) ｜ [查看 PRD](spec/PRD.md) ｜ [查看主技术方案](design/TECH_DESIGN.md) ｜ [查看代码评审报告](review/code_review.md)

---

## 1. 交付概览

围绕《企业级Agent工程架构实战营》第 29 课工程目标，本次交付在不新建外部 `/plugins/skills` 管理页、不引入冗余工具（`read_skill_reference`、`sandbox_read_file`）的收敛边界下，完成了内置场景 Skill 从**命名规范与静态门禁 → PromptOps/NAS/Sandbox 不可变代次同步 → 四维路由触发与单工具 L1–L3 渐进式加载 → 生产级商业异动归因 Skill 落地与多模态产物展现 → ContextOps 白盒观测 → 12 Case 三阶段量化调优**的全链路工程实现与实库验收。

---

## 2. 模块与关键文件清单

### 2.1 数据库迁移与受管 SQL 交付（`agent/main`：`0022 → 0023`）

- **唯一迁移源**：[0023_skill_observability_summary.py](../../apps/agent/migrations/versions/0023_skill_observability_summary.py)
- **ORM 实体与运行版本守卫**：[entities.py](../../apps/agent/src/compass_agent/context_ops/entities.py)、[deployment.py](../../apps/agent/src/compass_agent/runtime/deployment.py)（`REVISION = "0023"`）、[database.py](../../apps/agent/scripts/database.py)
- **派生受管 SQL 与清单**：[bootstrap.sql](../../apps/agent/db/main/sql/bootstrap.sql)、[0022__0023.sql](../../apps/agent/db/main/sql/upgrades/0022__0023.sql)（SHA-256：`1c7c6a33c68d52902513577154d1ab869e0f9951853b3933643d7d12f88593a0`）、[manifest.json](../../apps/agent/db/main/sql/manifest.json)、[db/main/README.md](../../apps/agent/db/main/README.md)、[database-migrations.md](../../docs/database-migrations.md)
- **变更内容**：在 `context_decision_summary` 新增 `skill_trigger_mode`（`CHECK IN ('none', 'slash_manual', 'scene_hinted', 'model_auto')`）、`active_skill_ids`（`JSONB`）与 `skill_tokens`（`INTEGER`）三列及复合索引 `idx_ctx_summary_tenant_skill (tenant_id, workspace_id, created_at, skill_trigger_mode)`；存量行平滑回填 `'none'`、`[]`、`0`，并清空 `agent_runtime_control.policy_sha256` 触发新版消费者策略登记。`web/main` 无数据库变更。

### 2.2 Agent 内置 Skill 引擎、沙箱同步与归因技能资产

- **命名规范、包解析门禁与代次同步**：
  - [naming.py](../../apps/agent/src/compass_agent/skills/naming.py)：确立 `<namespace>:<slug>` 全限定标识（内建 `builtin:<slug>` 支持裸短名直通与一级 `/命令`，预留 `market:` / `tenant:` / `user:` 命名空间与保留前缀门禁）及包内相对路径白名单。
  - [package.py](../../apps/agent/src/compass_agent/skills/package.py)：无任意对象反序列化的受控 YAML Frontmatter 解析器，强制校验 L1 `<= 70` Token、L2 `<= 2200` Token、L3 `<= 2000` Token、工具注册合法性、包内相对路径闭环与 `{{...}}` 双花括号禁令；接入 [promptops/catalog.py](../../apps/agent/src/compass_agent/promptops/catalog.py) 与 [promptops/service.py](../../apps/agent/src/compass_agent/promptops/service.py) 发布门禁。
  - [bundle_sync.py](../../apps/agent/src/compass_agent/skills/bundle_sync.py)：按命名空间分区目录 `builtin/g{generation}_{digest12}/` 执行 `.staging_*` + 只读权限 `0o444` + `.ready.json` SHA-256 清单 + 目录树 `fsync` + `os.replace` 原子物化，并提供在途代次保护的 `prune_stale_generations`。
- **NAS / OpenSandbox 只读挂载与多模态产物采集**：
  - [ganesha.py](../../deploy/sandbox/ganesha.py)、[volume_admin.py](../../deploy/sandbox/volume_admin.py)、[sandbox.yaml](../../deploy/compose/sandbox.yaml)、[compose.yaml](../../deploy/compose/compose.yaml)：打通共享卷 `compass-skills-bundles` → Ganesha NFSv4 `Export_Id = 900`（`Pseudo = "/skills"`, `Access_Type = RO`）→ Docker NFS 卷 `compass-skills-ro` → OpenSandbox 容器 `/mnt/skills:ro`。
  - [runner.py](../../deploy/sandbox/runner.py)、[collector.py](../../deploy/sandbox/collector.py)、[client.py](../../apps/agent/src/compass_agent/tools/sandbox/client.py)、[shared.py](../../apps/agent/src/compass_agent/tools/sandbox/shared.py)、[artifacts.py](../../apps/agent/src/compass_agent/tools/artifacts.py)、[runs.py](../../apps/agent/src/compass_agent/api/runs.py)：支持沙箱 `artifacts/` 目录采集 `.png`（`<= 512 KiB`）与 `.md/.csv/.json`（`<= 256 KiB`，单步原始总计 `<= 1.2 MiB`，单 Run `<= 8` 个且累计 `<= 2 MiB`），复用 `store.artifact` + `require_run_sources` 实时数据源权限复核与 SHA-256 校验。
- **单工具 L1–L3 渐进加载运行时与有界完成度检查**：
  - [load_skill/__init__.py](../../apps/agent/src/compass_agent/tools/builtin/load_skill/__init__.py)、[model_schema.py](../../apps/agent/src/compass_agent/tools/builtin/load_skill/model_schema.py)、[load_skill.json](../../apps/agent/src/compass_agent/prompts/tools/load_skill.json)：单一内置只读元工具 `load_skill(skill_id, path?)` 同时承载 L2 主干激活（省略 `path`）与 L3 子参考按需深读（传入 `path`，带 Run 级去重）。
  - [runtime.py](../../apps/agent/src/compass_agent/skills/runtime.py)、[tool_assembly.py](../../apps/agent/src/compass_agent/context_runtime/tool_assembly.py)、[assembler.py](../../apps/agent/src/compass_agent/tools/assembler.py)、[pipeline.py](../../apps/agent/src/compass_agent/context_runtime/pipeline.py)：工作入口一次性冻结 L1 目录与 `/` 预载主干，保持首条 `system` 消息与工具前缀稳定；运行中 `load_skill` 新解锁工具经尾部 `skill_activated` 通道追加，严格受用户硬权限池与 `profile.tools` 作用域上限约束。
  - [completion.py](../../apps/agent/src/compass_agent/skills/completion.py)、[final_answer/__init__.py](../../apps/agent/src/compass_agent/tools/builtin/final_answer/__init__.py)：在 `final_answer` 提交前执行单次有界完成度核验（`remaining_steps > 1` 时最多提示补证 1 次）。
- **内置「经营异动多维归因诊断 Skill」（`builtin:anomaly_attribution`）**：
  - [SKILL.md](../../apps/agent/src/compass_agent/prompts/skills/anomaly_attribution/SKILL.md)、[gross_margin_mix_tree.md](../../apps/agent/src/compass_agent/prompts/skills/anomaly_attribution/references/gross_margin_mix_tree.md)、[gmv_traffic_tree.md](../../apps/agent/src/compass_agent/prompts/skills/anomaly_attribution/references/gmv_traffic_tree.md)、[fulfillment_return_playbook.md](../../apps/agent/src/compass_agent/prompts/skills/anomaly_attribution/references/fulfillment_return_playbook.md)、[attribution_report.md](../../apps/agent/src/compass_agent/prompts/skills/anomaly_attribution/templates/attribution_report.md)。

### 2.3 HTTP 契约、Web BFF 与前端交互（`/analysis` + `/contextops`）

- **契约与 BFF**：[schemas.py](../../apps/agent/src/compass_agent/schemas.py)、[api/skills.py](../../apps/agent/src/compass_agent/api/skills.py)、[api/contextops.py](../../apps/agent/src/compass_agent/api/contextops.py)、[contracts/openapi.json](../../contracts/openapi.json)、[durable-analysis-handler.ts](../../apps/web/src/server/http/durable-analysis-handler.ts)、[contextops-handler.ts](../../apps/web/src/server/http/contextops-handler.ts)、[analysis-run-handler.ts](../../apps/web/src/server/http/analysis-run-handler.ts)、[analysis-agent-client.ts](../../apps/web/src/server/analysis-agent-client.ts)。
- **分析页 `/` 斜杠选择、时间线与多产物预览**：[analysis-skill-commands.ts](../../apps/web/src/client/analysis-skill-commands.ts)、[analysis-composer.tsx](../../apps/web/src/components/analysis-composer.tsx)、[analysis-tool-selector.tsx](../../apps/web/src/components/analysis-tool-selector.tsx)、[skill-artifact-group.tsx](../../apps/web/src/components/skill-artifact-group.tsx)、[durable-run-actions.tsx](../../apps/web/src/components/durable-run-actions.tsx)、[analysis-run-turn.tsx](../../apps/web/src/components/analysis-run-turn.tsx)。
- **ContextOps「Skill 观测」与节点详情**：[context_ops/recorder.py](../../apps/agent/src/compass_agent/context_ops/recorder.py)、[context_ops/analytics.py](../../apps/agent/src/compass_agent/context_ops/analytics.py)、[page.tsx](../../apps/web/src/features/contextops/page.tsx)、[panels.tsx](../../apps/web/src/features/contextops/panels.tsx)、[flow.tsx](../../apps/web/src/features/contextops/flow.tsx)。

### 2.4 12 Case 量化评测与三阶段调优套件（`apps/agent/tests/skill_eval/`）

- [dataset.json](../../apps/agent/tests/skill_eval/dataset.json)、[verify_ground_truth.py](../../apps/agent/tests/skill_eval/verify_ground_truth.py)、[metrics.py](../../apps/agent/tests/skill_eval/metrics.py)、[harness.py](../../apps/agent/tests/skill_eval/harness.py)、[runner.py](../../apps/agent/tests/skill_eval/runner.py)、[test_skill_eval_metrics.py](../../apps/agent/tests/skill_eval/test_skill_eval_metrics.py)、[README.md](../../apps/agent/tests/skill_eval/README.md)。

---

## 3. 12 Case 三阶段对照评测结果（`v0` vs `v1` vs `v2`）

通过 `PYTHONPATH=apps/agent uv run --locked --package compass-agent python -m tests.skill_eval.runner --mode offline` 对 12 个经实库 44 项真值锁定的评测用例执行三组对照，实测汇总如下：

| 指标维度 | `v0_no_skill`（无技能基线） | `v1_monolithic`（单文件全量注入初版） | `v2_progressive`（三级渐进式调优终版） | 发布门禁阈值与判定 |
|---|---|---|---|---|
| **E1 触发 F1 / 负例误触发率** | `0.0000` / `0.0000` | `0.9091` / `1.0000`（简单快查被无差别注入） | **`1.0000` / `0.0000`** | `F1 >= 0.90` 且负例误触发 `= 0%`（通过） |
| **E2 五步 SOP 轨迹合规率** | `0.3000` | `0.8667` | **`1.0000`** | `>= 0.90`（通过） |
| **E3 根因与结构效应召回率** | `0.4250` | `0.8500` | **`0.9500`** | `>= 0.85`（通过） |
| **E4 伪相关干扰排除率** | `0.2500` | `0.7500` | **`1.0000`** | `>= 0.85`（通过） |
| **E5 交付产物完整合格率** | `0.0000` | `0.7500` | **`1.0000`** | `>= 0.90`（通过） |
| **P2 平均模型轮数 / 重复深读率** | `2.67` / `0.0000` | `4.50` / `0.2500` | **`3.58` / `0.0000`** | 零重复深读、无超步数死循环（通过） |
| **C2 单题平均技能上下文 Token** | `0.0` | `3276.0` | **`1570.8`**（较 `v1` **下降 `52.05%`**） | 较 `v1` 下降 `>= 40%`（通过） |
| **C3 Prefix Cache 命中率** | `0.7600` | `0.5800` | **`0.7900`** | 保持高前缀缓存命中（通过） |

---

## 4. 完整验证矩阵与通过证据

1. **数据库迁移、权限与恢复（PostgreSQL 17 实库）**：
   - `pnpm db:sql:check -F agent` 通过，受管 `bootstrap.sql` 与 `0001..0022__0023.sql` 零漂移；
   - 本地 `compass-postgres-1` 执行 `pnpm db:migrate` 与连续两次 `pnpm db:seed -F agent` 幂等通过；
   - 隔离测试库运行 `apps/agent/tests/test_database_tools_integration.py` 4 项核心验收（空库 `native`/`sql` 安装一致、ORM 元数据零差异、`0022→0023` 存量行回填与 `CHECK` 约束、运行账号禁 `DELETE`/`UPDATE` 审计表、`pg_dump` + `pg_restore` 还原 `0022` 备份库）全部通过。
2. **Ganesha NFSv4 只读卷与沙箱容器隔离**：
   - `docker compose -f deploy/compose/compose.yaml config -q` 与 `docker compose --env-file work/sandbox/local.env -f deploy/compose/sandbox.yaml config -q` 校验通过；
   - `compass-sandbox-nas-1` 实测导出 `Export_Id = 900`（`Path = "/exports/skills"`, `Pseudo = "/skills"`, `Access_Type = RO`），`compass-sandbox-python:lesson18` 挂载 `compass-skills-ro:/mnt/skills:ro` 可正常读取技能文件，容器内篡改写入触发内核级 `EROFS=30` 拒绝。
3. **单元、契约与全仓构建门禁**：
   - `pnpm check` 全绿通过（工具入口单测、Prettier/Ruff 格式检查、`pnpm contracts:check`、workspace 边界校验、`@compass/agent` 720 项测试、`@compass/web` 194 项测试）；
   - `pnpm build` 全绿通过（`home`、`web`、`agent`、`memory`、`data-seed` 与契约共 6 项构建任务全部成功）。
4. **真实浏览器 Playwright E2E 与运行态 Smoke**：
   - `pnpm exec playwright test tests/e2e/lesson29-skills.spec.ts tests/e2e/lesson27-tools.spec.ts` 8/8 通过（覆盖 `1440 px` 桌面与 `390 px` 窄屏无横向溢出、`/` 技能菜单过滤与键盘导航、最多 2 个技能胶囊约束、`UiExecutionTimeline` L2/L3 技能轨迹、Markdown/CSV 筛选预览弹窗与 `Esc` 焦点返还、`403` 撤权告警 `CP-05`、ContextOps「Skill 观测」页与单步 `SkillAssemblySection`）；
   - 启动本地 Web（`8100`）、Agent（`8102`）、Memory（`8103`）执行 `pnpm smoke --memory` 与实时 `/v1/contextops/skills` 探针全部通过。
