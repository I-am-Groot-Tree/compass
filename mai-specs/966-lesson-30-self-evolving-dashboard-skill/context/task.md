# Lesson 30 任务：DataAgent 场景 Skill（下）——脚本协同、文件自进化与高管看板报告构建

## 任务来源

- [单课大纲与重排计划原文](lesson_outline.md)
- [逐页评审稿](lesson_outline_by_page.md)
- [课程负责人确认的第七篇重排计划](../../../../../course/curriculum/v5/chapter7_outline_replan.md)

## 学员前置与课间衔接

学员已在第 18 课实现隔离 Python Sandbox，并在第 29 课完成渐进式 Skill 加载底座与无脚本归因诊断 Skill。本课将 Skill 扩展为“指令 + 沙箱受信任脚本 + 受控文件自进化”的高阶形态，同时搭建 Compass 的 Agentic 看板与报告资产化能力；产出的看板与分析能力还将在第 31 课通过统一 MCP Server 对外赋能。见[第 29 课工作区](../../lesson_29_skill_loader_attribution_skill/README.md)。

## 学习目标

- 能设计“模型负责业务规划与叙事、沙箱受信任脚本负责对齐计算与硬规则校验”的脚本化 Skill 架构。
- 能构建声明式 `DashboardSpec` 契约，打通对话生成、脚本核验到「看板」「报告空间」持久化展示的平台资产链路。
- 能实现内核层只读保护与工作区经验层受控演进的文件自进化闭环（含去重、冲突检查、回归门禁与版本回滚）。

## 待验证的工程问题

- 沙箱校验脚本拦截数值矛盾或图表错配后，返回何种粒度的差异报告能让模型以最少重试轮次完成局部修复？
- 如何区分单次会话的临时特殊要求与值得写入 `learned/` 进化文件的长期工作区规则，防止错误经验污染后续任务？

## Compass 实战：搭建 Agentic 看板资产平台与自进化「高管经营看板与深度复盘报告构建 Skill」

**计划交付**　Compass Agentic 看板与报告资产引擎（点亮 Web「看板」与「报告空间」）、支持 `scripts/` 挂载与文件自进化的高阶 Skill 运行时、「高管经营看板与深度复盘报告构建 Skill」完整包、自进化前后对照评测报告。

- 点亮 Web「看板」与「报告空间」动态资产存储、预览与交互渲染能力。
- 实现 Skill `scripts/` 沙箱只读挂载及 `build_dashboard_bundle.py`、`validate_dashboard_and_report.py` 双核心脚本。
- 实现 `learned/` 文件自进化门禁与差异回滚界面，验证人工纠正沉淀后跨会话新建看板的零重犯表现。

## 下游交付要求

- 深度研究只写入 `research/synthesis.md` 和 `research/reports/`。
- 内容设计只写入 `design/slide_blueprint.md`。
- `outline_refinement_status` 未达到 `approved` 时不得开始深度研究。
- 定稿后下游不得修改 `brief/lesson_outline.md`；发现大纲与证据冲突时记录冲突并请求课程负责人决策。
