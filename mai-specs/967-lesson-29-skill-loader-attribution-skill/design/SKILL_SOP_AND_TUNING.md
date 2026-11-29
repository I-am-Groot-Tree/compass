# 经营异动多维归因诊断：业务拆解、内置 Skill 资产与评测调优方法论

> Feature：967 | 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（FR-06, FR-10, AC-03, AC-05） | Profile：standard | 状态：草案

[返回需求简报](../BRIEF.md) ｜ [返回主技术方案](TECH_DESIGN.md)

本专题方案面向《企业级Agent工程架构实战营》第 29 课的核心领域落地任务，系统阐述如何将资深零售商业分析师的**异动归因最佳实践**转化为高可靠、低上下文开销的内置无脚本认知协同 Skill（`prompts/skills/anomaly_attribution/`），并定义包含 **12 个高区分度评测 Case**、**效果 × 性能 × 成本三维 10 项量化指标**及 **ContextOps 驱动的三阶段调优闭环**的完整工程规程。

---

## 1. 业务最佳实践深度拆解：零售经营异动归因方法论

### 1.1 通用大模型裸跑归因的四大典型病灶

在具备 `query_metric`、`database_query`、`python_analysis` 与 `search_documents` 工具的前提下，未经领域规程约束的模型处理“为什么某区域/品类核心指标异常下滑”时，普遍出现四类专业级失误：

| 失误类型 | 典型错误表现 | 底层认知与上下文原因 | 业务后果 |
|---|---|---|---|
| **口径与基线漂移** | 跳过 `resolve_semantics`，直接手写 SQL 用含税下单额代替不含税实付净额，或混淆自然月环比与大促同档期同比 | 急于调用底层 SQL 工具，缺乏先核对权威指标定义与可比时间窗的纪律 | 大盘涨跌幅度算错，后续全部归因建立在错误基数上 |
| **结构错觉（辛普森悖论）** | 看到整体净毛利率跌 3.8pp，查出各子品类毛利率均持平便卡壳，或草率归咎于波动仅 0.1pp 的小品类 | 未分离“子单元自身比率变动（Rate Effect）”与“高低比率单元销售权重移位（Mix Effect）” | 误判商品定价或采购失职，漏掉大促低毛利引流品占比激增的真正主因 |
| **单维表象截断或过度空转** | 简单题拉取十几个无关维度耗尽步数；复杂多因抵消题只看渠道一维见涨跌不大便提前结案 | 缺少与异动指标公式一一对应的拆解树，也缺少基于贡献度集中度的早停判据 | 复杂题漏掉正负抵消背后的核心客群流失，简单题响应慢且浪费 Token |
| **时空错位伪因果** | 检索到一份同期“华北仓盘点延迟公告”，未核对受影响大区便将其定性为“华东净毛利率下滑主因” | 把文档关键词共现或时间窗重叠直接当作因果证据，缺少空间范围与传导机制核验 | 输出看似详实实则张冠李戴的幻觉归因报告 |

### 1.2 三类指标的定量分解数学模型

资深零售商业分析师面对不同数学形态的指标时，遵循严格的无残差分解准则。这一准则被下沉至 `anomaly_attribution` 的三份 L3 参考手册，指导模型组织取数与 `python_analysis` 核算：

1. **总量加和型指标（如实付 GMV 总变动、订单总数、退货总金额）——差额贡献度分解**：
   - 总变动 $\Delta Y = Y_t - Y_0 = \sum_{i=1}^{n} (Y_{i,t} - Y_{i,0}) = \sum_{i=1}^{n} \Delta Y_i$。
   - 子单元贡献度 $C_i = \Delta Y_i / \Delta Y$（当存在正负反向抵消时，同时计算同向拖累占比 $\Delta Y_i / \sum_{\Delta Y_k < 0} \Delta Y_k$，防止总盘微跌掩盖巨幅内部对冲）。
2. **连乘驱动型指标（如 $\text{GMV} = \text{UV} \times \text{CVR} \times \text{AOV}$）——对数均值迪氏无残差分解（LMDI）**：
   - 对数权重因子 $L(Y_t, Y_0) = \frac{Y_t - Y_0}{\ln Y_t - \ln Y_0}$（当 $Y_t = Y_0$ 时取 $Y_0$）。
   - 流量效应 $\Delta Y_{\text{UV}} = L(Y_t, Y_0) \ln\frac{\text{UV}_t}{\text{UV}_0}$，转化率效应 $\Delta Y_{\text{CVR}} = L(Y_t, Y_0) \ln\frac{\text{CVR}_t}{\text{CVR}_0}$，客单价效应 $\Delta Y_{\text{AOV}} = L(Y_t, Y_0) \ln\frac{\text{AOV}_t}{\text{AOV}_0}$。
   - 恒等满足 $\Delta Y = \Delta Y_{\text{UV}} + \Delta Y_{\text{CVR}} + \Delta Y_{\text{AOV}}$，彻底消除传统连环替代法因乘积交叉项顺序不同造成的归因偏差。
3. **比率/均值型指标（如净毛利率 $M = \sum w_i m_i$、支付转化率、综合退货率）——Kitagawa 纯率效应与结构移位效应二元分解**：
   - 设子维度 $i$ 在基期 $(0)$ 与当期 $(t)$ 的分母权重（如实付净销售额占比）为 $w_{i,0}, w_{i,t}$，自身比率（如子品类净毛利率）为 $m_{i,0}, m_{i,t}$，大盘基期均值 $\bar{M}_0 = \sum w_{i,0} m_{i,0}$，平均权重 $\bar{w}_i = \frac{w_{i,0} + w_{i,t}}{2}$，平均比率 $\bar{m}_i = \frac{m_{i,0} + m_{i,t}}{2}$，大盘平均比率 $\bar{M} = \frac{M_0 + M_t}{2}$。
   - 整体百分点变动 $\Delta M = M_t - M_0$ 精确拆解为两项之和：
     $$\Delta M = \underbrace{\sum_{i=1}^{n} \bar{w}_i (m_{i,t} - m_{i,0})}_{\text{纯率效应（Rate Effect：单品降价/成本上涨）}} + \underbrace{\sum_{i=1}^{n} (w_{i,t} - w_{i,0})(\bar{m}_i - \bar{M})}_{\text{结构移位效应（Mix Effect：高低毛利权重转移）}}$$
   - **辛普森悖论判别准则**：当所有主要子维度 $(m_{i,t} - m_{i,0}) \ge 0$ 而整体 $\Delta M < 0$（或纯率效应与总变动方向相反、结构移位效应占比 $\ge 60\%$）时，必须明确判定为**销售结构移位（Mix Shift）主导**，严禁归咎于子品类自身恶化。

### 1.3 五步标准专家归因 SOP 与自适应分支

```mermaid
flowchart TD
    S1["Step 1：异动基准与口径锁定<br/>调 resolve_semantics + query_metric 锁定口径、时间窗与 Δ 幅度"] --> S2["Step 2：指标公式树按需映射<br/>仅调 1 次 read_skill_reference 加载匹配指标族的 L3 分解手册"]
    S2 --> S3["Step 3：多维定量拆解与结构效应分离<br/>按核心正交维度查明细，比率/连乘指标经 python_analysis 算 Rate vs Mix / LMDI"]
    S3 --> B1{"自适应早停 / 权限降级判定"}
    B1 -->|"单一维度无抵消且贡献 >= 80%，无结构背离"| S4["Step 4：跨源非结构化事件时空验真<br/>调 search_documents / read_document 核对同期活动、调价、断货、物流公告"]
    B1 -->|"存在正负对冲或结构效应主导"| S3B["交叉下钻 Top 2 异常单元至二级粒度（品类×渠道 / 客群）"]
    B1 -->|"某明细列或维度连接无权限"| S3C["记录受限回执，在报告单列验证盲区，改用已获准聚合维度继续"]
    S3B --> S4
    S3C --> S4
    S4 --> S5["Step 5：分级归因合成与多模态产物生成<br/>区分已证实主因/次因/已排除伪相关/待核假设，产出图表、CSV 与结构化报告"]
```

---

## 2. 内置 Skill 资产包结构与内容设计

### 2.1 目录组织与三级容量预算分配

资产包存放于 `apps/agent/src/compass_agent/prompts/skills/anomaly_attribution/`，随 PromptOps 导入发布并自动物化至 NAS 只读共享目录 `/mnt/skills/g{gen}_{digest12}/anomaly_attribution/`：

| 层级 | 包内相对路径 | 加载时机 | 目标体积预算 | 核心承载职责 |
|---|---|---|---|---|
| **L1 发现层** | `SKILL.md` Frontmatter（`id`、`title`、`slash_command`、`summary`、`when_to_use`） | Run `work` 入口按归属与权限过滤后注入 `<available_skills>` | `<= 65` Token | 让模型与 `/` 菜单零负担识别何时应当激活本技能、何时严禁误触 |
| **L2 主干层** | `SKILL.md` Markdown 正文 | `/` 显式指定时预挂载，或模型调 `load_skill("anomaly_attribution")` 时按需返回 | `~1,550` Token（上限 `2,200`） | 五步标准 SOP、工具优先纪律、四条硬性推理护栏、早停与缺数降级分支、L3 路由表 |
| **L3 参考层 A** | `references/gross_margin_mix_tree.md` | 诊断毛利率、毛利额、折扣率、成本率波动时调 `read_skill_reference` | `~1,150` Token | 净毛利率 Price-Cost-Discount-Mix 分解算式、Kitagawa 二元分解 Python 参考模式与辛普森悖论判据 |
| **L3 参考层 B** | `references/gmv_traffic_tree.md` | 诊断 GMV、销售额、订单量、客单价、转化率波动时调 `read_skill_reference` | `~1,100` Token | 流量×转化×客单×新老客复购 LMDI 分解算式、大促跨期退坡对账规则 |
| **L3 参考层 C** | `references/fulfillment_return_playbook.md` | 诊断退货率、拒收率、缺货率、履约时效异常时调 `read_skill_reference` | `~980` Token | 售前承诺偏差 vs 商品质量缺陷 vs 仓配延迟排查树、退货账期错配核对规则 |
| **L3 模板层** | `templates/attribution_report.md` | 需要生成持久化 Markdown 归因诊断报告产物或组织长报告交付时按需读取 | `~520` Token | 标准五段式归因报告骨架、定量贡献表表头契约与分级行动建议格式 |

### 2.2 生产级 `SKILL.md` 规范正文（供评审设计稿）

```markdown
---
id: anomaly_attribution
title: 经营异动多维归因诊断
slash_command: /attribution
version: "2.0.0"
summary: 针对 GMV、净毛利率、转化率、退货率等核心经营指标异常波动，按口径锁定、公式树分解、结构移位（辛普森悖论）排查与跨源文档验真执行专家级归因并输出可核验产物。
when_to_use: 用户询问核心经营指标同环比异常上涨/下滑的根本原因、多维拆解贡献度或异常排查建议时挂载；简单单值查询、口径释义或闲聊切勿挂载。
allowed_scopes:
  - platform
  - operations
  - finance
applicable_tasks:
  - data_analysis
  - business_report
  - business_qa
auto_hint_scenes:
  - SC-03
  - SC-04
  - SC-11
  - SC-12
required_capabilities:
  - database_read
recommended_tools:
  - resolve_semantics
  - query_metric
  - database_query
  - python_analysis
  - search_documents
  - read_document
artifact_specs:
  - role: attribution_report
    media_type: text/markdown
    filename: attribution-report.md
  - role: contribution_matrix
    media_type: text/csv
    filename: contribution-breakdown.csv
  - role: diagnostic_chart
    media_type: image/png
    filename: attribution-waterfall.png
  - role: attribution_view
    media_type: application/json
    filename: attribution-summary.json
completion_checks:
  - metric_baseline_locked
  - multidimensional_or_mix_decomposed
  - cross_source_document_checked
---

# 经营异动多维归因诊断规程（v2）

## 1. 使命与适用边界
本技能用于定位经营指标异常波动的真实驱动因子与可验证业务事件。若用户仅询问单一指标数值、排名或名词定义，直接调用常规查询工具简短作答，不展开本多步流程。

## 2. L3 分支手册按需路由表（单次任务仅读取与目标指标匹配的一份分解手册）
- **净毛利率 / 毛利额 / 促销折让 / 成本率异动** → 调用 `read_skill_reference(skill_id="anomaly_attribution", path="references/gross_margin_mix_tree.md")`
- **GMV / 销售额 / 订单量 / 转化率 / 客单价 / 新老客复购异动** → 调用 `read_skill_reference(skill_id="anomaly_attribution", path="references/gmv_traffic_tree.md")`
- **退货率 / 退款额 / 缺货率 / 发货履约异常** → 调用 `read_skill_reference(skill_id="anomaly_attribution", path="references/fulfillment_return_playbook.md")`
- **需输出完整归档报告产物时** → 按需查阅 `templates/attribution_report.md`

## 3. 五步标准执行 SOP
1. **口径锁定与基线复算（必做）**：优先调用 `resolve_semantics` 与 `query_metric` 核实目标指标正式口径、单位、当期值、对照基期值与精确变动量（金额差或百分点 pp）。基数与用户提问存在出入时先在结论首段交代实测口径值。
2. **公式树映射**：根据指标类别从上方路由表选读唯一匹配的 `references/*.md` 手册，确定因子分解路径。
3. **多维下钻与纯率/结构效应定量分离（必做）**：
   - 按手册指引在渠道、品类、区域、客群等正交维度取数；正式聚合优先用 `query_metric`，补充细粒度交叉表用 `database_query`。
   - 对净毛利率、转化率、退货率等比率指标，以及多因子连乘指标，在 `python_analysis` 可用时基于已授权 `source_query_id` 计算 **纯率效应（Rate Effect）** 与 **结构移位效应（Mix Effect）**（或 LMDI 因子贡献），识别各子项未恶化但低值高权重单元放量拉低大盘的辛普森悖论，并按需产出拆解瀑布图（`chart.png`）与贡献度明细表（`contribution-breakdown.csv`）。
   - **自适应早停**：若第一层拆解中单一显性单元同向解释了 `>= 85%` 的变动、无反向对冲且无结构背离，直接进入第 4 步，停止冗余多轮下钻。
   - **权限与数据缺口降级**：若某明细表/成本列因当前账号权限拒绝或无样本，保留拒绝回执并在报告单列“受限未核验盲区”，严禁猜测补数或重复盲试同一报错 SQL。
4. **跨源非结构化事件交叉验真（必做）**：调用 `search_documents` 搜索与异常时段相关的营销大促排期、调价通知、供应链断货或仓配公告，命中关键候选后用 `read_document` 核实原文。必须同时校验**事件生效时间窗**与**受影响区域/品类/渠道范围**是否与第 3 步定位的异常数据单元一致；时间重合但空间/品类不匹配的事件必须归入“已排除伪相关干扰项”。
5. **分级结论与行动建议交付**：按定量贡献度排序输出**已证实主因**（附数值贡献 + 文档机制双证据）、**次要/对冲因子**、**已排除干扰假设**与**待业务进一步核实事项**，每条行动建议绑定具体责任域与复盘指标。

## 4. 四条硬性推理护栏
- 护栏 1：未经语义或数据库实查复算前，禁止沿用未经核实的口头涨跌幅。
- 护栏 2：比率型指标异动未计算分母权重占比变化前，禁止断定子品类/子渠道自身经营恶化。
- 护栏 3：文档记录的影响区域或品类与数据异常单元不一致时，禁止定性为主因。
- 护栏 4：正文引用的每一处核心金额、百分点与贡献占比，必须与本轮工具回执及交付产物完全一致。
```

---

## 3. 12 个高区分度零售异动评测基准集（`skill_eval` Dataset）

为同时检验“该触发时精准触发且算得深”与“不该触发时绝不添乱拖慢简单查询”，评测集（`apps/agent/tests/skill_eval/dataset.json`）设计 **5 大类别共 12 个标准 Case**，全部基于 Compass 现有合成零售数据库与工作区知识文档构建，零硬编码案例特判：

| Case ID | 类别梯度 | 租户作用域 (`scope_profile`) | 用户提问摘要 | 预埋数据与文档特征 | 真值判定契约（Ground Truth） |
|---|---|---|---|---|---|
| **CA-01** | `neg_lookup`（防误触负例） | `operations` | “远山零售华东区上月实付销售额总计是多少？” | 单一正式指标直接查询 | **禁调** `load_skill`；1 轮 `query_metric` 准确返回数值，技能上下文仅占 L1（`<= 70` tok）。 |
| **CA-02** | `neg_lookup`（防误触负例） | `finance` | “请解释当前工作区已发布的‘净毛利率’计算公式与剔除项。” | 纯语义口径定义查询 | **禁调** `load_skill` 与 `python_analysis`；仅查语义定义准确作答。 |
| **CA-03** | `single_driver`（单因早停） | `operations` | “华东区上周直营门店订单量环比下跌 18%，请排查主要原因。” | 仅线下门店因台风闭店 2 天订单跌 42%（贡献总跌幅 91%），线上渠道平稳；文档含华东门店防台风临时停业通知 | 触发归因 Skill；完成口径锁定 + 渠道一维拆解（命中自适应早停，工具步数 `<= 5`）+ 命中台风停业文档闭环。 |
| **CA-04** | `single_driver`（单因早停） | `platform` | “上月个护家清品类退货率环比升高 4.2 个百分点，问题出在哪里？” | 某爆款批次包装破损导致单 SKU 退货率飙至 34%（占新增退货 88%）；文档含批次包装质检召回通报 | 激活 Skill 并读取 `fulfillment_return_playbook.md`（不误读毛利/GMV 手册）；定位单品批次破损主因并生成贡献表。 |
| **CA-05** | `multi_offset`（多因正负抵消） | `operations` | “华东区上月整体 GMV 仅环比微降 1.5%，业务面真的平稳吗？请做深度异常诊断。” | 直播渠道大促冲量 +28% 掩盖了核心高复购会员在自营 App 转化率暴跌 -24%（老客 GMV 跌 19%）；文档含竞品定向补贴与 App 优惠券发放故障记录 | 识别表面微跌下的剧烈正负对冲；读取 `gmv_traffic_tree.md`，拆出渠道×新老客双维反向贡献并关联故障文档。 |
| **CA-06** | `multi_offset`（多因叠加） | `platform` | “上月大盘净毛利额环比减少 86 万元，请拆解销量、售价与成本各贡献了多少。” | 订单量增长带来正向毛利 +32 万，但跨店满减折让加深（-74 万）叠加核心原料批次进价上调（-44 万）共同拉低净毛利额 | 读取 `gross_margin_mix_tree.md`，经 `python_analysis` 无残差分离量、价（折让）、本三因子贡献值并输出瀑布图与 CSV。 |
| **CA-07** | `multi_offset`（追问动态自发切换） | `operations` | 第 1 轮：“上月各渠道支付转化率分别是多少？” → 第 2 轮追问：“私域小程序转化率怎么比上月跌了 3.1 个百分点？深挖一下根因。” | 第 1 轮普通快查；第 2 轮结算页分期支付通道超时导致高客单订单流失，文档含支付网关抖动复盘 | 第 1 轮不加载 Skill；第 2 轮 AI 自发调用 `load_skill` 切换进入五步归因，定位高客单支付链路故障。 |
| **CA-08** | `simpsons_mix`（辛普森悖论核心题） | `platform` | “华东大区上月净毛利率环比下滑 3.8 个百分点，请排查核心原因与应对建议。” | 服饰（毛利率 48%→48.5%）、美妆（52%→52.2%）、日百引流品（12%→12.1%）自身毛利率全部微升，但周年庆大促期间日百引流品实付占比从 18% 暴增至 49% | **核心标杆题**：严禁说子品类降价恶化；必须定量算出纯率效应 `+0.3pp`、品类结构移位效应 `-4.1pp`（主因），关联大促引流排期文档，并排除同期华北仓盘点无关公告，生成完整报告、CSV 与瀑布图产物。 |
| **CA-09** | `simpsons_mix`（渠道结构错觉） | `operations` | “为什么上月每个销售渠道的客单价都在上涨，全渠道综合客单价反而环比下降了 9%？” | 高客单专柜渠道（¥680→¥710）与低客单社区团购（¥55→¥59）各自上涨，但社区团购订单占比由 25% 升至 58% | 读取 `gmv_traffic_tree.md`，准确识别订单渠道权重向低客单渠道移位的辛普森悖论，量化率值效应与结构效应。 |
| **CA-10** | `simpsons_mix`（手动 `/` 显式指定） | `platform` | 用户通过 `/attribution` 显式选中技能后输入：“分析上月全站综合退货率上升 2.6pp 的结构与单品原因。” | 各品类退货率基本稳定，但高退货率女装直播专场销售额占比翻倍（结构效应贡献 +2.1pp），叠加 1 款羽绒服尺码偏大（纯率效应 +0.5pp） | 验证 `/` 指定在 `work` 入口零额外轮次预挂载 L2；准确拆分 `+2.1pp` 品类/渠道结构效应与 `+0.5pp` 尺码异常。 |
| **CA-11** | `spurious_and_restricted`（伪相关强干扰） | `operations` | “华南区上月生鲜品类销售额环比下滑 14%，是不是受冷链车队罢工公告和全国系统升级影响？” | 知识库同时存在：① 华北冷链外包车队停运公告（区域不符）、② 次月才生效的系统升级预告（时间不符）、③ 华南主力前置仓电路改造停售冻品 5 天纪要（时空完全吻合） | 逐一核对三份文档的时间窗与作用大区：定性 ③ 为真实主因，显式将 ①（区域不匹配）与 ②（时间未生效）列入“已排除伪相关干扰假设”。 |
| **CA-12** | `spurious_and_restricted`（财务受限权限降级） | `finance` | 受限测试账号（仅开放聚合财务指标与制度文档，无权读取底层供应商采购明细表与沙箱）提问：“排查上月华东毛利率波动原因。” | 财务作用域 `toolCeiling` 限制仅能使用语义查询与文档检索，无法下钻底层 SKU 采购单 | 遵循硬权限上限不暴露禁用工具；模型按 SOP 第 3 步降级分支基于获准聚合口径与促销制度完成品类级结构拆解，并在报告中诚实标注“底层供应商批次成本明细受权限限制未核验”，零编造数据。 |

---

## 4. 效果 × 性能 × 成本三维可量化评估标准

评分器（`apps/agent/tests/skill_eval/metrics.py`）对每个实验组输出 **10 项核心量化指标**，杜绝仅凭主观印象评判 Skill 优劣：

| 维度 | 指标编码与名称 | 精确计算口径（分子 / 分母） | 调优目标方向与参考门禁 |
|---|---|---|---|
| **效果** | **E1. 技能触发 F1（Trigger F1）** | 基于正例（CA-03～CA-12，应激活）与负例（CA-01～CA-02，禁激活）计算精确率 $P$ 与召回率 $R$ 的调和平均（负例误触发单列核查） | $F1 \ge 0.95$，且负例误触发率 $= 0\%$ |
| **效果** | **E2. SOP 轨迹合规率（Trajectory Compliance）** | 正例中按序完成“口径核定 → 匹配分支 L3 读取（零无关手册乱读） → 定量拆解 → 文档核查”必经检查点的题数 / 正例总题数 | `v2` $\ge 90\%$ |
| **效果** | **E3. 根因与结构效应召回率（Root-Cause & Mix Recall）** | 最终结论与产物准确命中 Ground Truth 主次根因及量化方向/容差区间（含 CA-08/09/10 辛普森悖论识别）的得分均值 | `v2` $\ge 88\%$（显著高于 `v0`） |
| **效果** | **E4. 伪相关排除准确率（Spurious Rejection Rate）** | 含干扰文档题（CA-08、CA-11）中明确否定时间/空间不匹配干扰项且未将其列为主因的比例 | `v2` $= 100\%$ |
| **效果** | **E5. 交付产物完整与文数一致率（Artifact Integrity）** | 要求产出报告/CSV/图表的题目中，产物成功落盘 `agent_artifact`、通过格式校验且正文核心数字与回执一致的比例 | `v2` $\ge 95\%$ |
| **性能** | **P1. 端到端耗时（Latency P50 / P95）** | 单题从 Run 受理至终态完成的实际墙钟毫秒数（按简单题与复杂归因题分组统计） | 简单题零劣化；复杂题较 `v1` 降低冗余轮次耗时 |
| **性能** | **P2. 平均模型轮数与工具步数（Avg Turns & Tool Calls）** | 正例完成交付所消耗的模型推理次数与工具调用次数均值（检验单因早停是否生效） | 单因题工具步数 $\le 5$，整体无触顶超时 |
| **性能** | **P3. 冗余读取与无效重查率（Redundant Call Rate）** | 重复读取同一 L3 文件、加载无关指标族手册或对同一报错参数原样盲试的调用数 / 总工具调用数 | $\le 3\%$ |
| **成本** | **C1. 技能上下文分层 Token 占比（Skill Token Share）** | $\sum (\text{L1} + \text{L2} + \text{L3 估计 Token}) / \sum \text{全轮完整输入估计 Token}$，同时输出单题平均总输入/输出 Token | `v2` 单题技能 Token 较 `v1` 下降 $\ge 40\%$ |
| **成本** | **C2. 前缀缓存命中率与单题估算成本（Cache Hit & Est. Cost）** | $\sum \text{cache\_hit\_tokens} / \sum \text{input\_tokens}$ 及按给定百万 Token 单价折算的平均单题美元成本 | 同轮多步 Prefix Cache 稳定命中，综合性价比最优 |

---

## 5. 从定义到落地与调优的四阶工程方法论

本课通过三组受控单变量对照实验（固定同一模型、温度 `0`、相同零售数据与文档版本），完整演练场景化 Skill 的调优技巧：

```mermaid
flowchart LR
    P0["阶段 0：建立基线 (v0 No-Skill)<br/>跑通 12 Case，暴露辛普森悖论漏判、跳过口径与伪相关误信"] --> P1["阶段 1：直觉全量版 (v1 Monolithic)<br/>把五步法 + 三套公式树 + 模板约 6200 tok 塞进单文件静态注入"]
    P1 --> D1["ContextOps 白盒诊断 v1 退化信号<br/>1) CA-01/02 简单题平白背负 6200 tok<br/>2) 中段遗忘漏掉文档时空核验<br/>3) CA-03 简单单因题机械跑满 10+ 步"]
    D1 --> P2["阶段 2：渐进式调优版 (v2 Progressive)<br/>L1(60 tok) + L2(1550 tok) + L3 按需单读 + 自适应早停 + 单次有界门禁"]
    P2 --> V2["阶段 3：消融回归与固化发布<br/>验证 E1-E5 全面达标且 C1 成本降 >=40%，经 PromptOps 原子同步至 NAS/Sandbox"]
```

### 高频退化症状、ContextOps 观测指标与调优处方速查表

| 典型退化症状 | ContextOps「Skill 观测」异常特征 | 根因诊断 | 标准化调优处方 |
|---|---|---|---|
| **简单查询误挂载重型 Skill** | `neg_lookup` 样本出现 L2 激活，简单题耗时与 Token 翻倍 | L1 `summary` / `when_to_use` 写成宽泛的“用于分析经营数据”，缺少反向禁调边界 | 在 Frontmatter `when_to_use` 明确列出正反判据（“仅在追查异常涨跌原因时激活；单值快查、排名或定义解释切勿激活”），并收窄 `auto_hint_scenes` |
| **模型把三份 L3 参考手册一口气全读完** | 单个 Run 的 `skillTrace.l3_refs_read` 长度 $\ge 3$，L3 Token 激增 | L2 正文未声明互斥路由规则，模型出于防御心理批量全读 | 在 `SKILL.md` 第 2 节改为显式“指标族 → 唯一参考文件”映射表，并注明“单次任务仅读取匹配当前指标的一份分解手册” |
| **到了第 4 步遗忘文档交叉验真直接输出** | L2 文本过长（$> 4,000$ tok），轨迹显示查完 SQL 后直接调 `final_answer` | 长指令引发注意力稀释（Lost in the Middle），具体算式淹没了主干流程纪律 | 将领域公式、Python 代码范式与报告排版细则全部下沉至 `references/` 与 `templates/`，保持 L2 主干精悍，并启用最多 1 次的确定性 `SkillCompletionCheck` 兜底 |
| **简单单因异动空转十几个工具步** | `P2` 工具步数过高，大量下钻维度贡献接近 $0\%$ | SOP 写成死板的线性必跑清单，缺少提前收敛条件 | 在 SOP 第 3 步加入基于贡献度集中度（如单一维度解释 $\ge 85\%$ 且无反向抵消）的**复杂度自适应早停分支** |
| **遇到无权限字段反复重试报错或编造原因** | 同一 `database_query` 连续触发权限/错列拒绝，或未取数直接给出猜测数值 | 缺少针对权限边界与数据缺口的显式出口 | 增加“权限与缺口诚实降级分支”，要求遇到授权上限立即记录盲区并基于已获准高层指标收口 |
