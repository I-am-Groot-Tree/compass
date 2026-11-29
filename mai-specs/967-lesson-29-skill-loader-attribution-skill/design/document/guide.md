## 设计目标

将 Compass 早期位于 `prompts/shared/execution.json` 的扁平短文本技能雏形，升级为基于 PromptOps 不可变代次的内置模块化 Skill 三级渐进式加载底座，打通 Ganesha NAS 只读同步、四维触发、多模态归因产物持久化展现与 ContextOps 专属观测体系（本课不涉及 Web `/plugins/skills` 插件管理页）。

- **三级上下文预算（设计目标）**：L1 单个可见内置 Skill 目录摘要 `<= 70` Token；L2 `SKILL.md` 主干正文 `<= 2,200` Token；单份 L3 参考手册或模板 `<= 2,000` Token。
- **零拷贝代次同步（设计目标）**：单代次内置 Skill 树原子物化延迟 `P95 <= 200 ms`，OpenSandbox 容器经 NFSv4 只读挂载 `/mnt/skills:ro`，单次沙箱执行跨网络重复传输技能文件字节数为 `0`。
- **前缀恒定与有界门禁（设计目标）**：同一工作轮次首条 `system` 消息字节保持 `100%` 恒定以命中 Prefix Cache；单次 Run 最多激活 `2` 个内置 Skill，完成度核验最多触发 `1` 次补证提示。
- **有界产物与权限复核（设计目标）**：单次 Run 最多持久化 `8` 个 Skill 产物（单文件 `<= 512 KiB`，累计 `<= 2 MiB`），每次预览或下载 `100%` 实时复核底层数据源权限。

## 总体架构与设计取舍

整个内置 Skill 基础设施围绕“单一权威源、不可变代次共享、硬权限前置、增量上下文保缓存”展开，全部核心状态收敛在 `agent/main` 与既有共享存储内，不引入冗余配置服务。

```mermaid 内置场景 Skill 端到端技术架构
flowchart TB
    subgraph Web["apps/web (前端交互与 BFF 权限边界)"]
        Slash["AnalysisComposer<br/>输入框 / 技能菜单 + 可移除技能胶囊"]
        TurnUI["AnalysisRunTurn + SkillArtifactGroup<br/>时间线技能事件 + 四类产物预览与下载"]
        CoUI["ContextOpsPage<br/>Skill 观测标签页 + 单步渐进加载详情"]
    end

    subgraph Agent["apps/agent (运行时、同步与观测)"]
        POps["PromptOps + SkillPackageValidator<br/>prompts/skills/* 静态门禁与代次发布"]
        Syncer["SkillBundleSyncer<br/>staging 写入 + fsync + 原子 replace"]
        Resolver["SkillResolver & Loader<br/>租户/scope 过滤 + 场景提示 + L1/L2/L3 状态机"]
        Tools["load_skill / read_skill_reference<br/>联动 ToolAssembler 解锁推荐工具"]
        Check["SkillCompletionCheck<br/>final_answer 前单次确定性轨迹核验"]
        Art["ArtifactCollector & Delivery<br/>PNG / CSV / MD / JSON 血缘封装"]
        CoAPI["ContextOps Analytics<br/>skillAssembly 投影与漏斗聚合"]
    end

    subgraph Infra["agent/main 数据库 + Ganesha NAS + OpenSandbox"]
        PG[("PostgreSQL (agent/main)<br/>prompt_generation / agent_run<br/>agent_artifact / context_decision_summary")]
        NAS["Ganesha NFSv4<br/>/slots/slotNNN (RW) + /skills (RO)"]
        SBX["OpenSandbox 容器<br/>/workspace (RW) + /mnt/skills:ro (RO)"]
    end

    Slash -->|"GET /skills & POST /runs (skillIds)"| Resolver
    POps --> PG
    POps --> Syncer
    Syncer -->|"物化 g{id}_{digest12}"| NAS
    NAS -->|"NFSv4 只读挂载"| SBX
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

关键工程取舍对比如下表所示：

| 架构问题 | 采用方案 | 放弃的复杂或脆弱备选 | 核心收益 |
| --- | --- | --- | --- |
| 内置 Skill 版本与发布源 | 复用 `prompt_file` / `prompt_version` / `prompt_generation`，源码放 `prompts/skills/<id>/` | 新建独立 `skill_package` 数据库表与管理后台 | 零重复 CRUD，天然继承单文件草稿、整库快照回滚与 Run 级 `generation` 绑定 |
| Sandbox 获取内置 Skill 资产 | 按 `PromptGeneration` 原子物化至共享卷，由 Ganesha NFSv4 导出只读 `/skills` 挂载至 `/mnt/skills:ro` | 每次调用 `python_analysis` 通过 HTTP `write_files` 推送技能文件 | 零单次命令网络传输开销，内核级 `RO` 防篡改，在途持久 Run 跨发版 `100%` 隔离 |
| 运行中动态加载 L2/L3 | `/` 显式指定在入口预载；运行中 `load_skill` / `read_skill_reference` 走确定性工具回执 | 每次激活回改 `messages[0]` 系统提示词 | 严守首条系统消息与工具前缀恒定，最大化多步推理 Prefix Cache 命中率 |
| 多模态归因产物持久化 | 复用 `agent_artifact`（PNG/CSV/MD/JSON）+ `scope` JSONB 记录技能与 `sourceDeps` 血缘 | 仅保留沙箱临时文件或会话纯文本 | 容器 600 秒回收后产物永久可查，每次打开实时复核底层连接与文档授权 |

## 数据模型与持久化归属

全部持久化对象归属 `agent/main`（PostgreSQL 17，Alembic 管理）。本次完全复用 PromptOps 表族与 `agent_artifact` 表，仅在 `context_decision_summary` 追加 3 个带默认值的观测汇总列以支撑毫秒级无正文聚合查询。

```mermaid 内置 Skill 关联持久化实体关系图 (agent/main)
erDiagram
    PROMPT_FILE ||--o{ PROMPT_VERSION : "拥有历史版本"
    PROMPT_GENERATION }o--o{ PROMPT_VERSION : "manifest 映射 path->version"
    PROMPT_HEAD ||--o| PROMPT_GENERATION : "指向当前生效代次"
    AGENT_SESSION ||--o{ AGENT_RUN : "包含多次分析运行"
    PROMPT_GENERATION ||--o{ AGENT_RUN : "config_snapshot 固定 generation"
    AGENT_RUN ||--o{ AGENT_STEP : "记录模型与工具步骤"
    AGENT_RUN ||--o{ AGENT_ARTIFACT : "持久化多模态技能产物"
    AGENT_RUN ||--o{ CONTEXT_DECISION_SUMMARY : "按步记录上下文与技能观测摘要"

    PROMPT_GENERATION {
        bigint id PK "不可变发布代次号"
        jsonb manifest "全量资产路径与版本号映射"
        char_64 manifest_digest "清单 SHA-256 摘要"
        bigint snapshot_no UK "可选整库快照号"
    }
    AGENT_ARTIFACT {
        uuid id PK "产物唯一标识"
        uuid run_id FK "所属运行 ID"
        text name "原始文件名如 attribution-report.md"
        varchar_48 media_type "image/png | text/csv | application/json | text/markdown"
        bigint size_bytes "字节长度 (<= 2 MiB)"
        char_64 sha256 "内容校验摘要"
        jsonb scope "含 skillId / skillGeneration / artifactRole / sourceDeps"
        bytea content "不可变二进制内容"
    }
    CONTEXT_DECISION_SUMMARY {
        uuid id PK "单步决策摘要 ID"
        uuid tenant_id "租户 ID"
        uuid workspace_id "工作区 ID"
        uuid run_id FK "所属运行 ID"
        int prompt_generation "绑定的 PromptOps 代次"
        varchar_24 skill_trigger_mode "新增：none | slash_manual | scene_hinted | model_auto"
        jsonb active_skill_ids "新增：当前步激活的内置技能 ID 数组"
        int skill_tokens "新增：当前步 L1+L2+L3 技能估计 Token"
        jsonb decisions_json "含完整 skillAssembly 分层明细"
    }
```

除关系表外，单个持久 Run 在执行期间通过既有 `save_private` / `read_private` 维护两项轻量私有状态（支持 Worker 重启或跨副本接管时精确恢复）：

| 持久私有键 | 写入时机 | 存储内容结构与不变量 |
| --- | --- | --- |
| `skills/v1/work-entry/{path}` | `identify -> work` 入口冻结一次 | `generation`、`eligible_ids`、`excluded`、`l1_catalog_markdown`、`slash_preloaded`、`scene_hinted`；工作轮次内只读不可变 |
| `skills/v1/activated/{path}` | `/` 预挂载或每次 `load_skill` / `read_skill_reference` / 补证后更新 | `activated`（单调增长，上限 `2`）、`read_refs`（按技能记录已读相对路径用于去重）、`completion_retried`（布尔值，单向置 `true`） |

## 代次同步与沙箱只读挂载

内置 Skill 在 PromptOps 发布后，需要在多 Agent 副本与隔离的 OpenSandbox Python 容器间保持强一致、低延迟且不可篡改。方案采用“按不可变代次原子物化 + Ganesha NFSv4 独立只读导出”机制。

```mermaid PromptOps 代次发布至 Ganesha NAS 与 OpenSandbox 同步时序
sequenceDiagram
    participant Admin as "平台管理员 (PromptOps)"
    participant AgentA as "Agent 副本 A"
    participant DB as "PostgreSQL (agent/main)"
    participant Vol as "共享技能卷 (/var/lib/compass/skills)"
    participant NAS as "Ganesha NFSv4 (/skills RO)"
    participant AgentB as "Agent 副本 B (执行 Run)"
    participant SBX as "OpenSandbox (/mnt/skills:ro)"

    Admin->>AgentA: 发布 skills/anomaly_attribution/* 修改
    AgentA->>AgentA: SkillPackageValidator 校验 Frontmatter、引用闭环、工具名与容量上限
    AgentA->>DB: 提交事务生成 PromptGeneration (id=14, digest="9f2c8a1b...")
    AgentA->>Vol: 写入私有临时目录 .staging_g14_<pid>_<uuid> + .ready.json 并 fsync
    AgentA->>Vol: os.replace 原子切换为 generations/g14_9f2c8a1b0e3d/
    Vol-->>NAS: 底层共享目录立即可见（Export_Id=900, Access_Type=RO）

    Note over AgentB,SBX: 新 Run 固定 generation=14；存量在途 Run 继续读 g13 目录
    AgentB->>Vol: O(1) 核验 g14_9f2c8a1b0e3d/.ready.json（缺失时同协议幂等自愈物化）
    AgentB->>SBX: 挂载 /workspace (slot RW) + /mnt/skills (compass-skills-ro RO)
    SBX->>NAS: 只读读取 /mnt/skills/g14_9f2c8a1b0e3d/anomaly_attribution/...
```

`SkillBundleSyncer` 的无锁并发幂等物化与 Ganesha 只读导出设计如下：

{{code:bundle-sync}}

{{code:ganesha-ro}}

## 多维路由与三级渐进加载

内置 Skill 的供给并非无差别全量开放，遵循“租户与业务域归属硬门禁 → 触发通道判定 → L1/L2/L3 按需递进 → `ToolAssembler` 硬权限联动 → 有界完成度检查”五步状态流转。

```mermaid 四维触发与 L1-L3 三级渐进加载决策流
flowchart TD
    Start["Run 进入 work 阶段"] --> Gate["硬门禁裁剪：过滤 subagent 角色、tenant_rules、scope_profile 与缺失基础权限的技能"]
    Gate --> Mode{"检查触发来源"}
    Mode -->|"RunConstraints.skillIds 含合法技能 (/ 手动指定)"| Slash["标记 slash_manual：首轮直接预挂载 L2 SKILL.md 并写入 activated"]
    Mode -->|"意图命中 auto_hint_scenes"| Hint["标记 scene_hinted：注入 L1 目录 + 单行高置信优先挂载提示"]
    Mode -->|"常规分析会话"| Auto["注入精简 L1 目录 (单技能 <= 70 tok)，保持静默待命"]

    Hint --> StepLoop["模型推理循环 (首条 system 消息字节恒定)"]
    Auto --> StepLoop
    Slash --> Unlock["将激活技能的 recommended_tools 汇入 AssemblyInput.skill_recommended<br/>与用户 RBAC 授权池取硬交集后暴露"]
    StepLoop -->|"模型自主调 load_skill"| L2["校验可见池与激活上限 (<=2)，返回 L2 主干正文并持久化 activated"]
    L2 --> Unlock
    Unlock --> L3{"模型按指标分支调 read_skill_reference"}
    L3 -->|"白名单命中且首次读取"| ReadOK["返回对应 references/*.md 或 templates/*.md 正文"]
    L3 -->|"同 Run 重复请求同一路径"| Dedup["返回精简已读指引，避免重复撑大上下文"]
    L3 -->|"路径不在包白名单内"| Reject["返回 ActionableToolError (附合法候选路径)"]

    ReadOK --> Final["模型调用 final_answer 准备收口"]
    Dedup --> Final
    Final --> Check{"SkillCompletionCheck 确定性核验"}
    Check -->|"必检工具回执齐备 / 已补证过 1 次 / 步数触底"| Pass["进入流式回答与多模态产物落盘"]
    Check -->|"首次漏掉口径/多维拆解/文档核查"| RetryOnce["置 completion_retried=true，返回缺项清单驱动定向补查 1 轮"]
    RetryOnce --> StepLoop
```

多维可见性裁剪、L2/L3 执行适配以及最多打回 1 次的确定性完成度检查核心代码如下：

{{code:skill-runtime}}

{{code:completion-check}}

## 多模态产物闭环与斜杠交互

为了支撑场景 Skill 输出可直接交付给业务团队的正式成果，系统在沙箱采集端、产物存储端与前端聊天界面打通四类受控产物（`.md` 归因诊断报告、`.csv` 多维贡献度拆解表、`.png` 因子拆解瀑布图、`.json` 结构化归因视图），并在输入框提供统一的 `/` 斜杠技能选择器。

| 能力环节 | 关键实现约束与安全机制 |
| --- | --- |
| 输入框 `/` 技能选择 | `GET /api/web/v1/analysis/skills` 实时返回当前 `(tenantId, workspaceId)` 获准内置技能；输入 `/` 时与 `/goal` 同菜单展示，支持中英文模糊过滤、方向键选定及输入区上方胶囊移除 |
| 沙箱多产物安全采集 | `collector.py` 在 `O_NOFOLLOW`、`S_ISREG`、`st_nlink == 1` 约束下扫描 `executions/<id>/artifacts/` 最多 `4` 个文件（单文件 `<= 512 KiB`），逐类校验 PNG 块结构、UTF-8 编码与合法 JSON |
| 血缘绑定与实时复核 | 入库 `agent_artifact` 时将 `skillId`、`skillGeneration`、`artifactRole` 与本轮查询/文档 `sourceDeps` 写入 `scope`；BFF 每次打开预览或下载均复核当前成员对 `sourceDeps` 的有效读取授权 |
| 前端产物卡片组展现 | `AnalysisRunTurn` 聚合展示技能来源徽章、内联 PNG 图表及可打开 `Modal` 预览（含浏览器端 WebCrypto SHA-256 完整性校验、Markdown 渲染、表格筛选）与原名下载按钮 |

沙箱多产物受控采集与前端 `/` 斜杠命令匹配核心代码如下：

{{code:artifact-collector}}

{{code:slash-commands}}

## ContextOps 技能观测与实现参考

ContextOps 从“单次运行白盒排障”与“工作区全局效果/成本运营”两个粒度建立内置 Skill 专属观测体系：

1. **单步瀑布流「技能装配与渐进加载」详情区**：在全链路轨迹选中节点后，并列于「工具装配」展示本轮 L1 候选技能与排除原因（`scope_profile` / `tenant_policy` / `permission`）、触发模式、绑定代次与存储读取源（`nas_ro_mount` / `local_gen_cache`）、已读 L3 文件列表、联动解锁工具以及 L1/L2/L3 精确字节与估计 Token 占比。
2. **顶层「Skill 观测」分析页签**：聚合展示时间窗内各内置 Skill 的激活总次数、触发方式占比（`/` 手动指定 vs 场景路由引导 vs AI 自发调用）、**L1 曝光 → L2 激活 → L3 深读 → 一次通过完成度核验**四阶转化漏斗、平均耗时/Token/补证率对比表，并支持一键定位触发补证或异常的 Run 进行回放。

{{code:contextops-skills}}

本次工程涉及的新增与修改文件目录清单如下：

```diff 变更文件清单
  apps/agent/
+   migrations/versions/0023_skill_observability_summary.py          # ContextOps 技能汇总列与索引迁移
!   db/main/sql/bootstrap.sql                                        # [生成] 同步完整初始化 SQL
+   db/main/sql/upgrades/0022__0023.sql                              # [生成] 区间增量升级 SQL
+   src/compass_agent/skills/__init__.py                             # 内置 Skill 运行时包入口
+   src/compass_agent/skills/package.py                              # SKILL.md 解析与发布前静态门禁
+   src/compass_agent/skills/bundle_sync.py                          # PromptGeneration 不可变代次原子物化同步器
+   src/compass_agent/skills/runtime.py                              # 四维可见性裁剪与 L1/L2/L3 状态机
+   src/compass_agent/skills/completion.py                           # final_answer 前单次有界完成度核验
+   src/compass_agent/prompts/skills/anomaly_attribution/SKILL.md    # 经营异动多维归因诊断主干规程 (v2)
+   src/compass_agent/prompts/skills/anomaly_attribution/references/ # 毛利/GMV/退货三份 L3 分解树手册
+   src/compass_agent/prompts/skills/anomaly_attribution/templates/  # 标准归因报告模板
+   src/compass_agent/tools/builtin/load_skill/                      # L2 激活内置元工具与 ACI Schema
+   src/compass_agent/tools/builtin/read_skill_reference/            # L3 白名单参考读取内置元工具
+   src/compass_agent/api/skills.py                                  # 当前作用域可用内置 Skill 查询路由
!   src/compass_agent/promptops/service.py                           # 接入静态门禁与发布后代次物化触发
!   src/compass_agent/context_runtime/tool_assembly.py               # 联动解锁 recommended_tools
!   src/compass_agent/context_runtime/pipeline.py                    # L1 冻结注入、增量前缀兼容与 skillAssembly 回执
!   src/compass_agent/tools/artifacts.py                             # 多类型产物与技能血缘注册
!   src/compass_agent/context_ops/analytics.py                       # 新增 skills_overview 漏斗与指标聚合
+   tests/skill_eval/                                                # 12 Case 量化评测集、评分器与三阶段对照 runner
  deploy/sandbox/
!   ganesha.py                                                       # 新增 Export_Id=900 (/skills) NFSv4 只读导出
!   volume_admin.py                                                  # 供应与校验 compass-skills-ro 卷
!   runner.py                                                        # 注入只读 skill_dir 与 artifacts_dir
!   collector.py                                                     # O_NOFOLLOW 安全采集四类受控产物
  apps/web/
+   src/client/analysis-skill-commands.ts                            # 输入框 / 技能筛选与约束拼装
+   src/components/skill-artifact-group.tsx                          # 多模态技能产物卡片组与预览入口
!   src/components/analysis-composer.tsx                             # 升级 / 多候选菜单与技能胶囊徽章
!   src/components/analysis-run-turn.tsx                             # 接入技能时间线节点与多产物卡片组
!   src/features/contextops/page.tsx                                 # 新增「Skill 观测」页签与节点详情区
```
