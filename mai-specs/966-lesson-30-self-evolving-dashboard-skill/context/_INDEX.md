# 素材索引 — 966

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [lesson_outline.md](./lesson_outline.md) | md | 课程仓库 lessons/v5/formal/lesson_30_self_evolving_dashboard_skill/brief/lesson_outline.md | 第 30 课单课大纲与第七篇重排计划冻结原文：沙箱确定性脚本协同、DashboardSpec 看板报告资产引擎、受控文件自进化与跨轮次零重犯评测 | 2026-11-28 | — |
| [lesson_outline_by_page.md](./lesson_outline_by_page.md) | md | 课程仓库 lessons/v5/formal/lesson_30_self_evolving_dashboard_skill/brief/lesson_outline_by_page.md | 第 30 课 19 页逐页大纲设计：覆盖 DashboardSpec 契约、build/validate 双核心脚本、L0 内核层与 L1 工作区 learned/ 隔离架构、四步 Evolution Gate 与回滚治理 | 2026-11-28 | — |
| [task.md](./task.md) | md | 课程仓库 lessons/v5/formal/lesson_30_self_evolving_dashboard_skill/brief/task.md | 第 30 课实战任务、前置依赖与计划交付清单 | 2026-11-28 | — |
| [chapter7_outline_replan.md](./chapter7_outline_replan.md) | md | 课程仓库 course/curriculum/v5/chapter7_outline_replan.md | 第七篇五课总体安排、跨篇复用基线与工程取舍 | 2026-11-28 | — |

## 关键发现

- Compass Web 路由目录 apps/web/src/lib/page-catalog.ts 已预留一级导航「看板」（boards/overview、boards/channels、boards/inventory，权限 module.boards）与「报告空间」（reports、reports/reports、reports/charts、reports/data，权限 module.reports），当前均为 placeholder 状态。
- 数据库所有权规范 docs/database-migrations.md 明确规定 agent/main 负责报告与看板业务对象及运行配置，Web 通过 BFF 调用 Agent HTTP 契约并复核当前成员权限。
- Agent 已在第 18 课交付 SandboxBackend（OpenSandbox + NFS）与 ArtifactStore，可扩展只读挂载平台签名校验的 Skill scripts/ 目录。
- 前端已接入 ECharts SVG 按需渲染与设计变量体系，可安全消费声明式 DashboardSpec 绘制 KPI 指标卡与双轴/多维图表。

## 开放问题

- 已发布看板按历史数据快照回看与按新周期重算刷新的默认交互策略留待 PRD 待确认项与技术设计收敛。
- 工作区 learned/ 自进化规则默认采用经门禁自动生效还是待管理员审批生效的风险分级细则留待技术设计确定。
