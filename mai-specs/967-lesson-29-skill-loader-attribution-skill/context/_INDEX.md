# 素材索引 — 967

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [lesson_outline.md](./lesson_outline.md) | md | 课程仓库 lessons/v5/formal/lesson_29_skill_loader_attribution_skill/brief/lesson_outline.md | 第 29 课单课大纲与第七篇重排计划冻结原文：三级渐进式加载体系、无脚本经营异动多维归因诊断 Skill、完成度核验与三轮对比调优 | 2026-11-28 | — |
| [lesson_outline_by_page.md](./lesson_outline_by_page.md) | md | 课程仓库 lessons/v5/formal/lesson_29_skill_loader_attribution_skill/brief/lesson_outline_by_page.md | 第 29 课 18 页逐页大纲设计：覆盖渐进式披露、标准无脚本包契约、ToolAssembler 工具解锁联动、五步归因 SOP、Rubric Validator 与 12 个异动评测集 | 2026-11-28 | — |
| [task.md](./task.md) | md | 课程仓库 lessons/v5/formal/lesson_29_skill_loader_attribution_skill/brief/task.md | 第 29 课实战任务、前置依赖与计划交付清单 | 2026-11-28 | — |
| [chapter7_outline_replan.md](./chapter7_outline_replan.md) | md | 课程仓库 course/curriculum/v5/chapter7_outline_replan.md | 第七篇五课总体安排、跨篇复用基线与工程取舍 | 2026-11-28 | — |

## 关键发现

- **既有内置技能雏形与局限**：`prompts/shared/execution.json` 与 `context_runtime/profiles.py` 目前仅将 3 段短字符串（`metric-check`、`report-outline`、`agentic-search`）按静态阶段全量拼入 `system` 提示词；`compass_agent/skills/` 与 `prompts/shared/skills/` 为空目录，尚未实现多文件包、`load_skill` / `read_skill_reference` 渐进式加载及 PromptOps → NAS → Sandbox 的代次同步。
- **既有 PromptOps 与 Sandbox/NAS 底座**：`promptops/` 已具备完整的随包导入、草稿编辑、`PromptGeneration` 不可变代次发布与整库回滚能力；`deploy/sandbox/ganesha.py` 已运行 NFSv4 服务导出 16 个私有 `/slots/slotNNN` 工作卷，可扩展独立只读 `/skills` 导出供 OpenSandbox 容器挂载。
- **既有前端 `/` 命令与产物底座**：`apps/web/src/components/analysis-composer.tsx` 已实现 `/goal` 斜杠命令菜单与 `AnalysisToolSelectionBadges` 标签栏；`AgentArtifact` 表已支持 `image/png`、`text/csv`、`application/json`、`text/markdown` 四种媒体类型，但 `collector.py` 与前端轮次卡片目前仅打通单张 `chart.png` 与单一交付附件，需升级为面向 Skill 的多产物采集、血缘记录与统一卡片展现。
- **2026-11-28 需求范围校准（课程负责人确认）**：第 29 课不实现 Web「插件 → Skill」页面；聚焦 ① 内置 Skill 三级渐进式加载与 Sandbox/NAS 更新发布机制优化（简单、可靠、高效、经济），② 首个核心场景 Skill 定义、按场景路由与租户归属细分加载、输入框 `/` 手动指定、AI 自发 `load_skill` 及生成产物持久化与前端展现，③ 场景最佳实践深度拆解、至少 10 个 Case（定为 12 个）可量化评测集、系统调优流程与 ContextOps Skill 自定义观测体系。

## 开放问题

- 已全部按课程负责人 2026-11-28 范围指令收敛并归入 PRD 与技术方案。
