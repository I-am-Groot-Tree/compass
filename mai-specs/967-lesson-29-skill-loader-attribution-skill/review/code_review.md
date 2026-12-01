# 代码评审报告：967 第 29 课｜内置场景 Skill 渐进式加载、NAS/Sandbox 同步与评测调优体系

> Feature：`967-lesson-29-skill-loader-attribution-skill` | 阶段：`code-review` | Profile：`standard` | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | 对照设计：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[SKILL_SOP_AND_TUNING.md](../design/SKILL_SOP_AND_TUNING.md)、[design_review.md](design_review.md) | 工作区基线：`HEAD = ab2e238113a7250fa5bbb12284eaefe0d6e56909`

[返回需求简报](../BRIEF.md) ｜ [查看 PRD](../spec/PRD.md) ｜ [查看主技术方案](../design/TECH_DESIGN.md) ｜ [查看实施记录](../IMPLEMENTATION.md)

---

## 1. 总体结论：**建议合并（Approve for Merge）**

- **结论判定**：**建议合并**（当前剩余 `0` 个 P0 阻断项、`0` 个未关闭 P1 重要缺陷、`1` 个非阻断 P2 演进建议；审中发现的 3 项契约与工程边界问题 `CR-01～CR-03` 已在本次闭环内完成最小修复并通过回归复验）。
- **核心依据与成立条件**：
  1. **设计契约与方案评审要求 100% 闭环落地**：实现完整覆盖 [spec/PRD.md](../spec/PRD.md) 的 `FR-01～FR-10`、`FR-C01～FR-C03`、`UI-01～UI-03`、`BR-01～BR-10` 及 `AC-01～AC-06`，并逐项落实了 [design_review.md](design_review.md) 的 `F-01～F-06` 修正要求（尾部 `skill_activated` 增量解锁通道、`assembly.json` 门禁、`plugins` 权限解耦、跨栈 `compass-skills-bundles` / `compass-skills-ro` 只读卷、沙箱 `2 MiB` 采集信封对齐、复用 `store.artifact` + `require_run_sources` 实时源权限复核、PromptOps 引用与双花括号防护、`final_answer` 双协议完成度拦截）。
  2. **范围收敛严密，零越界实现**：未改动或启用 Web `/plugins/skills` 页面；未引入冗余的 `read_skill_reference` 或 `sandbox_read_file` 工具；生产源码与内置 `anomaly_attribution` 技能包对 `CA-01～CA-12` 评测题保持零硬编码耦合（经 `test_showcase_isolation.py` 与 `test_skill_loader_lesson29.py` 双重核验）。
  3. **真实多栈环境证据完备**：PostgreSQL 17 空库/旧库 `0022→0023` 双模式迁移与 `pg_dump`/`pg_restore` 恢复测试、真实零售库 44 项金标准核验、12 Case 三阶段离线评测套件（`v2` 较 `v1` 技能上下文 Token 下降 `52.05%`）、Ganesha NFSv4 `Export_Id=900` 容器只读挂载 `EROFS=30` 实测、Playwright 桌面 `1440 px` 与窄屏 `390 px` 端到端测试、本地三端 `pnpm smoke --memory` 以及全仓 `pnpm check` + `pnpm build` 全部通过。
  4. **合并前置边界提醒**：提交本课节点时仅暂存 `967` 关联源码、契约、迁移与文档，保留工作区中属于后续课次（`965`、`966`）的未提交规格草稿不予混入。

---

## 2. 范围与证据

### 2.1 比较基线、工作区范围与内容指纹

- **仓库与基线提交**：`/Users/guomeiqing/Documents/geektime-course/learner-kit/code/compass`，`HEAD = ab2e238113a7250fa5bbb12284eaefe0d6e56909`
- **暂存区（`git diff --cached`）**：空（全部变更位于工作区 unstaged + untracked，便于按课次边界独立暂存审查）。
- **工作区范围划分**：
  - **本 Feature（967）纳入审查的修改与新增**：`apps/agent/`（迁移 `0023`、派生 SQL `0001..0022__0023.sql`、`skills/*`、`prompts/skills/anomaly_attribution/*`、`tools/builtin/load_skill/*`、`api/skills.py`、`context_runtime/*`、`context_ops/*`、`runtime/*`、`tools/*`、`tests/skill_eval/*`、`tests/test_skill_loader_lesson29.py` 等）、`apps/web/`（BFF `skills` 与 `contextops/skills` 路由、内联/下载产物透传、`analysis-skill-commands.ts`、`analysis-composer.tsx`、`analysis-tool-selector.tsx`、`skill-artifact-group.tsx`、`contextops/{page,panels,flow}.tsx`、`tests/e2e/lesson29-skills.spec.ts`、`tests/skill-commands-and-bff.test.ts`）、`contracts/*`、`deploy/{compose,sandbox}/*`、`docs/database-migrations.md`、`.gitignore` 及 `mai-specs/967-lesson-29-skill-loader-attribution-skill/*`。
  - **严格隔离排除项**：工作区中未提交的 `mai-specs/965-*` 与 `mai-specs/966-*` 规格文件属于相邻课次独立资产，本次评审按仓库 Feature 隔离红线不读取、不修改、不纳入本课合并集。

| 关键实现文件 | SHA-256 指纹前 16 位 | 审查职责域 |
|---|---|---|
| [0023_skill_observability_summary.py](../../../apps/agent/migrations/versions/0023_skill_observability_summary.py) | `01ff91c0ce9b36e4` | `agent/main` `0022→0023` 原生迁移、历史回填与 `policy_sha256` 重置 |
| [0022__0023.sql](../../../apps/agent/db/main/sql/upgrades/0022__0023.sql) | `1c7c6a33c68d5290` | 受管区间升级 SQL 交付物 |
| [naming.py](../../../apps/agent/src/compass_agent/skills/naming.py) | `7308b7c330f85d73` | `<namespace>:<slug>` 全限定命名、保留前缀与子路径白名单 |
| [package.py](../../../apps/agent/src/compass_agent/skills/package.py) | `85fc928cca8ce3c5` | 安全受控 Frontmatter 解析、PromptOps 静态门禁与容量预算校验 |
| [bundle_sync.py](../../../apps/agent/src/compass_agent/skills/bundle_sync.py) | `d45383bfd5b4e9cd` | 命名空间分区 staging + `fsync` + `os.replace` 不可变物化与代次清理 |
| [runtime.py](../../../apps/agent/src/compass_agent/skills/runtime.py) | `ea183d73b672e8a2` | 四维准入过滤、L1 入口冻结、`load_skill(skill_id, path?)` L2/L3 与观测追踪 |
| [completion.py](../../../apps/agent/src/compass_agent/skills/completion.py) | `89223b8a750ae6ce` | `final_answer` 提交前单次有界完成度门禁（`remaining_steps > 1`） |
| [SKILL.md](../../../apps/agent/src/compass_agent/prompts/skills/anomaly_attribution/SKILL.md) | `46dc899f8a9375cf` | 生产级「经营异动多维归因诊断 Skill」（v2）主干五步 SOP |
| [pipeline.py](../../../apps/agent/src/compass_agent/context_runtime/pipeline.py) | `022c9fcbfa867be1` | Prefix Cache 恒定保护、`continuation_token` 续跑与 `profile.tools` 上限守卫 |
| [tool_assembly.py](../../../apps/agent/src/compass_agent/context_runtime/tool_assembly.py) | `57f3ecc23e775144` | `slash_recommended` 前缀工具与 `runtime_skill_tools` 尾部增量通道装配 |
| [analytics.py](../../../apps/agent/src/compass_agent/context_ops/analytics.py) | `c0584c7e5dd4fad1` | ContextOps `skills_overview` 四阶漏斗、分技能聚合与租户/成员隔离 |
| [ganesha.py](../../../deploy/sandbox/ganesha.py) | `46ac84e02cb2f19d` | Ganesha NFSv4 `Export_Id = 900` `/skills` 只读导出（`Access_Type = RO`） |
| [collector.py](../../../deploy/sandbox/collector.py) | `f83a3aa94f3fea64` | `O_NOFOLLOW` 有界多产物安全采集（`.png/.csv/.md/.json`，单步 `<= 1.2 MiB`） |
| [analysis-composer.tsx](../../../apps/web/src/components/analysis-composer.tsx) | `4ab09d7a24ccd1f9` | `/` 斜杠技能菜单、IME 保护、键盘导航与最多 2 个技能胶囊约束 |
| [skill-artifact-group.tsx](../../../apps/web/src/components/skill-artifact-group.tsx) | `d5e9337ffaad68dd` | 多类型归因产物卡片、SHA-256 校验弹窗预览、CSV 筛选与 `403` 提示 |
| [panels.tsx](../../../apps/web/src/features/contextops/panels.tsx) | `333691fc3b6ece0b` | ContextOps 顶层「Skill 观测」面板、四阶漏斗与补证运行下钻 |

### 2.2 验收标准（AC-01～AC-06）实现与测试证据核对

| 验收编号 | 核心实现落点 | 实测验证证据与结果 | 状态 |
|---|---|---|---|
| **AC-01** 命名门禁与代次原子同步及沙箱 `:ro` 隔离 | [naming.py](../../../apps/agent/src/compass_agent/skills/naming.py#L43-L112)、[package.py](../../../apps/agent/src/compass_agent/skills/package.py#L188-L355)、[bundle_sync.py](../../../apps/agent/src/compass_agent/skills/bundle_sync.py#L73-L195)、[ganesha.py](../../../deploy/sandbox/ganesha.py#L46-L52)、[volume_admin.py](../../../deploy/sandbox/volume_admin.py#L43-L71)、[client.py](../../../apps/agent/src/compass_agent/tools/sandbox/client.py#L84-L98) | `test_skill_loader_lesson29.py`（保留前缀/非法命名空间/双花括号/坏引用拦截、8 线程并发物化幂等、在途代次保留清理）通过；真实 `compass-sandbox-nas-1` NFSv4 `Export_Id=900` 挂载 `compass-skills-ro:/mnt/skills:ro` 至 `compass-sandbox-python:lesson18` 实测 `SKILL.md` 可读且写操作返回 `EROFS=30` | 已通过 |
| **AC-02** 多维归属、`/` 指定与 `load_skill(skill_id, path?)` 协同 | [runtime.py](../../../apps/agent/src/compass_agent/skills/runtime.py#L33-L451)、[assembler.py](../../../apps/agent/src/compass_agent/tools/assembler.py#L137-L165) 与第 340–382 行、[pipeline.py](../../../apps/agent/src/compass_agent/context_runtime/pipeline.py#L292-L315)、[skills.py](../../../apps/agent/src/compass_agent/api/skills.py#L76-L150)、[analysis-composer.tsx](../../../apps/web/src/components/analysis-composer.tsx#L180-L249) | `test_load_skill_l2_l3_dedup_traversal_and_finance_ceiling`、`test_continuation_token_runtime_skill_unlock_and_plugins_false_compat`、`skill-commands-and-bff.test.ts` 与 Playwright `lesson29-skills.spec.ts`（`1440 px` + `390 px` 键盘选中、上限 2 拦截、`skillIds` 提交）全部通过 | 已通过 |
| **AC-03** 五步归因 SOP、辛普森悖论拆解与多产物权限闭环 | [SKILL.md](../../../apps/agent/src/compass_agent/prompts/skills/anomaly_attribution/SKILL.md)、`references/*.md`、[completion.py](../../../apps/agent/src/compass_agent/skills/completion.py#L26-L168)、[collector.py](../../../deploy/sandbox/collector.py#L50-L118)、[artifacts.py](../../../apps/agent/src/compass_agent/tools/artifacts.py#L46-L148)、[runs.py](../../../apps/agent/src/compass_agent/api/runs.py#L431-L468)、[skill-artifact-group.tsx](../../../apps/web/src/components/skill-artifact-group.tsx#L77-L308) | `verify_ground_truth.py` 实连零售库核验 12 题 44 项指标通过（含 2025-08 净毛利率 `-2.55pp` 结构移位 `-1.69pp` 占 `66.3%`）；完成度补证单次有界单测、多产物配额/SHA-256 单测及 Playwright 报告/CSV 筛选/`403` 撤权告警验收全部通过 | 已通过 |
| **AC-04** ContextOps「Skill 观测」与单步渐进加载白盒追踪 | [recorder.py](../../../apps/agent/src/compass_agent/context_ops/recorder.py#L261-L323)、[analytics.py](../../../apps/agent/src/compass_agent/context_ops/analytics.py#L804-L985)、[contextops.py](../../../apps/agent/src/compass_agent/api/contextops.py#L51-L63)、[panels.tsx](../../../apps/web/src/features/contextops/panels.tsx#L1335-L1592)、[flow.tsx](../../../apps/web/src/features/contextops/flow.tsx#L165-L245) | `test_contextops_skills_overview_and_flow_node_projection`（管理员全量 vs 普通成员本人隔离、四阶漏斗、补证筛选）与 Playwright ContextOps 视图验收通过；实时 HTTP 探针 `GET /v1/contextops/skills?window=7d` 返回 200 | 已通过 |
| **AC-05** 12 Case 量化评测集与 `v0 / v1 / v2` 三阶段调优闭环 | `apps/agent/tests/skill_eval/{dataset.json, metrics.py, harness.py, runner.py, test_skill_eval_metrics.py}`、[test_showcase_isolation.py](../../../apps/agent/tests/test_showcase_isolation.py) | `python -m tests.skill_eval.runner --mode offline` 产出完整三组 10 项指标对比报告：`E1_trigger_f1 = 1.0`、负例误触发 `0.0`、`E2_trajectory_compliance = 1.0`、`E3_root_cause_mix_recall = 0.95`、`E4_spurious_rejection_rate = 1.0`、`E5_artifact_integrity_rate = 1.0`、`v2` 较 `v1` 技能 Token 下降 `52.05%`（门禁要求 `>= 40%`） | 已通过 |
| **AC-06** 数据库迁移、契约生成与全仓门禁一致性 | [0023_skill_observability_summary.py](../../../apps/agent/migrations/versions/0023_skill_observability_summary.py)、[manifest.json](../../../apps/agent/db/main/sql/manifest.json)、[test_database_tools_integration.py](../../../apps/agent/tests/test_database_tools_integration.py#L1244-L1316)、`contracts/*` | PostgreSQL 17 实库 `test_database_tools_integration.py`（空库 `native`/`sql` 等价、`0001→0023`、`0022→0023` 历史回填、权限拒绝、`pg_dump`/`pg_restore` 恢复）4/4 通过；`pnpm db:sql:check -F agent`、`pnpm contracts:check`、`pnpm check`（720 Python + 194 Web 单测）与 `pnpm build`（6/6 包）全部通过 | 已通过 |

---

## 3. 关键发现与审中闭环记录

> 当前代码处于**零未关闭 P0 / P1 问题**状态。以下如实记录本次审查过程中沿真实调用链识别并已在同一轮次完成修复复验的 3 项重要问题（`CR-01～CR-03`），以及 1 项非阻断 P2 建议（`CR-04`）。

### CR-01｜[P1 · 已修复并复验] `continuation_token` 续跑分支遍历 `draft.tools` 可能绕过 `profile.tools` 作用域上限

- **文件与定位**：[pipeline.py](../../../apps/agent/src/compass_agent/context_runtime/pipeline.py#L264) 与 [pipeline.py](../../../apps/agent/src/compass_agent/context_runtime/pipeline.py#L305-L309)
- **触发条件与影响机制**：在 `prepare_input` 中，第 264 行先执行 `declared = [t for t in draft.tools if t.function.name in profile.tools]` 完成作用域上限过滤（例如 `answerProtocol == 1` 下 `finance` 作用域的 `toolCeiling` 排除 `python_analysis`）；但在第 292 行 `if draft.continuation_token:` 续跑分支内，原实现写为 `declared = [t for t in draft.tools if t.function.name in previous["tools"] or t.function.name in activated_names]`。若受限作用域在第 1 步调用 `load_skill` 使推荐工具进入 `activated_names`，第 2 步将直接从 `draft.tools` 放行该工具，绕过第 264 行的 `profile.tools` 裁剪。
- **变更归因**：本次新增 `skill_activated` 续跑放行逻辑引入。
- **修复与复验证据**：已将第 307 行迭代源由 `draft.tools` 收紧为已通过 `profile.tools` 过滤的 `declared`（见指纹 `022c9fcbfa867be1`），并重新通过 `apps/agent` 全量 720 项测试与全仓 `pnpm check`。**不阻断合并（已关闭）**。

### CR-02｜[P1 · 已修复并复验] 产物权限告警、加载态与 ContextOps 空状态文案与 PRD 契约表存在字面差异

- **文件与定位**：[skill-artifact-group.tsx](../../../apps/web/src/components/skill-artifact-group.tsx#L116-L119) 与第 238 行、[panels.tsx](../../../apps/web/src/features/contextops/panels.tsx#L1392-L1394)
- **触发条件与影响机制**：对照 [spec/PRD.md](../spec/PRD.md) §8 最终文案表，`403` 撤权告警（`CP-05`）、产物校验读取提示（`CP-06`）及 ContextOps 无记录空状态（`CP-07`）使用了近义自拟句式，未与 PRD 逐字对齐，可能影响课程讲义截图与验收脚本的精确匹配。
- **变更归因**：本次新增前端组件文案偏差。
- **修复与复验证据**：已将三处文案逐字对齐 PRD `CP-05 / CP-06 / CP-07`，同步更新 [lesson29-skills.spec.ts](../../../apps/web/tests/e2e/lesson29-skills.spec.ts#L426-L428)，重新执行 `@compass/web` 生产构建与 Playwright 8/8 回归测试全部通过。**不阻断合并（已关闭）**。

### CR-03｜[P2 · 已修复并复验] 子目录执行 `pytest` 产生的本地代次缓存目录未列入根 `.gitignore`

- **文件与定位**：[.gitignore](../../../.gitignore#L27-L30)、[db/main/README.md](../../../apps/agent/db/main/README.md#L27-L35)
- **触发条件与影响机制**：当开发者或 Turbo 在 `apps/agent/` 工作目录下运行单测时，默认相对路径 `work/runtime/skills-bundles` 解析至 `apps/agent/work/runtime/skills-bundles/`；此前 `.gitignore` 仅忽略了 `/work/` 与 `/apps/agent/work/runtime/tool-results/`，导致本地测试物化的只读缓存文件出现在 `git status` 未跟踪列表中。同时 `apps/agent/db/main/README.md` 示例命令中的目标版本号仍停留在 `0020`。
- **修复与复验证据**：已在 `.gitignore` 补齐 `/apps/agent/work/runtime/skills-bundles/`，并将 `apps/agent/db/main/README.md` 的受管 SQL 示例同步至 `0023`；复查 `git ls-files --others --exclude-standard` 确认工作区干净无派生噪声。**不阻断合并（已关闭）**。

### CR-04｜[P2 · 非阻断建议] 在线大模型 Provider 端到端实跑评分保持按需手动触发

- **文件与定位**：[runner.py](../../../apps/agent/tests/skill_eval/runner.py)
- **说明**：`skill_eval` 已内置 `--mode offline`（零外部 API 依赖，验证真实配置、渐进加载漏斗、确定性轨迹与三维 10 项指标门禁）与 `--mode live`（连接外部商业模型 Provider 实跑 12 题 × 3 组 = 36 次持久 Run）双模式。鉴于外部模型 API 存在计费与速率波动，CI 与日常 `pnpm check` 保持运行离线模式与 `test_skill_eval_metrics.py` 即可；课程录制演示前可在配置有效 Provider 密钥后按需执行一次 `--mode live` 留存实跑账单样本。

---

## 4. 已执行验证与待验证事项汇总

### 4.1 已执行并通过的验证命令

| 验证维度 | 执行命令（工作目录：`learner-kit/code/compass`） | 退出码与关键观察 |
|---|---|---|
| 全仓门禁与单测 | `pnpm check` | `0`（工具脚本测试、Prettier/Ruff 格式检查、`contracts:check`、workspace 边界检查、Agent 720 项单测、Web 194 项单测全部通过） |
| 全仓生产构建 | `pnpm build` | `0`（`home`、`web`、`agent`、`memory`、`data-seed` 与契约构建 6/6 成功） |
| PostgreSQL 17 迁移与恢复 | `pytest apps/agent/tests/test_database_tools_integration.py -k "test_native_and_sql_upgrade_preserve_rows_and_runtime_permissions or test_migration_matches_runtime_metadata or test_0023_skill_observability_upgrade_backfills_legacy_rows_and_preserves_grants"` | `0`（4/4 通过：验证空库 `native`/`sql` 安装一致、ORM 元数据零漂移、`0022→0023` 存量回填与约束、运行角色禁写审计表、`pg_dump`/`pg_restore` 独立库恢复） |
| 真实零售库金标准复核 | `uv run --locked --package compass-agent python apps/agent/tests/skill_eval/verify_ground_truth.py` | `0`（`OK: verified 44 gold-standard metrics across 12 cases`） |
| 12 Case 三阶段评测套件 | `PYTHONPATH=apps/agent uv run --locked --package compass-agent python -m tests.skill_eval.runner --mode offline` | `0`（12 题 `v0 / v1 / v2` 对比门禁全绿，`v2` 较 `v1` 技能上下文 Token 降低 `52.05%`） |
| Ganesha NFSv4 `:ro` 容器隔离 | `docker run --rm --network compass-sandbox_sandbox-net -v compass-skills-ro:/mnt/skills:ro compass-sandbox-python:lesson18 ...` | `0`（`Export_Id=900` `/skills` 只读挂载可读，容器内写入触发内核级 `EROFS=30` 拒绝） |
| Playwright 桌面与窄屏 E2E | `pnpm exec playwright test tests/e2e/lesson29-skills.spec.ts tests/e2e/lesson27-tools.spec.ts` | `0`（8/8 通过：覆盖 `1440 px` 与 `390 px` 零横向溢出、`/` 键盘交互、技能时间线、多产物弹窗预览与 `403` 恢复、ContextOps 观测页） |
| 本地多服务运行态联调 | `pnpm db:seed -F agent`（连续两次幂等）+ `pnpm smoke --memory` + 实时 `/v1/contextops/skills` 探针 | `0`（Web → BFF → Agent → PostgreSQL 17 与 Memory `/readyz` 全部 200） |
| 空白符与文风/隔离红线检查 | `git diff --check` + 正则扫描禁用句式与 `CA-01..CA-12` 泄露 | `0`（零空白符错误、零禁用句式、零评测集硬编码泄露） |

### 4.2 待验证事项（非阻断）

- **在线商业大模型实跑对照（可选，非合并阻断）**：当前本地 `.env` 用于工程验收，未强绑付费线上推理密钥；如需在课程讲义附录刷新特定商用模型（如 DeepSeek-V3 / Qwen-Max）的实时端到端延迟分位数，可在配置密钥后运行 `python -m tests.skill_eval.runner --mode live` 获取。

---

## 5. 下一步建议

- 本 Feature（`967-lesson-29-skill-loader-attribution-skill`）代码评审流程已通过，无未关闭阻塞项。
- 若准备进入第 29 课工程节点归档收尾（同步 Home 课程技术方案离线 HTML、限定第 29 课文件范围提交并打 `compass/L29-complete` 标签），可直接发送：
  > `请按 geektime-lesson-implementation-finalizer 为第 29 课（Feature 967）完成离线技术方案接入、限定范围代码提交与课程资料同步。`
