# 第 29 课｜内置场景 Skill 渐进式加载、NAS/Sandbox 同步与评测调优技术方案

> Feature：967 | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | 关联专题：[SKILL_SOP_AND_TUNING.md](SKILL_SOP_AND_TUNING.md) | 代码附录：[CODE_DESIGN.md](CODE_DESIGN.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` | 状态：草案

> Compass 项目规则：[数据所有权与 SQL 迁移管理规范](../../../docs/database-migrations.md)、[Agent 局部规则](../../../apps/agent/AGENTS.md)、[Compass UI 样式规范](../../../docs/ui-style-guide.md)。

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案以 [spec/PRD.md](../spec/PRD.md) 为唯一有效需求与验收标准来源，完整覆盖：
- **内置 Skill 包契约与不可变代次同步**：FR-01、FR-02、FR-C01 → 对应验收 **AC-01、AC-06**；
- **多维归属路由、输入框 `/` 指定、AI 自发 L1–L3 渐进加载与工具联动**：FR-03、FR-04、FR-05、FR-C02 → 对应验收 **AC-02**；
- **「经营异动多维归因诊断 Skill」落地、有界完成度核验与多类型产物持久化展现**：FR-06、FR-07、FR-08、FR-C02 → 对应验收 **AC-03**；
- **ContextOps Skill 自定义观测体系与 12 Case 三维量化调优闭环**：FR-09、FR-10、FR-C03 → 对应验收 **AC-04、AC-05**。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

本方案旨在将 Compass 早期位于 `prompts/shared/execution.json` 的静态短文本技能雏形，升级为一套**简单、可靠、高效、经济**的企业级内置场景 Skill 运行时与调优基础设施：

1. **单一权威源，零重复造轮子（Simple）**：本课明确不开发 Web `/plugins/skills` 页面，也不新增平行技能配置表。内置 Skill 源码统一存于 `apps/agent/src/compass_agent/prompts/skills/<skill_id>/`，直接复用既有 **PromptOps**（`prompt_file` / `prompt_version` / `prompt_generation`）完成随包导入、在线编辑、静态门禁校验、原子代次发布与整库快照回滚。
2. **不可变代次物化与只读挂载（Reliable）**：以不可变的 `PromptGeneration`（`g{generation}_{manifest_digest[:12]}`）作为跨进程、跨容器唯一寻址键，通过临时目录写入 + `fsync` + 原子 `os.replace` 物化至共享技能卷，经 Ganesha NFSv4 只读导出 `/skills` 挂载至 OpenSandbox 的 `/mnt/skills:ro`，天然保障多副本幂等并发、沙箱防篡改与在途持久 Run 版本隔离。
3. **前缀恒定与按需展开（Efficient & Economical）**：L1 轻量目录在 `work` 入口冻结保护 Prefix Cache；L2 主干与 L3 子手册通过 `load_skill` / `read_skill_reference` 工具结果或 `/` 入口预挂载按需展开，同 Run 重复读取自动去重；Sandbox 执行阶段零单次网络文件传输。
4. **硬权限前置与血缘闭环（Governed）**：租户归属、`scope_profile` 与用户 RBAC 权限始终先于场景路由、`/` 手动指定和模型自发调用；所有生成的报告、CSV、图表与 JSON 产物统一落盘既有 `agent_artifact` 表并绑定 `sourceDeps` 实时复核读取权限。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Web["apps/web (Next.js UI + BFF)"]
        Slash["AnalysisComposer<br/>输入框 / 技能菜单 + 技能胶囊"]
        TurnUI["AnalysisRunTurn + SkillArtifactGroup<br/>时间线技能节点 + 多模态产物预览/下载"]
        CoUI["ContextOpsPage<br/>Skill 观测标签页 + 节点渐进加载详情"]
    end

    subgraph Agent["apps/agent (FastAPI + Worker)"]
        POps["PromptOps + SkillPackageValidator<br/>prompts/skills/<id>/* 静态门禁与代次发布"]
        Syncer["SkillBundleSyncer<br/>原子 staging -> generations/g{id}_{digest12}/"]
        Resolver["SkillResolver & Loader<br/>租户/scope 过滤 + 场景引导 + L1/L2/L3 状态机"]
        Tools["内置元工具 & 组装联动<br/>load_skill / read_skill_reference -> ToolAssembler"]
        Check["SkillCompletionCheck<br/>final_answer 前最多 1 次确定性轨迹核验"]
        Art["ArtifactCollector & Delivery<br/>PNG / CSV / MD / JSON -> agent_artifact"]
        CoAPI["ContextOps Analytics<br/>skillAssembly 投影 + /v1/contextops/skills"]
    end

    subgraph Infra["PostgreSQL (agent/main) + Ganesha NAS + OpenSandbox"]
        PG[("agent/main<br/>prompt_generation / agent_run<br/>agent_artifact / context_decision_summary")]
        NAS["Ganesha NFSv4<br/>/slots/slotNNN (RW) + /skills (RO)"]
        SBX["OpenSandbox Python 容器<br/>/workspace (RW) + /mnt/skills:ro (RO)"]
    end

    Slash -->|"GET /skills & POST /runs (skillIds)"| Resolver
    POps --> PG
    POps --> Syncer
    Syncer -->|"RW 物化不可变代次目录"| NAS
    NAS -->|"NFSv4 RO 挂载"| SBX
    Resolver --> Tools
    Tools --> SBX
    SBX --> Art
    Art --> PG
    Art --> TurnUI
    Resolver --> Check
    Resolver --> CoAPI
    CoAPI --> PG
    CoAPI --> CoUI
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1. 内置 Skill 存储与发布通道** | **复用 PromptOps 表族 + `prompts/skills/<id>/` 目录规范**。PromptOps 已具备草稿并发控制、单文件版本、整库快照回滚及 Run 级 `generation` 绑定，零新增管理端与配置表即可闭环。 | 备选：新建独立 `skill_package` / `skill_version` 表。代价：双套发布快照无法原子对齐，增加迁移与维护负担，已排除。 | 已确认（符合最小必要复杂度） | §2.1.1, §2.3.1 |
| **D2. PromptOps 到 NAS / Sandbox 的同步机制** | **基于 `PromptGeneration` 的不可变目录原子物化 + Ganesha NFSv4 `/skills` 只读导出**。发布时物化一次，Worker 启动 Run 时 O(1) 检查 `.ready` 惰性兜底；Sandbox 直接只读挂载 `/mnt/skills:ro`，单次执行网络拷贝为 0。 | 备选：每次 `python_analysis` 通过 `sandbox.files.write_files` HTTP 推送技能文件。代价：每步重复序列化传输、增加延迟与配额消耗，已排除。 | 已确认 | §2.1.2, §2.3.2, [CODE_DESIGN.md](CODE_DESIGN.md#1-不可变代次原子同步器与-nas-只读挂载) |
| **D3. L2/L3 注入位置与 Prefix Cache 保护** | **`/` 显式指定在 `work` 入口拼入首轮受控上下文；运行中 AI 调用 `load_skill` / `read_skill_reference` 通过确定性 Tool Result 返回，不回改首条 `system` 消息**。解锁的推荐工具追加在稳定前缀之后并兼容 `continuation_token`。 | 备选：每次 `load_skill` 重写 `messages[0]` 系统提示词。代价：使整段历史 Prefix Cache 彻底失效，输入成本成倍上升，已排除。 | 已确认 | §2.3.3, [CODE_DESIGN.md](CODE_DESIGN.md#2-多维可见性裁剪与三级渐进式加载核心逻辑) |
| **D4. 多类型产物持久化归属** | **复用既有 `agent_artifact` 表（已支持 PNG/CSV/JSON/Markdown）+ 扩展 Sandbox `collector.py` 受控多文件采集与 `scope` 血缘元数据**。零新业务表即可统一承载四类归因产物并执行实时 `sourceDeps` 权限复核。 | 备选：存入临时内存或 `/workspace/shared` 文件。代价：容器 600s 回收后产物丢失，刷新会话无法回看，已排除。 | 已确认 | §2.1.1, §2.3.4, [CODE_DESIGN.md](CODE_DESIGN.md#4-sandbox-多产物采集与血缘权限复核) |
| **D5. ContextOps Skill 观测存储** | **在 `context_decision_summary` 增加 3 个轻量标量/JSONB 汇总列 + 在 `decisions_json` 保存单步 `skillAssembly` 详情**。支持 `7d/30d` 毫秒级聚合查询漏斗与触发分布，且完全兼容旧历史行（默认空值）。 | 备选：查询时逐行解密 `context_snapshot`。代价：违反 ContextOps 无正文聚合红线且解密开销不可接受，已排除。 | 已确认 | §2.1.1, §2.3.5 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

遵循 [数据所有权与 SQL 迁移规范](../../../docs/database-migrations.md)，本次数据变更全部位于 **`agent/main`**（PostgreSQL 17，唯一迁移源 `apps/agent/migrations/`，工具 Alembic，交付 `apps/agent/db/main/sql/bootstrap.sql` 及 `upgrades/<prev>__0023.sql`；`web/main` 无表结构变更）：

1. **复用表（无结构修改，明确契约语义）**：
   - `prompt_file` / `prompt_version` / `prompt_generation`：存储 `skills/<skill_id>/SKILL.md`、`skills/<skill_id>/references/*.md`、`skills/<skill_id>/templates/*.md`。
   - `agent_artifact`：利用既有 `media_type IN ('image/png','text/csv','application/json','text/markdown')` 存储 Skill 产物；规范化 `scope`（`JSONB`）结构：
     ```json
     {
       "tenantId": "uuid",
       "workspaceId": "uuid",
       "ownerUserId": "uuid",
       "skillId": "anomaly_attribution",
       "skillGeneration": 14,
       "artifactRole": "attribution_report",
       "title": "华东大区净毛利率异动归因诊断报告",
       "sourceDeps": [
         {"kind": "data_connection", "id": "uuid", "revision": 3},
         {"kind": "document_collection", "digest": "sha256"}
       ]
     }
     ```
   - Run 私有持久状态（复用 `save_private` / `read_private`）：
     - `skills/v1/work-entry/{execution_path}`：冻结本轮可见 `eligible_skill_ids`、`l1_catalog_block`、`scene_hint_skill_ids`、`slash_preloaded_skill_ids`。
     - `skills/v1/activated/{execution_path}`：记录 `{"activated": ["anomaly_attribution"], "read_refs": {"anomaly_attribution": ["references/gross_margin_mix_tree.md"]}, "completion_retried": false}`。

2. **增量变更表（`agent/main` → `context_decision_summary`）**：
   - 新增可空/带默认值的轻量观测汇总列（旧数据平滑回填为空数组与 `0`，无需停机或在线脚本回填）：
     - `skill_trigger_mode VARCHAR(24) NOT NULL DEFAULT 'none'`（枚举：`none`、`slash_manual`、`scene_hinted`、`model_auto`）
     - `active_skill_ids JSONB NOT NULL DEFAULT '[]'::jsonb`（当前步处于激活态的 `skill_id` 列表）
     - `skill_tokens INTEGER NOT NULL DEFAULT 0`（当前步 L1 + L2 + L3 技能内容占用的估计 Token 总和）
   - 新增复合查询索引：`idx_ctx_summary_tenant_skill (tenant_id, workspace_id, skill_trigger_mode, created_at)`。
   - **恢复路径**：支持标准 Alembic `downgrade` 移除上述索引与三列，不影响历史运行记录与加密快照。

#### 2.1.2 数据流设计：PromptOps 发布与 NAS / Sandbox 不可变同步链路

```mermaid
sequenceDiagram
    participant Admin as "平台管理员 (PromptOps)"
    participant AgentA as "Agent 副本 A (处理发布)"
    participant DB as "PostgreSQL (agent/main)"
    participant NAS as "共享技能卷 (/var/lib/compass/skills -> Ganesha /skills RO)"
    participant AgentB as "Agent 副本 B (执行 Run)"
    participant SBX as "OpenSandbox 容器 (/mnt/skills:ro)"

    Admin->>AgentA: POST /v1/promptops/publish (含 skills/anomaly_attribution/*)
    AgentA->>AgentA: SkillPackageValidator 校验 Frontmatter、引用闭环、工具存在性与 Token 上限
    AgentA->>DB: 事务提交 PromptGeneration (id=14, manifest_digest="9f2c...")
    AgentA->>NAS: 写入 .staging_g14_<uuid>/anomaly_attribution/* + .ready 并 fsync
    AgentA->>NAS: os.replace 原子重命名为 generations/g14_9f2c8a1b0e3d/
    AgentA-->>Admin: 返回发布回执 (generation=14, synced=true)

    Note over AgentB,SBX: 新 Run 受理固定 generation=14（同时旧在途 Run 仍固定 generation=13）
    AgentB->>NAS: O(1) 检查 generations/g14_9f2c8a1b0e3d/.ready（若极端情况未就绪则幂等补物化）
    AgentB->>SBX: 创建/复用沙箱，挂载 /workspace (RW) + /mnt/skills (NFSv4 RO)
    SBX->>NAS: 只读访问 /mnt/skills/g14_9f2c8a1b0e3d/anomaly_attribution/templates/...
```

#### 2.1.3 接口与工具契约设计

1. **模型可见内置元工具（登记至 `tools/catalog.py`，严格遵守 ACI 扁平契约）**：
   - `load_skill`：
     - 参数：`{"skill_id": {"type": "string", "description": "要激活的内置技能唯一标识，必须取自系统提示词 available_skills 列表（如 anomaly_attribution）。"}}`（`required: ["skill_id"]`，`additionalProperties: false`）。
     - 返回：结构化回执 `{status: "activated" | "already_active", skillId, generation, body, availableReferences: [{path, summary}], unlockedTools: [...], nextAction}`；若不在当前可见池或超单次 Run 激活上限（`2` 个），返回 `ActionableToolError(code="skill_not_available" | "skill_activation_limit")`。
   - `read_skill_reference`：
     - 参数：`{"skill_id": {"type": "string", "description": "已激活的内置技能标识。"}, "path": {"type": "string", "description": "技能包内白名单相对路径，如 references/gross_margin_mix_tree.md 或 templates/attribution_report.md。"}}`（`required: ["skill_id", "path"]`，`additionalProperties: false`）。
     - 返回：首次读取返回 `{status: "loaded", skillId, path, content}`；同 Run 二次重复读取同一 `path` 返回 `{status: "already_loaded_in_run", skillId, path, hint: "该参考文件已在本轮上下文前序步骤加载，请直接复用已有规则"}`；非法路径返回 `ActionableToolError(code="invalid_skill_reference", candidates=[...])`。

2. **前后端 HTTP / DTO 契约变更（通过 `schemas.py` → `pnpm contracts` 自动生成）**：
   - `ToolSelection`（`schemas.py`）新增可选字段：
     `skill_ids: list[str] = Field(default_factory=list, alias="skillIds", max_length=2, json_schema_extra={"uniqueItems": True})`。
   - `GET /v1/analysis/skills`（BFF 路由 `GET /api/web/v1/analysis/skills?tenantId=...&workspaceId=...`）：
     返回当前租户工作区与成员权限下可见的内置 Skill 命令列表 `AvailableSkillList`（每项含 `id`、`title`、`slashCommand`、`summary`、`recommendedTools`），供聊天框 `/` 菜单实时渲染。
   - `GET /v1/contextops/skills`（BFF 路由 `GET /api/web/v1/contextops/skills`）：
     接收 `ContextOpsFilter`（`window`、`actor_id`、`scene_id`、`skill_id`），返回 `ContextSkillsOverview`（总激活数、触发方式分布、四阶转化漏斗、分层 Token 占比、各内置 Skill 耗时/步数/补证率/产物数对比表及异常 Run 摘要列表）。
   - `RunArtifact`（`schemas.py`）扩展可选展示元数据字段：`title: str | None`、`artifact_role: str | None`、`skill_id: str | None`、`skill_title: str | None`（旧历史产物自动为 `None`，保持完全向后兼容）。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `COMPASS_SKILLS_BUNDLE_ROOT` | Agent 物化不可变代次 Skill 包的本地/共享卷根目录（`settings.py` & `compose.yaml`） | 容器环境 `/var/lib/compass/skills`，本地开发默认 `work/skills-bundles` | 进程启动及每次发布同步 |
| `COMPASS_SANDBOX_SKILLS_VOLUME` | OpenSandbox 只读挂载的 Docker NFS 技能卷名（`settings.py` & `volume_admin.py`） | 默认 `compass-skills-ro`；为空或未配置时沙箱跳过挂载 `/mnt/skills`，文本型 L1–L3 仍由 Agent 内存/DB 正常供给 | 沙箱创建时 |
| `COMPASS_SKILL_TENANT_RULES` | 按租户/工作区细化内置 Skill 白名单或禁用的可选 JSON 策略（`settings.py`） | 默认 `{}`（按 `scope_profile` 与成员权限开放内置技能） | Run 启动解析可见池时 |

### 2.3 分模块详细设计

#### 2.3.1 内置 Skill 包解析器与 PromptOps 静态质量门禁（`compass_agent/skills/package.py`）

- **现状与改造**：`promptops/catalog.py` 目前仅做通用 UTF-8 与 `256 KiB` 长度检查。新增 `validate_skill_package_tree(manifest_files)` 嵌入 `promptops/service.py` 的发布前校验与 `bundled()` 扫描：
  1. 扫描所有 `skills/<skill_id>/` 前缀路径，要求每个 `<skill_id>`（匹配 `^[a-z][a-z0-9_]{2,39}$`）必须包含 `SKILL.md`，子目录仅允许 `references/*.md` 与 `templates/*.md`（第 30 课再放行签名 `scripts/*.py`）。
  2. 解析 `SKILL.md` 顶部 YAML Frontmatter 为强类型 `SkillManifest`（使用标准受控解析，禁止任意对象反序列化），核对 `slash_command` 全局唯一且不与 `/goal` 冲突、`allowed_scopes` 均在 `assembly.json` 的 `scopeProfiles` 中定义、`recommended_tools` 均在 `tools/catalog.py` 中存在。
  3. 正则扫描 `SKILL.md` 与子文档内出现的 `references/...` / `templates/...` 路径引用，确认目标文件在同一包内 `100%` 存在且无循环自引用，同时执行三级 Token 上界检查（`ceil(utf8_bytes / 3)` 严格估算中文 Token）。
- **旧快照兼容**：`context_runtime/profiles.py` 中当检测到冻结旧代次不含 `skills/*/SKILL.md` 时，保留原 `execution.json` 读取分支，确保已归档历史会话回放零报错。

#### 2.3.2 不可变代次物化与 Ganesha NAS / Sandbox 只读同步（`compass_agent/skills/bundle_sync.py` & `deploy/sandbox/`）

- **NAS 侧扩展**：
  - 在 `deploy/sandbox/ganesha.py` 中除现有 `/slots/slot000..015`（`RW`）外，新增目录 `/exports/skills`（映射宿主机/共享卷 `skills-bundles`），导出为 NFSv4 伪路径 `/skills`，强制设置 `Access_Type = RO; Squash = All_Squash; Anonymous_uid = 1000; Anonymous_gid = 1000;`。
  - 在 `deploy/sandbox/volume_admin.py` 增加创建并核验 `compass-skills-ro` Docker 卷（挂载选项 `nfsvers=4,ro,hard,timeo=50,retrans=2`）。
  - 在 `apps/agent/src/compass_agent/tools/sandbox/client.py` 的 `_create()` 中，若配置了 `skills_volume`，向 `volumes` 追加 `Volume(name="skills", pvc=PVC(claimName=self.skills_volume, createIfNotExists=False), mountPath="/mnt/skills", readOnly=True)`。
- **Agent 侧同步与清理**：
  - PromptOps `publish_file` / `publish_all` / `restore_snapshot` 事务提交成功后立即调用 `bundle_sync.materialize_generation(engine, generation_id)`；若文件系统暂时抖动，记录告警而不回滚数据库事务，由后续消费该代次的 Worker 在 `freeze_work_entry` 时通过同一幂等函数秒级自愈补齐。
  - 定期维护任务保留最近 `16` 个代次及全部非终态 `AgentRun` 引用的代次目录，自动清理过期孤儿代次目录，磁盘占用恒定在数兆字节以内。

#### 2.3.3 多维加载决策、三级渐进式状态机与工具联动（`compass_agent/skills/runtime.py` & `context_runtime/`）

- **四维决策优先级**：
  1. **硬门禁过滤**：`caller_role == "subagent"` 默认不暴露 `load_skill`（避免子任务重复加载主干 SOP 撑爆子窗口，由父 Agent 拆好具体查询任务下发）；检查租户规则、`scope_profile in manifest.allowed_scopes` 及成员基础读取授权（如 `anomaly_attribution` 要求当前工作区至少具备已启用语义目录或有效只读数据连接）。
  2. **工作入口冻结（`freeze_skill_entry`）**：在 `identify -> work` 转换时一次性计算可见列表，构造极简 `<available_skills>` XML/Markdown 目录块（每项仅含 `id`、`title`、`summary`、`when_to_use`）；若 `scene_id` 命中 `manifest.auto_hint_scenes` 且非简单直出场景，附加单行路由建议；若 `RunConstraints.toolSelection.skillIds` 含合法技能 ID，直接标记为 `slash_manual` 预激活，将其 `SKILL.md` 正文作为首条受控技能上下文消息注入，并将其 `recommended_tools` 写入 `frozen.skill_recommended`。
  3. **运行中动态激活与 Prefix Cache 兼容**：
     - 当模型在工作步自主调用 `load_skill` 时，`execute_load_skill` 将目标 `skill_id` 写入 `skills/v1/activated/{path}`。
     - 在 `context_runtime/tool_assembly.py` 的 `assemble()` 中，读取 `activated` 技能对应的全部 `recommended_tools` 传入 `AssemblyInput.skill_recommended`，经 `assemble_step` 硬权限交集与 `32` 槽位预算核验后暴露。
     - 在 `context_runtime/pipeline.py` 的 `continuation_token` 分支（第 297–306 行）中，将 `skill_recommended_activated` 渠道新解锁的工具与既有 `tool_search_activated` 一并纳入合法增量工具集合，避免触发 `context_access_changed` 误拒绝，同时保持前序消息前缀 100% 字节不变。
  4. **有界完成度检查（`SkillCompletionCheck`）**：在 `tools/builtin/final_answer` 提交前钩子中，若当前 Run 存在已激活 Skill 且声明了 `completion_checks`，纯代码毫秒级扫描本轮已确认的 `ExecutionReceipt` 集合（核验是否存在语义/SQL 口径取值回执、是否存在多维拆解或 `python_analysis` 回执或权限拒绝 witness、是否存在 `search_documents` 回执）。若缺失且 `completion_retried == False` 且剩余步数 `> 1`，置 `completion_retried = True` 并返回结构化缺失清单供模型补查一轮；否则直接放行。

#### 2.3.4 多模态 Skill 产物采集、持久化与前端交互展现

- **Sandbox 与交付侧扩展**：
  - 扩展 `deploy/sandbox/runner.py`：在命名空间注入 `artifacts_dir = str(root / "artifacts")` 与只读 `skill_dir`（指向 `/mnt/skills/g{gen}_{digest12}/{skill_id}`），保留原有 `chart_path` 100% 兼容。
  - 扩展 `deploy/sandbox/collector.py`：除读取兼容 `chart.png` 外，用 `O_NOFOLLOW` 安全扫描 `artifacts/` 下最多 `4` 个常规文件（校验扩展名与内容：`.png` 经 `validate_png`、`.csv` / `.md` 校验合法 UTF-8 且 `<= 512 KiB`、`.json` 校验合法无 NaN JSON 且 `<= 512 KiB`），打包进收集信封返回 Agent。
  - 扩展 `tools/artifacts.py` 与 `context_runtime/answer_artifacts.py`：支持注册多文件名、多 MIME 类型产物入库 `agent_artifact`，自动写入当前激活的 `skillId`、`skillGeneration`、`artifactRole` 与本轮已引用的 `sourceDeps`。
  - BFF 产物读取路由核验当前登录会话对工作区的访问权，并回调 Agent 校验 `sourceDeps` 中关联的数据连接/文档包当前仍对该成员有效授权。
- **前端 `AnalysisComposer` 与 `AnalysisRunTurn` 升级**：
  - `apps/web/src/client/analysis-skill-commands.ts`（新增）：管理 `/` 斜杠命令匹配（同时支持 `/goal` 与动态加载的内置 Skill 列表，支持前缀与中文模糊匹配）与 `skillIds` 约束合并。
  - `apps/web/src/components/analysis-composer.tsx`：升级 `.analysis-command-menu` 支持多候选项键盘上下移动高亮（`activeIndex`），并在 `AnalysisToolSelectionBadges` 同排渲染已选技能胶囊标签。
  - `apps/web/src/components/skill-artifact-group.tsx`（新增，复用于 `AnalysisRunTurn`）：统一展示本轮产出的 PNG（内联卡片 + 放大）、Markdown 归因报告、CSV 贡献度拆解表与 JSON 结构化视图（点击打开增强版 `DeliveryAttachment` 弹窗：WebCrypto SHA-256 完整性校验、Markdown 富排版、CSV/JSON 搜索筛选表格与一键原名下载）。

#### 2.3.5 ContextOps Skill 自定义观测与 12 Case 评测工具链

- **ContextOps 后端与前端**：
  - `context_ops/recorder.py`：从 `receipt["skillAssembly"]` 提取 `skill_trigger_mode`、`active_skill_ids` 与 `skill_tokens` 写入 `ContextDecisionSummary`，完整分层明细保留于 `decisions_json`。
  - `context_ops/analytics.py`：新增 `skills_overview(filters)` 方法，一次聚合 SQL + 内存归并产出触发方式计数、四阶转化漏斗（`l1_exposed_runs` → `l2_activated_runs` → `l3_read_runs` → `rubric_first_pass_runs`）、各内置 Skill 的平均耗时/步数/L1-L3 Token/缓存命中率/产物数，以及包含 `completion_retried` 或异常退出的 Run 列表。
  - `apps/web/src/features/contextops/panels.tsx` & `flow.tsx` & `page.tsx`：新增 `SkillObservabilityPanel`（对应顶层 `skills` 标签页）与节点详情中的 `<SkillAssemblySection />`。
- **12 Case 评测套件（`apps/agent/tests/skill_eval/`）**：
  - 对齐 `tests/tool_eval/` 的工程结构，提供 `dataset.json`（12 个标准 Case）、`harness.py`（支持 `--group v0_none / v1_monolithic / v2_progressive` 三组单变量对照运行）、`metrics.py`（离线确定性重算 E1–E5、P1–P3、C1–C2 共 10 项指标）与 `runner.py`，详见 [SKILL_SOP_AND_TUNING.md](SKILL_SOP_AND_TUNING.md#3-12-个高区分度零售异动评测基准集skill_eval-dataset)。

### 2.4 供评审的代码设计（for review check）

为保持主方案结构紧凑，本次涉及的 5 个核心高风险模块代码骨架、状态不变量与审查要点已完整独立编入同目录 [供评审代码设计附录（CODE_DESIGN.md）](CODE_DESIGN.md)：
1. [模块 1：不可变代次原子同步器与 NAS 只读挂载](CODE_DESIGN.md#1-不可变代次原子同步器与-nas-只读挂载)（`skills/bundle_sync.py`、`deploy/sandbox/ganesha.py`）
2. [模块 2：多维可见性裁剪与三级渐进式加载核心逻辑](CODE_DESIGN.md#2-多维可见性裁剪与三级渐进式加载核心逻辑)（`skills/runtime.py`、`tools/builtin/load_skill/`、`tools/builtin/read_skill_reference/`）
3. [模块 3：有界完成度核验器](CODE_DESIGN.md#3-有界完成度核验器)（`skills/completion.py`）
4. [模块 4：Sandbox 多产物安全采集与血缘权限复核](CODE_DESIGN.md#4-sandbox-多产物采集与血缘权限复核)（`deploy/sandbox/collector.py`、`tools/artifacts.py`）
5. [模块 5：前端 `/` 技能命令菜单与 ContextOps Skill 观测契约](CODE_DESIGN.md#5-前端--技能命令菜单与-contextops-skill-观测契约)（`analysis-skill-commands.ts`、`context_ops/analytics.py`）

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **多 Agent 副本同时物化同一新发布 `PromptGeneration` 产生目录写冲突** | 某个正在读取的请求读到半写文件或抛出 `FileExistsError` | 写入带进程 PID 与随机 UUID 的私有 `.staging_*` 目录，写完 `.ready` 并 `fsync` 后执行原子 `os.replace`；遇到目标已存在且 `.ready` 校验通过时直接清理自身临时目录成功返回 | 多线程/多进程并发物化竞争单元测试 |
| **运行中动态激活 `load_skill` 解锁新工具导致上游模型 `continuation_token` 前缀校验拒绝** | 多轮推理报错 `context_access_changed` 中断 | 保持首条 `system` 消息字节不变，新解锁工具沿用第 28 课 `tool_search` 验证成熟的尾部单调追加与 `pipeline.py` 白名单放行机制 | 含 `continuation_token` 的连续激活回归单测 |
| **完成度核验（`SkillCompletionCheck`）在权限受限或空文档库工作区反复打回模型** | Run 耗尽步数预算失败 | 核验器将“明确的权限拒绝回执”与“文档库空状态回执”均视为已完成该步排查动作，且硬性限制单次 Run 最多触发 `1` 次补证提示 | 受限财务账号（CA-12）与空文档库边界集成测试 |
| **沙箱内恶意或错误脚本通过符号链接将 `/mnt/skills` 或系统文件伪装进 `artifacts/` 导出** | 越权读取容器内非产物文件 | `collector.py` 严格沿用 `os.O_NOFOLLOW`、`stat.S_ISREG` 与 `st_nlink == 1` 硬链接检查，且按扩展名做白名单格式解析 | Sandbox 软硬链接越界采集红队单测 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **存量历史会话与在途持久 Run（旧 `PromptGeneration`）** | 完全兼容。旧代次无 `skills/*/SKILL.md` 时，`profiles.py` 自动走原 `execution.json` 兼容分支；旧 `AgentArtifact` 无 `skillId` 字段时前端按常规附件展示 | 无破坏性变更 | 先执行 `agent/main` 数据库迁移，再滚动更新 Agent 与 Web |
| **ContextOps 历史运行记录** | 完全兼容。`context_decision_summary` 新增三列带默认值（`'none'`、`[]`、`0`），旧记录在节点详情显示“未启用渐进式技能记录” | 无破坏性变更 | 随 `0023` 迁移自动生效 |
| **未启用 Docker Sandbox 的轻量本地开发模式** | 完全兼容。`SkillLoader` 直接从本地代次缓存或 `PromptReader` 加载 L1–L3 文本，报告/CSV/JSON 交付产物由 `answer_artifacts.py` 进程内生成入库 | 仅沙箱专属 Python 绘图工具按既有逻辑隐藏 | 无额外依赖 |

### 数据库迁移交付清单（遵循 `docs/database-migrations.md`）

- **管理单位**：`agent/main`（PostgreSQL 17，Alembic）
- **版本演进**：基于当前 `agent/main` 最新版本（实施前核对 `apps/agent/src/compass_agent/runtime/deployment.py` 的 `REVISION`）新增唯一线性迁移 `0023_skill_observability_summary.py`，仅对 `context_decision_summary` 追加 `skill_trigger_mode`、`active_skill_ids`、`skill_tokens` 与复合索引。
- **SQL 交付物**：运行受管脚本同步重新生成 `apps/agent/db/main/sql/bootstrap.sql`、`apps/agent/db/main/sql/upgrades/*__0023.sql` 与 `manifest.json` 校验值。
- **必做数据库验证**：隔离 PostgreSQL 空库 `bootstrap.sql` 安装、旧版本数据装载后增量升级、重复迁移幂等性、Alembic `downgrade` 演练与生成一致性检查。

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1. 内置 Skill 包规范、PromptOps 门禁与归因资产包入库** | D1, FR-01, FR-06, FR-C01 | 新增 `apps/agent/src/compass_agent/skills/__init__.py`、`package.py`、`prompts/skills/anomaly_attribution/SKILL.md` 及 `references/*.md`（3 份）、`templates/attribution_report.md`；修改 `promptops/catalog.py`、`promptops/service.py`、`context_runtime/profiles.py` | 无 | 通过包静态门禁单测、Token 预算检查与旧代次兼容回放测试（AC-01, AC-03） |
| **T2. 不可变代次原子同步器与 Ganesha NAS / Sandbox 只读挂载** | D2, FR-02 | 新增 `apps/agent/src/compass_agent/skills/bundle_sync.py`；修改 `deploy/sandbox/ganesha.py`、`deploy/sandbox/volume_admin.py`、`deploy/compose/sandbox.yaml`、`deploy/compose/compose.yaml`、`tools/sandbox/client.py`、`settings.py` | T1 | 多副本并发物化幂等测试通过；Sandbox 容器内 `/mnt/skills` 只读可读、写操作返回 `EROFS`、清理 `/workspace` 不受影响（AC-01） |
| **T3. 四维可见性解析、`load_skill` / `read_skill_reference` 与有界完成度检查** | D3, FR-03, FR-04, FR-06 | 新增 `skills/runtime.py`、`skills/completion.py`、`tools/builtin/load_skill/`、`tools/builtin/read_skill_reference/`、`prompts/tools/load_skill.json`、`prompts/tools/read_skill_reference.json`、`api/skills.py`；修改 `tools/catalog.py`、`context_runtime/tool_assembly.py`、`context_runtime/pipeline.py`、`tools/builtin/final_answer/`、`schemas.py`、`main.py` | T1, T2 | `test_tool_catalog.py` 通过；租户/`scope_profile` 过滤、`/` 预挂载、AI 自发加载、路径越界拦截、Prefix Cache 恒定与最多 1 次补证单测全部通过（AC-02, AC-03） |
| **T4. 多模态 Skill 产物采集、血缘落盘与前端 `/` 菜单及产物卡片展现** | D4, FR-05, FR-07, FR-08, FR-C02 | 修改 `deploy/sandbox/runner.py`、`deploy/sandbox/collector.py`、`tools/artifacts.py`、`context_runtime/answer_artifacts.py`；执行 `pnpm contracts`；Web 新增 `src/client/analysis-skill-commands.ts`、`src/components/skill-artifact-group.tsx`、`src/server/http/skills-handler.ts`；修改 `analysis-composer.tsx`、`analysis-run-turn.tsx`、`delivery-attachment.tsx`、`execution-timeline.tsx` | T3 | `/` 菜单筛选选择与胶囊移除流畅；四类归因产物入库 `agent_artifact`、前端预览/下载及撤权 `403` 复核全部通过（AC-02, AC-03） |
| **T5. ContextOps Skill 自定义观测迁移、API 与前端面板** | D5, FR-09, FR-C03 | 新增 Alembic 迁移 `0023_skill_observability_summary.py` 并更新 `db/main/sql/*`；修改 `context_ops/entities.py`、`recorder.py`、`analytics.py`、`api/contextops.py`；Web 修改 `features/contextops/page.tsx`、`panels.tsx`、`flow.tsx`、`client.ts` | T3 | PostgreSQL 空库/升级迁移验证通过；ContextOps「Skill 观测」漏斗、触发分布与单步节点详情端到端验证通过（AC-04, AC-06） |
| **T6. 12 Case 量化评测集（`skill_eval`）与 `v0 / v1 / v2` 三阶段消融调优验收** | FR-10 | 新增 `apps/agent/tests/skill_eval/`（`README.md`、`dataset.json`、`harness.py`、`metrics.py`、`runner.py`、`test_skill_eval_metrics.py`）；运行 `test_showcase_isolation.py` | T3, T4, T5 | 12 Case 评测单测与 `test_showcase_isolation.py` 100% 通过，产出 `v0 / v1 / v2` 三维 10 项指标对比报告（AC-05） |
