# 技术方案评审报告：967 第 29 课｜内置场景 Skill 渐进式加载、NAS/Sandbox 同步与评测调优体系

> Feature：`967-lesson-29-skill-loader-attribution-skill` | 阶段：`design-review` | Profile：`standard` | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[SKILL_SOP_AND_TUNING.md](../design/SKILL_SOP_AND_TUNING.md) | 代码基线：`learner-kit/code/compass` 当前工作树（`REVISION = "0022"`）

[返回需求简报](../BRIEF.md) ｜ [查看 PRD](../spec/PRD.md) ｜ [查看主技术方案](../design/TECH_DESIGN.md)

---

## 1. 总体结论：**有条件通过（Conditional Pass）**

- **结论判定**：**有条件通过**（`0` 个 P0 架构阻断项，`4` 个 P1 实施契约与边界修正项，`2` 个 P2 减法与索引优化建议）。
- **核心判断依据**：
  1. **问题定义准确，宏观架构符合最小必要复杂度（MVP）**：方案严格守住了“不建 Web `/plugins/skills` 页面、不建平行 Skill 配置表、不新增 `read_skill_reference` 与 `sandbox_read_file` 冗余工具”的收敛边界。复用 PromptOps 单一权威源、按命名空间分区的不可变代次物化（`builtin/g{id}_{digest12}/`）、单工具 `load_skill(skill_id, path?)` 三级渐进披露、有界单次 `SkillCompletionCheck` 以及 12 Case 三维十项量化调优闭环，均直接服务于 [spec/PRD.md](../spec/PRD.md) 的 `FR-01～FR-10` 与 `AC-01～AC-06`，无空转抽象层。
  2. **存在 4 处与现有代码真实契约不一致或跨容器边界未闭合的 P1 风险**：经逐行核对 `ToolAssembler`、`context_runtime/pipeline.py`、`deploy/compose/sandbox.yaml`、`tools/sandbox/shared.py`、`promptops/reader.py`、`tools/errors.py` 及 `runtime/store.py`，若按当前方案与 `CODE_DESIGN.md` 字面直接编码，将在多步 `continuation_token` 续跑、跨 Compose 栈挂载 `/skills`、多产物超 `800 KiB` 采集以及构造 `ActionableToolRejected` 时触发运行时异常或重复建设。
- **放行条件与待决负责人**：无需推翻重做架构设计；由实施负责人在进入 `T1～T4` 编码前或对应切片内按本文 **§2（F-01～F-04）** 修正契约细节（若需先同步修订设计文档可由主编排者调用 `my-create-design` 定点更新），并通过本文列出的对应单测与集成验证后即可闭环交付。核心业务范围无冲突，仅 **F-05** 的环境变量去留可供负责人（`andy`）按需拍板。

---

## 2. 关键发现与分级修正要求

### F-01｜[P1 · 重要] 运行中 `load_skill` 解锁工具与 `ToolAssembler` 前缀保序、`continuation_token` 及 `plugins` 门禁存在三处契约断层

- **类型**：已证实的代码契约冲突（核验自真实运行代码）
- **定位证据**：
  - 方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) §2.3.3（第 199–201 行）、[CODE_DESIGN.md](../design/CODE_DESIGN.md) §2
  - 代码：[assembler.py](../../../apps/agent/src/compass_agent/tools/assembler.py#L134-L160) 与第 303–361 行、[pipeline.py](../../../apps/agent/src/compass_agent/context_runtime/pipeline.py#L262-L311)、[profiles.py](../../../apps/agent/src/compass_agent/context_runtime/profiles.py#L205-L216)
- **触发条件与失败路径**：
  1. **插入中部破坏前缀顺序并被 `continuation_token` 丢弃**：`assembler.py:136` 当前将 `entry.name in ctx.skill_recommended` 归入 `_matches_scene_routed`（`channel="scene_routed"`），排在 `prefix_plan` 中部参与计算 `prefix_digest`。当用户在多轮追问（如评测题 `CA-07`）第 2 步由模型调用 `load_skill` 新解锁 `python_analysis` 时，工具被插入 `scene_routed_list` 中部改变工具声明前缀序列；同时 `pipeline.py:297-306` 在持有 `continuation_token` 时仅放行 `previous["tools"]` 或 `channel == "tool_search_activated"`，导致新解锁的 `scene_routed` 工具在下一步直接被 `declared` 过滤丢失。
  2. **`assembly.json` 二次裁剪与 `grants["plugins"]` 误拦截**：`pipeline.py:262` 会按 `profile.tools`（来自 `context_runtime/assembly.json`）对 `draft.tools` 再做一次交集裁剪，若未在 `assembly.json` 各作用域（含 `finance.toolCeiling.base`）和任务配置中登记 `load_skill`，该工具永远无法暴露给模型；此外 `pipeline.py:307-311` 规定 `if not grants.get("plugins") and previous["skills"]: raise ModelError("context_access_changed", 403)`，若受限账号（`plugins=False`）激活内置 Skill 时复用了旧 `previous["skills"]` 槽位，第 2 步续跑将直接报 `403` 中断。
  3. **`/` 指定技能遇轻量场景误入直出流**：`assembler.py:149-160` 的 `should_direct_stream()` 未检查用户是否显式传入了 `skillIds`，若用户选中 `/attribution` 后输入简短追问被路由到 `SC-33/37/39`，会跳过整个工作工具循环。
- **可执行修正动作（必须补齐）**：
  1. 在 `AssemblyInput` 与 `assemble_step()` 中拆分两类技能工具来源：`work` 入口 `/` 预挂载技能的推荐工具走 `prefix_plan` 固定前缀；运行中 `load_skill` 动态新增的工具走独立尾部通道 `channel="skill_activated"`（排在 `prefix_plan` 之后，与 `tool_search_activated` 同级），并在 `pipeline.py:300` 将 `"skill_activated"` 纳入 `activated_names`。
  2. 在 `context_runtime/assembly.json` 同步登记 `load_skill`（`POLICY_DIGEST` 将自动更新）。
  3. 保持内置 Skill 私有激活状态与旧 `previous["skills"]`（受 `grants["plugins"]` 约束）隔离，`grants["plugins"]` 仅管控外部 MCP/Workflow 及未来 `market:` 技能。
  4. 在 `should_direct_stream()` 增加 `and not ctx.has_selected_skills` 守卫。

---

### F-02｜[P1 · 重要] Agent 与 Ganesha NAS 跨 Compose 栈未打通共享卷，且 `800 KiB` 沙箱采集上限与多产物配额冲突

- **类型**：已证实的基础设施与容量边界冲突
- **定位证据**：
  - 方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) §2.2、§2.3.2、§2.3.4；[CODE_DESIGN.md](../design/CODE_DESIGN.md) §1（第 144–150 行）、§4（第 451–456 行）
  - 代码：[sandbox.yaml](../../../deploy/compose/sandbox.yaml#L21-L31)、[ganesha.py](../../../deploy/sandbox/ganesha.py#L26-L46)、[shared.py](../../../apps/agent/src/compass_agent/tools/sandbox/shared.py#L156-L158)
- **触发条件与失败路径**：
  1. **跨容器文件系统隔离**：`sandbox.yaml` 为独立 Compose 项目 `compass-sandbox`，`nas` 容器仅挂载 `nas-data:/data`，`/exports/skills` 位于 `nas` 容器私有根文件系统内。若不在 `compose.yaml`（`agent` 服务）与 `sandbox.yaml`（`nas` 服务）之间挂载同一个外部命名卷或共享宿主机路径，Agent 进程写入 `COMPASS_SKILLS_BUNDLE_ROOT` 的代次文件不会出现在 Ganesha 导出的 `/skills` 中，OpenSandbox `/mnt/skills:ro` 读到空目录。
  2. **Base64 采集信封超限抛错**：`CODE_DESIGN.md` 允许单次 `collector.py` 采集 `chart.png`（`<= 512 KiB`）加 `artifacts/` 下 4 个 `512 KiB` 文件并经 stdout JSON Base64 返回（理论峰值约 `3.4 MiB`），但 `shared.py:157` 硬编码 `if len(raw.encode()) > 800 * 1024: raise ToolRejected("sandbox_collection_failed")`。一旦单步同时生成瀑布图、报告与 CSV 明细且原始总大小超过约 `580 KiB`，整步沙箱执行即被判定失败。
- **可执行修正动作（必须补齐）**：
  1. 在 `deploy/compose/sandbox.yaml` 与 `deploy/compose/compose.yaml` 显式对齐共享卷（例如统一声明外部卷 `compass-skills-bundles`，在 Agent 挂载至 `/var/lib/compass/skills`，在 `nas` 挂载至 `/exports/skills`），并在 `volume_admin.py` 增加启动探针校验。
  2. 在 `collector.py` 增加单次执行产物原始总字节上限校验（建议单步原始合计 `<= 1.2 MiB`，其中 `.md/.csv/.json` 单文件上限收紧至 `256 KiB`，`.png` 保持 `512 KiB`），同时将 `shared.py:157` 与 `client.py` 的 collector stdout 字节上限同步调高至 `2 * 1024 * 1024`（`2 MiB`，对齐 `agent_artifact` 单 Run `2 MiB` 数据库约束）。

---

### F-03｜[P1 · 重要｜减法修正] 自定义 `sourceDeps` 权限复核与驼峰 `AgentArtifact.scope` 属于重复建设且与现有契约分裂

- **类型**：已证实的重复建设与字段命名不一致
- **定位证据**：
  - 方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) §2.1.1（第 95–109 行）、§2.3.4（第 209–210 行）
  - 代码：[store.py](../../../apps/agent/src/compass_agent/runtime/store.py#L1011-L1032)、[runs.py](../../../apps/agent/src/compass_agent/api/runs.py#L431-L455)、[resources.py](../../../apps/agent/src/compass_agent/runtime/resources.py#L92-L96)、[delivery.py](../../../apps/agent/src/compass_agent/context_runtime/delivery.py#L455-L461)
- **触发条件与影响**：
  1. 现有 `GET /v1/analysis/runs/{run_id}/artifacts/{artifact_id}`（`runs.py:446` → `store.artifact`）**已经内置了 `require_run_sources(self, run_id, context)` 实时源数据连接与文档权限复核**，以及 `sha256` 与 `size_bytes` 完整性校验；同时对 `text/csv`、`text/markdown`、`application/json`、`image/png` 四种 MIME 均已开放响应声明。
  2. 现有两处 `AgentArtifact` 写入点（`resources.py` 与 `delivery.py`）均采用 snake_case 键名 `{"owner", "tenant", "workspace", "origin", "source_refs"}`；方案 §2.1.1 另行定义了驼峰键名 `{"ownerUserId", "tenantId", "workspaceId", "sourceDeps"}` 并计划在 BFF 新增回调校验接口，既制造双套权限规则副本，又增加了前后端维护负担。
- **可执行删减方案与收益（建议直接做减法）**：
  - **删除**新增的 BFF→Agent `sourceDeps` 权限回调接口与独立 `sourceDeps` 数据结构，100% 复用现有 `store.artifact` → `require_run_sources` 统一权限防线（天然满足 `AC-03` 撤权返回 `403`）。
  - `AgentArtifact.scope` 保持现有 `{"owner", "tenant", "workspace", "source_refs"}` 键名不变，仅增量追加 `"skill_id"`（如 `"builtin:anomaly_attribution"`）、`"skill_generation"`、`"artifact_role"` 与 `"title"` 四个轻量字段；`runs.py:453` 根据查询参数（如 `disposition=inline` 或预览模式）支持安全预览与原名下载即可。

---

### F-04｜[P1 · 重要] `CODE_DESIGN.md` 三处核心调用签名与现有代码不符，且需防 PromptOps `{{...}}` 模板校验误拦

- **类型**：已证实的代码设计示意偏差
- **定位证据**：
  - 方案：[CODE_DESIGN.md](../design/CODE_DESIGN.md) 第 67–80 行、第 190–330 行、第 384–437 行
  - 代码：[reader.py](../../../apps/agent/src/compass_agent/promptops/reader.py#L53-L92)、[errors.py](../../../apps/agent/src/compass_agent/tools/errors.py#L9-L46)、[catalog.py](../../../apps/agent/src/compass_agent/promptops/catalog.py#L86-L188)、[template.py](../../../apps/agent/src/compass_agent/promptops/template.py#L13-L47)、[final_answer/__init__.py](../../../apps/agent/src/compass_agent/tools/builtin/final_answer/__init__.py#L48-L80)
- **具体偏差与修正要求（实施时必须按真实契约对齐）**：
  1. **`PromptReader.describe` 无 `.manifest` 字段**：`GenerationInfo` 仅含 `(id, policy_version, policy_digest, manifest_digest)`；`SkillBundleSyncer.ensure_materialized` 须改为调用 `PromptReader.published_paths(tx, generation)` 筛选 `skills/` 路径。
  2. **`ActionableToolRejected` 构造器与 `ErrorCategory` 枚举**：`ActionableToolRejected` 仅接收单个 `ActionableToolError(code, category, message, ...)` 实例，且 `category` 仅允许 `"fix_arguments" | "switch_tool" | "clarify_with_user" | "retry_transient" | "permission_denied"`（需替换附录中的 `"invalid_parameters"` → `"fix_arguments"`、`"policy_denied"` → `"permission_denied"`、`"precondition_failed"` → `"switch_tool"`）。
  3. **PromptOps 引用标记与双花括号冲突防护**：在 `promptops/catalog.py` 的 `member_usages()` 中将 `skills/<slug>/*` 注册至 `refs`（标注用途如 `"内置场景技能"`，避免 PromptOps 列表显示 `used=False`）并设 `allowed[path] = set()`；同时在 `SkillPackageValidator` 与 `templates/attribution_report.md` 中禁止使用 `{{...}}` 双花括号占位符（改用 Markdown 标题或 `<占位说明>`），防止 `template.py:validate_template` 将报告模板误判为非法Mustache变量拒绝发布。
  4. **`final_answer` 双协议分支覆盖**：`final_answer/__init__.py:54` 存在 `answerProtocol != 3` 与 `== 3` 两条返回分支，`verify_skill_completion` 须置于 `complete()` 分支合流前，并从 `journal` 持久已确认步骤记录提取工具回执，保证 Worker 重启恢复后不丢失前序步骤证据。

---

### F-05｜[P2 · 建议｜减法与索引优化] 收敛 `COMPASS_SKILL_TENANT_RULES` 双重配置源并调整 ContextOps 复合索引列序

- **定位证据**：[TECH_DESIGN.md](../design/TECH_DESIGN.md) §2.1.1（第 119 行）、§2.2（第 171 行）；[profiles.py](../../../apps/agent/src/compass_agent/context_runtime/profiles.py#L79-L98)
- **分析与建议**：
  1. **租户配置收敛**：系统已有 `COMPASS_CONTEXT_SCOPE_PROFILES`（按 `(tenantId, workspaceId) -> profile` 精确映射租户工作区作用域），配合 `SKILL.md` 的 `allowed_scopes` 已完整覆盖 `PRD` `FR-04` 与 `AC-02`。当前仅 1 个内置 Skill 时，额外引入顶层 `dict[str, list[str]]` 形态的 `COMPASS_SKILL_TENANT_RULES` 既忽略了 `workspace_id` 粒度，又制造第二套租户路由配置；建议延后至存在多租户差异化定制内置 Skill 时再引入（若保留，结构应与 `ScopeRule` 对齐支持 `(tenantId, workspaceId)`）。
  2. **索引列序优化**：[analytics.py](../../../apps/agent/src/compass_agent/context_ops/analytics.py) 默认按 `(tenant_id, workspace_id)` 与 `created_at` 时间窗拉取最近运行摘要；将新增索引 `idx_ctx_summary_tenant_skill` 列序由 `(tenant_id, workspace_id, skill_trigger_mode, created_at)` 调整为 `(tenant_id, workspace_id, created_at, skill_trigger_mode)`，可同时加速默认全量漏斗查询与按触发模式的过滤查询。

---

### F-06｜[P2 · 建议｜验证边界补强] 在实施与评测套件中锁死 3 项高风险集成回归用例

- **定位证据**：[TECH_DESIGN.md](../design/TECH_DESIGN.md) §5 `T1～T6`、[SKILL_SOP_AND_TUNING.md](../design/SKILL_SOP_AND_TUNING.md) §3
- **分析与回传编排者建议**：
  - 当前 `PRD` `AC-01～AC-06` 与 `SKILL_SOP_AND_TUNING.md` 的 12 Case 基准集已覆盖绝大部分业务验收场景，无需额外部署厚重的冗余测试文档；建议在实施阶段（或轻量 `test/TEST_PLAN.md`）显式补齐以下 3 个容易被单模块测试漏掉的跨层回归用例：
    1. **带 `continuation_token` 的动态激活与多产物全链路用例**：第 1 步常规查询 → 第 2 步 `load_skill("anomaly_attribution")` → 第 3 步调用新解锁的 `python_analysis` 同时产出瀑布图 PNG + 报告 MD + 拆解表 CSV（验证 `prefix_digest` 稳定、工具未丢失、采集信封不超限）；
    2. **`grants["plugins"] == False` 受限角色内置 Skill 续跑用例**：验证非插件权限成员在多步归因中不触发 `403 context_access_changed`；
    3. **PromptOps 命名与模板静态门禁正反例用例**：覆盖保留前缀（如 `builtin_foo`）、未启用命名空间（`market:foo`）、越界子路径（`../../shared`）、代码块单花括号 `{k: v}` 放行与双花括号 `{{var}}` 拦截。

---

## 3. 需求与验收追踪核对（PRD → 设计任务 → 验证）

| PRD 需求与验收编号 | 对应方案章节与任务 | 评审结论与附加条件 |
|---|---|---|
| `FR-01`, `FR-02`, `FR-C01`, `BR-01`, `BR-02`, `BR-10` → **AC-01** | `TECH_DESIGN` §2.1.2, §2.3.1, §2.3.2；任务 `T1`, `T2` | 架构合理；落实 **F-02**（跨栈共享卷接线）与 **F-04**（`published_paths` 及 PromptOps `usages` 登记）后可完整闭环 |
| `FR-03`, `FR-04`, `FR-05`, `FR-C02`, `BR-03～05` → **AC-02** | `TECH_DESIGN` §2.1.3, §2.3.3, §2.3.4；任务 `T3`, `T4` | 单工具 `load_skill(skill_id, path?)` 与 `<namespace>:<slug>` 规范清晰；落实 **F-01**（尾部增量通道、`assembly.json` 与 `plugins` 解耦）与 **F-04**（错误枚举对齐）后可闭环 |
| `FR-06`, `FR-07`, `FR-08`, `BR-06`, `BR-07` → **AC-03** | `TECH_DESIGN` §2.3.3, §2.3.4；`SKILL_SOP_AND_TUNING` §1–§2；任务 `T1`, `T3`, `T4` | 五步归因 SOP 与 Kitagawa/LMDI 分解扎实；落实 **F-02**（采集信封上限对齐）与 **F-03**（复用 `store.artifact` + `require_run_sources`）后更精简可靠 |
| `FR-09`, `FR-C03`, `BR-08` → **AC-04, AC-06** | `TECH_DESIGN` §2.1.1, §2.3.5, §4；任务 `T5` | 基于 `REVISION = "0022"` 线性演进 `0023` 迁移合规；建议采纳 **F-05** 索引列序优化 |
| `FR-10`, `BR-09` → **AC-05** | `TECH_DESIGN` §2.3.5；`SKILL_SOP_AND_TUNING` §3–§5；任务 `T6` | 12 Case 梯度与三维 10 项量化指标完备，满足生产代码与评测集零耦合红线 |

---

## 4. 动作清单汇总

| 类别 | 事项 | 处理方式 |
|---|---|---|
| **本次必须补齐（进入/执行实施前）** | **F-01**（尾部 `skill_activated` 保序解锁 + `assembly.json` 登记 + `plugins` 门禁解耦 + `should_direct_stream` 守卫）、**F-02**（`agent` 与 `nas` 跨栈共享卷挂载 + 采集字节上限与 `shared.py` 对齐）、**F-04**（`published_paths`、`ActionableToolError` 合法枚举、PromptOps `usages` 登记、`final_answer` 双协议入口拦截） | 实施 `T1～T4` 时直接按修正契约落地（或先小幅同步更新 `TECH_DESIGN.md` / `CODE_DESIGN.md`） |
| **本次可直接删减（减法收益明确）** | **F-03**：砍掉新造的 BFF→Agent `sourceDeps` 权限回调接口与驼峰 `AgentArtifact.scope` 副本，直接复用现有 `store.artifact` + `require_run_sources` 及 snake_case `scope` 键 | 在 `T4` 中直接按简化路径实施 |
| **可延后或按需取舍** | **F-05**：延后 `COMPASS_SKILL_TENANT_RULES`（直接复用 `COMPASS_CONTEXT_SCOPE_PROFILES` + `allowed_scopes`）；调整 `idx_ctx_summary_tenant_skill` 列序 | 交负责人确认或实施 `T3/T5` 时顺手收敛 |
| **保持现状（无需改动）** | PromptOps 单真源存储、Ganesha NFSv4 `Export_Id=900` 只读挂载、单工具 `load_skill(skill_id, path?)`、不设 `sandbox_read_file`、`<namespace>:<slug>` 命名规范、12 Case 三阶段调优框架 | 按现有方案推进 |
