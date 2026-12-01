# 966: 第 30 课｜DataAgent 场景 Skill（下）：脚本协同、文件自进化与高管看板报告构建

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | andy |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent, apps/web, contracts |

## 一句话描述

点亮 Web「看板」与「报告空间」，搭建声明式 DashboardSpec 看板报告资产引擎，升级 Skill 运行时支持沙箱只读挂载 scripts/ 硬校验与工作区 learned/ 受控文件自进化，交付「高管经营看板与深度复盘报告构建 Skill」。

## 背景

在多图表高管经营看板与深度复盘报告生成场景下，纯文本 Skill 常出现分项加总与总卡矛盾、量纲悬殊指标共用单纵轴、正文数字失配，且人工纠正过的团队指标配方与图表规范在新会话中重复遗忘；若放任模型直接改写核心 SKILL.md 或脚本又会引发指令腐化与多租户污染。需要构建声明式看板与报告资产平台，将沙箱确定性组装/校验脚本（scripts/）与内核只读保护、工作区增量经验层（learned/）双层隔离的自进化机制结合，实现高可靠资产沉淀与跨会话零重犯。

## 关键决策

- 采用 `standard` 规格推进 SDD 流程，以 [产品需求规格（PRD）](spec/PRD.md) 作为本课功能范围与验收标准（AC-01～AC-06）的唯一有效维护源。
- 看板与报告采用结构化声明式 `DashboardSpec` JSON 配合受控 ECharts SVG 组件渲染，归属 `agent/main` 持久化；Skill 自进化采用“L0 只读内核层 + L1 工作区 `learned/` 数据库版本化增量层”双层隔离与四步 `Evolution Gate` 异步门禁，严格与第八篇个人长期记忆系统解耦。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 维护源）
- [设计评审报告](review/design_review.md)（生产级预审结论与已确认收敛口径）
- [技术方案](design/TECH_DESIGN.md)（待评审）
