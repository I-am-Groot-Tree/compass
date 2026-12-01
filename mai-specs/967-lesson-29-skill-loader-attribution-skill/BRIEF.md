# 967: 第 29 课｜DataAgent 场景 Skill（上）：渐进式加载体系与无脚本核心 Skill 落地调优

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | andy |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent, apps/web, contracts, deploy/sandbox |

## 一句话描述

深化内置 Skill 三级渐进式加载与 PromptOps/NAS/Sandbox 不可变代次同步发布机制，支持场景路由、租户归属、输入框 `/` 指定与 AI 自发挂载，打通多类型归因产物持久化展示、ContextOps 专属观测与 12 Case 三轮量化调优闭环（不含插件-Skill 管理页）。

## 背景

Compass 此前已在 `prompts/shared/execution.json` 与 `context_runtime/profiles.py` 中实现了雏形级内置技能片段静态注入，并具备 PromptOps 代次快照与 OpenSandbox + Ganesha NFS 沙箱底座，但存在四项工程短板：① 技能仅为嵌入 JSON 的短文本，缺少多文件三级渐进式加载（L1 目录、L2 主干、L3 分支参考），复杂 SOP 全量塞入会破坏性价比并稀释注意力；② PromptOps 发布更新与本地缓存、NAS 共享卷及 Sandbox 容器之间缺乏严谨、幂等、零拷贝的代次同步机制；③ 缺少按场景路由、租户/业务域归属、聊天框 `/` 手动指定与 AI 自发 `load_skill` 协同的加载体系，且沙箱与回答层仅限单张 PNG 或单一附件，尚未打通 Skill 多模态归因产物的统一持久化与前端展现；④ 缺少围绕真实商业归因最佳实践深度拆解的场景 Skill 样本、10+ Case 可量化评测集、系统调优流程以及 ContextOps 的 Skill 自定义观测面板。本课聚焦把内置 Skill 机制做深做透（不涉及 Web「插件 → Skill」页面），沉淀一套简单、可靠、高效、经济的内置场景 Skill 工程落地与调优方法论。

## 关键决策

- **聚焦内置 Skill 纵深治理，预留面向插件市场的命名空间规范**：本课不建设 Web `/plugins/skills` 页面或第三方 Skill 市场，内置 Skill 源码与版本复用 PromptOps（`prompt_file` / `prompt_version` / `prompt_generation`）单真源管理；同时确立前向兼容的 `<namespace>:<slug>` 全限定命名体系（内建规范 ID 为 `builtin:<slug>` 并独享裸 `<slug>` 短名直通与一级 `/命令`，预留 `market:` / `tenant:` / `user:` 命名空间与保留前缀门禁，防外部重名遮蔽）。
- **不可变代次物化同步（DB → 本地缓存 → NAS 命名空间分区导出 → Sandbox `/mnt/skills:ro`）**：按命名空间分区目录 `/exports/skills/builtin/g{id}_{digest12}/<slug>/` 执行原子 staging + `rename` 物化，通过 NFSv4 只读导出共享给所有 Sandbox 容器，兼顾在途持久 Run 版本隔离、零单次网络传输、多副本幂等并发及未来市场资产同构扩展。
- **极简单工具三级加载（`load_skill(skill_id, path?)`）与无冗余沙箱读工具边界**：统一由单个只读元工具 `load_skill(skill_id, path?)` 承载 L2 主干激活（省略 `path`）与 L3 子手册按需深读（传入包内相对 `path`），沙箱内脚本直接通过 `/mnt/skills:ro` 只读文件系统访问；不额外引入独立的 `read_skill_reference` 或 `sandbox_read_file` 工具，避免工具槽位膨胀、语义撞车与容器空转唤醒。
- **四维协同触发与多模态产物闭环**：融合“租户/业务域 `scope_profile` 归属过滤 + 场景路由高置信引导 + 输入框 `/` 命令手动指定预挂载 + 模型自发 `load_skill(skill_id, path?)`”，并将归因报告（Markdown）、贡献度矩阵（CSV）、诊断图表（PNG）与结构化视图（JSON）统一落盘 `agent_artifact` 并在对话内交互展现。
- **有效规格与方案索引**：以 [产品需求规格（PRD）](spec/PRD.md) 为需求与 AC 唯一有效维护源；工程架构落于 [主技术方案](design/TECH_DESIGN.md) 与 [代码设计附录](design/CODE_DESIGN.md)，商业归因方法论拆解、完整 Skill 资产及 12 Case 评测调优规程落于 [场景 Skill 拆解与评测调优专题方案](design/SKILL_SOP_AND_TUNING.md)。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 维护源）
- [主技术方案](design/TECH_DESIGN.md) ｜ [离线阅读版 HTML](design/TECH_DESIGN.html)
- [供评审代码设计附录](design/CODE_DESIGN.md)
- [场景 Skill 业务拆解、评测集与调优方法论专题方案](design/SKILL_SOP_AND_TUNING.md) ｜ [离线阅读版 HTML](design/SKILL_SOP_AND_TUNING.html)
- [Skill 归因评测集 `gpt-6.1-sol` 12 题实测报告](design/SKILL_BENCHMARK_REPORT.md) ｜ [数据可视化 HTML](design/SKILL_BENCHMARK_REPORT.html)
- [技术方案评审报告](review/design_review.md) ｜ [代码评审报告](review/code_review.md)
- [实施与验收记录](IMPLEMENTATION.md)
