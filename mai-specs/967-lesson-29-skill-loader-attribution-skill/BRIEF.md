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

- **聚焦内置 Skill 纵深治理，排除「插件 → Skill」管理页**：本课不建设 Web `/plugins/skills` 页面或外部第三方 Skill 市场，内置 Skill 源码与在线版本统一复用既有 PromptOps（`prompt_file` / `prompt_version` / `prompt_generation`）单真源发布与快照回滚。
- **不可变代次物化同步（DB → 本地缓存 → NAS 只读导出 → Sandbox `/mnt/skills:ro`）**：按 `PromptGeneration` 代次号与 `manifest_digest` 执行原子 staging + `rename` 物化，通过 NFSv4 只读导出共享给所有 Sandbox 容器，兼顾在途持久 Run 版本隔离、零单次网络传输与多副本幂等并发。
- **四维协同触发与多模态产物闭环**：融合“租户/业务域 `scope_profile` 归属过滤 + 场景路由高置信引导 + 输入框 `/` 命令手动指定预挂载 + 模型自发 `load_skill` / `read_skill_reference`”，并将归因报告（Markdown）、贡献度矩阵（CSV）、诊断图表（PNG）与结构化视图（JSON）统一落盘 `agent_artifact` 并在对话内交互展现。
- **有效规格与方案索引**：以 [产品需求规格（PRD）](spec/PRD.md) 为需求与 AC 唯一有效维护源；工程架构落于 [主技术方案](design/TECH_DESIGN.md) 与 [代码设计附录](design/CODE_DESIGN.md)，商业归因方法论拆解、完整 Skill 资产及 12 Case 评测调优规程落于 [场景 Skill 拆解与评测调优专题方案](design/SKILL_SOP_AND_TUNING.md)。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 维护源）
- [主技术方案](design/TECH_DESIGN.md) ｜ [离线阅读版 HTML](design/TECH_DESIGN.html)
- [供评审代码设计附录](design/CODE_DESIGN.md)
- [场景 Skill 业务拆解、评测集与调优方法论专题方案](design/SKILL_SOP_AND_TUNING.md) ｜ [离线阅读版 HTML](design/SKILL_SOP_AND_TUNING.html)
