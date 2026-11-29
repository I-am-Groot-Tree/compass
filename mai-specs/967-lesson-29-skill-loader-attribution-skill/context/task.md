# Lesson 29 任务：DataAgent 场景 Skill（上）——渐进式加载体系与无脚本核心 Skill 落地调优

## 任务来源

- [单课大纲与重排计划原文](lesson_outline.md)
- [逐页评审稿](lesson_outline_by_page.md)
- [课程负责人确认的第七篇重排计划](../../../../../course/curriculum/v5/chapter7_outline_replan.md)

## 学员前置与课间衔接

学员已完成第 22–23 课经营语义与跨源检索、第 27 课动态工具组装与第 28 课插件管理框架。本课构建 Compass 的渐进式 Skill 运行时并打磨首个无脚本核心认知 Skill，第 30 课将在此运行时基础上扩展沙箱脚本协同与文件自进化能力。见[第 28 课工作区](../../lesson_28_custom_plugins_marketplace/README.md)。

## 学习目标

- 能厘清 `Prompt Profile`、`Tool`、`Workflow` 与产品运行时 `Skill` 的职责边界和选型判据。
- 能实现 L1 目录摘要、L2 主干指令挂载与工具联动、L3 子参考按需读取的三级渐进式 Skill 加载机制。
- 能完成无脚本「经营异动多维归因诊断 Skill」的 SOP、参考手册与完成度核验设计，并通过轨迹评测完成多轮调优。

## 待验证的工程问题

- 如何控制 `SKILL.md` 主干指令与 `references/` 子手册的拆分粒度，才能避免模型漏读关键规则或过早读取全部参考文件？
- 无脚本 Skill 的完成度检查应在何时介入、给出怎样的反馈提示，才能提升结论严谨度而不诱发模型编造补充证据？

## Compass 实战：搭建 Skill 运行时并深度调优「经营异动多维归因诊断 Skill」

**计划交付**　Compass 渐进式 Skill 运行时引擎、Web「插件 → Skill」管理视图、生产级「经营异动多维归因诊断 Skill」完整资产包、三轮迭代调优评测报告。

- 实现 `SkillRegistry`、`load_skill` 与 `read_skill_reference` 并点亮 Web「插件 → Skill」管理界面。
- 开发覆盖 GMV、毛利率与退货履约异动的归因诊断 Skill 包。
- 基于 12 个含多因叠加与辛普森悖论的零售评测 Case，完成无 Skill、v1 长指令版与 v2 渐进式分层版的对照调优。

## 下游交付要求

- 深度研究只写入 `research/synthesis.md` 和 `research/reports/`。
- 内容设计只写入 `design/slide_blueprint.md`。
- `outline_refinement_status` 未达到 `approved` 时不得开始深度研究。
- 定稿后下游不得修改 `brief/lesson_outline.md`；发现大纲与证据冲突时记录冲突并请求课程负责人决策。
