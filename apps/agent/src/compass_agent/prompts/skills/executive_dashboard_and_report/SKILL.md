---
name: executive_dashboard_and_report
description: 用于生成可发布、可筛选并可定时更新的经营看板和配套复盘报告，覆盖经营总览、渠道与库存。
---

# 高管经营看板与复盘报告

用实际查询结果制作看板。已激活本技能时，按以下步骤交付看板草稿。

1. 确认要回答的业务问题、指标口径、统计日期与分析维度。优先通过 query_metric 使用已发布的指标，也可通过 database_query 在已授权库查询。为每日增量刷新保留可复算查询，时间序列按日期和业务维度分组，输出 stat_date 和可相加的分子、分母。SQL 使用覆盖持续更新的日期范围，避免固定截止日、分页和会改变总量的 LIMIT。库存余额、去重人数、SKU 排名的绑定须显式使用 kind="snapshot_table"。只选最近事实日的完整明细做截面，销售流量另用 timeseries_cube；多数据集要逐份填写绑定。
2. 调用 run_skill_script，skill_name 用本技能短名，script_name 为 build_dashboard_bundle.py，source_query_ids 传本轮查询返回的 resultId。params_json 是 JSON 对象，填入 title、category（overview、channels、inventory 或 custom）。用户要求最近 N 天时，在 params_json 填默认窗口 default_window_days=N。总额与日均使用同一份按日和维度分组的原子量，各建一张 KPI 卡；总量卡写 reduce="sum"，日均卡写 reduce="avg"。日均分母为筛选后有数据的天数。可按 references/dashboard_patterns.md 配置指标、维度、卡片与比率。
3. 从脚本回执取得 bundle_ref、默认日期窗口和 card_values（逐卡数值），用实际数字撰写复盘，指出变化、局限与可执行的后续动作。调用 validate_dashboard_and_report.py，params_json 传 bundle_ref 和 report_markdown。沿用构建的授权数据。遇到 blocking 时按提示重建或修订，最多两轮。Warning 留给用户在预览时判断。
4. 告知用户草稿已创建，提供回执中的看板标题与预览入口，由用户发布并选择定时更新。只有成功取得 draftId 后才报告生成成功。看板预览是本次交付，发布弹窗支持启用每日更新。用户还要求独立操作时，在校验参数中填入 continue_after_save=true，保存后继续完成其余工作。
5. 用户若明确要求今后在当前工作区复用某条规范，在校验入参的 revision 中提供 file_key、quote（当前用户原句中明确的长期修订）与 content（Markdown 规则或包含主题配置的 JSON 对象文本）。一次性筛选继续留在当前看板。规则只影响相应工作区与技能。
