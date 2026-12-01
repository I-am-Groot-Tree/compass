我建议把这件事情再往下拆一层。假设 Compass 已经具备指标平台、数据库查询、Python Sandbox、Autonomous Agent Runtime 和定时任务系统，那么本次真正需要建设的，是一套**受控的、可资产化的、由 Agent 驱动的看板生产体系**。

这套体系不能简单理解成一个教 LLM 如何生成 HTML 的 Skill。

它实际上包含五个相互配合的技术模块：

| 模块                 | 核心职责                | 技术属性    |
| ------------------ | ------------------- | ------- |
| Dashboard Skill    | 理解需求、分析规划、组织构建流程    | 概率性智能   |
| Dashboard Scripts  | 编译、组装、计算、校验         | 确定性程序   |
| DashboardSpec      | 定义看板结构、数据绑定、交互行为    | 声明式契约   |
| Dashboard Renderer | 提供标准组件、布局和交互能力      | 确定性渲染   |
| Dashboard Runtime  | 资产持久化、查询、刷新、调度、版本管理 | 确定性基础设施 |

这里最重要的架构原则是：

**让 Agent 决定看板应该表达什么，让平台决定看板能够怎样表达，让脚本保证表达结果符合规范。**

# **一、整体架构：看板 Skill 到底处于什么位置？**

**用户对话**

创建一个全渠道经营看板，每天上午 9 点更新

Autonomous DataAgent

意图理解 · 自主规划 · Skill 激活 · 工具编排

**Dashboard Builder Skill**

**SKILL.md**

构建 SOP

需求澄清、指标选择、数据探索、视图规划、发布策略

**scripts/**

确定性能力

Spec 编译、布局组装、数据校验、图表校验、执行计划生成

**references/**

设计规范

图表选择规则、指标规范、交互规范、质量 Rubric

**assets/**

预设资源

布局模板、组件描述、行业看板配方、Schema

**Dashboard Bundle**

DashboardSpec + DataBindings + RefreshPlan + ValidationReport

**资产管理服务**

保存、发布、版本

**看板渲染引擎**

组件、布局、交互

**看板运行引擎**

查询、刷新、调度

复用已有基础设施：指标平台 · 数据库 · Sandbox · 定时任务 · 权限系统

这里有一个关键的职责边界：Skill 是看板的生产者，不是看板的运行宿主。

Skill 执行结束之后，即使原始 Agent Run 已经销毁，看板仍然应该能够独立存在、打开、交互、刷新和持续运行。

# **二、带脚本的 Dashboard Skill 应该如何组织？**

我建议采用下面的目录结构。这是针对企业级 DataAgent 的建议实现，不是 Agent Skills 规范强制要求的目录内容。

```
dashboard-builder/
├── SKILL.md
│
├── references/
│   ├── dashboard-design.md
│   ├── chart-selection.md
│   ├── metric-binding.md
│   ├── interaction-rules.md
│   └── quality-rubric.md
│
├── scripts/
│   ├── build_dashboard_bundle.py
│   ├── validate_dashboard.py
│   └── compile_refresh_plan.py
│
└── assets/
    ├── schemas/
    │   ├── dashboard-spec.schema.json
    │   └── dashboard-intent.schema.json
    │
    ├── templates/
    │   ├── executive-overview.json
    │   ├── channel-performance.json
    │   ├── inventory-health.json
    │   └── deep-analysis.json
    │
    └── component-catalog.json
```

这四类资源分别解决不同的问题。

| 资源         | 解决的问题       | 示例                  |
| ---------- | ----------- | ------------------- |
| SKILL.md   | 怎么做         | 先理解业务，再探索数据，再规划看板   |
| references | 做成什么样才正确    | 什么数据适合什么图表          |
| scripts    | 哪些工作必须确定性完成 | 数值加总、Schema 校验、布局编译 |
| assets     | 有哪些可复用的预设资源 | 模板、Schema、组件描述      |

如果结合第30课的文件自进化机制，还可以增加一个由平台投影的工作区级 `learned/` 目录，用于保存经过审核的行业配方、用户偏好和历史纠错经验，而不允许 Agent 直接修改上述核心脚本。

# **三、SKILL.md：看板构建的 SOP 应该是什么？**

我不建议把这个 Skill 写成一个严格串行的、必须机械执行八个步骤的 Workflow。

因为构建看板本身存在大量不确定性。例如，用户可能已经指定了所有指标，也可能只提出了一个模糊的经营目标；可能需要创建新的指标，也可能直接复用已有分析结果。

因此，更合理的是采用 **阶段式 SOP + 局部确定性 Workflow + 阶段质量门禁**。

## **3.1 八阶段 SOP**

1. **需求理解与任务建模**

   确定业务目标、目标用户、看板主题、时间范围、分析粒度、更新频率。

   判断是新建看板、修改已有看板，还是将当前分析晋升为长期看板。

   产出：DashboardBrief
2. **数据与指标探索**

   检索指标平台，识别可用指标、维度、计算口径；必要时探索数据库 Schema、执行受控 SQL。

   如果发现指标缺失，调用指标建设 Skill，提出候选指标或申请创建。

   产出：MetricBindings + DatasetCandidates
3. **分析与视图规划**

   确定需要回答哪些业务问题，选择看板模板、KPI、趋势图、维度拆解、明细表及交互方式。

   产出：DashboardIntent
4. **数据查询与样本验证**

   执行指标查询或 SQL，获得真实数据样本，验证数据是否支持预期的图表和分析方式。

   数据不满足要求时，允许回退到指标探索或视图规划阶段。

   产出：AuthorizedInput + EvidenceRefs
5. **确定性看板构建**

   调用 `build_dashboard_bundle.py`，将布局意图、数据绑定、组件参数编译为标准 DashboardSpec。

   产出：DashboardBundle
6. **质量校验与自主修复**

   调用 `validate_dashboard.py`，校验数据、图表、布局、交互和引用关系。

   如果失败，将结构化错误返回 Agent，由 Agent 修改方案后重新构建。

   产出：ValidationReport
7. **预览、交互修改与发布**

   在对话中展示真实的可交互看板预览。用户可以要求增加指标、修改布局、调整图表，或者确认发布。

   产出：Published Dashboard Version
8. **运行计划与持续运营**

   编译数据刷新计划，调用平台资产服务和定时任务系统完成注册。后续支持数据刷新、异常监控和版本迭代。

   产出：RefreshPlan + ScheduleBinding

## **3.2 SKILL.md 的核心内容示例**

```
---
name: dashboard-builder
description: >
  创建、修改、验证和发布可持续运行的企业级数据看板。
  支持将当前分析结果转换为长期看板资产。
---

# Dashboard Builder

## Core Principles

- 优先复用已有认证指标。
- 所有数据必须来自受授权的数据查询结果。
- 只能使用平台注册的可视化组件。
- 不允许直接生成任意 HTML、React 或 JavaScript。
- 不允许未经校验直接发布看板。
- 看板必须能够脱离当前对话独立运行。

## SOP

1. 理解用户的业务目标和使用场景。
2. 检索指标、维度和已有看板资产。
3. 必要时探索数据库或调用指标建设能力。
4. 规划 DashboardIntent 和数据绑定。
5. 执行查询，验证样本数据。
6. 调用 build_dashboard_bundle.py。
7. 调用 validate_dashboard.py。
8. 根据校验结果修复并重新构建。
9. 向用户展示可交互预览。
10. 根据授权发布并配置刷新策略。

## References

- 图表选择：references/chart-selection.md
- 布局规范：references/dashboard-design.md
- 指标绑定：references/metric-binding.md
- 质量标准：references/quality-rubric.md

## Completion Criteria

- DashboardSpec 通过 Schema 校验。
- 所有数据绑定均有效。
- 数值和图表校验通过。
- 看板可以独立渲染。
- 长期看板具备有效的刷新计划。
- 正式发布符合平台权限与审批要求。
```

这里的 SOP 是给模型看的任务协议，不是生产系统的安全边界。

例如，「未经校验不得发布」这句话必须同时由发布服务强制执行，而不能仅依赖 SKILL.md 里的指令。

# **四、脚本到底应该提供哪些确定性？**

这是本课最核心的技术设计。

首先要明确：**不是所有工作都应该外化为脚本。**

业务目标理解、指标选择、分析问题拆解、图表叙事和异常解释，仍然是模型擅长的事情。

脚本应该承载那些具有明确输入输出契约、可以程序化判断正确性的工作。

## **4.1 Agent 与脚本的职责分工**

| 工作      | Agent   | 确定性脚本         |
| ------- | ------- | ------------- |
| 理解业务需求  | 主导      | —             |
| 选择分析指标  | 主导      | 检查指标引用是否合法    |
| 选择图表类型  | 主导      | 校验图表与数据类型是否兼容 |
| 设计信息结构  | 主导      | 编译栅格布局        |
| 查询数据    | 编排查询工具  | 检查数据契约        |
| 计算同比、环比 | 选择计算意图  | 按确定性规则计算      |
| 数值一致性   | 判断业务合理性 | 恒等式、精度、量纲校验   |
| 看板生成    | 生成声明式意图 | 编译标准 Spec     |
| 看板刷新    | 决定刷新需求  | 编译刷新执行计划      |
| 发布      | 发起发布请求  | 生成校验结果，平台强制门禁 |

我建议第一期只保留三个核心脚本，不要过早拆成十几个小脚本。

## **4.2 脚本一：**`build_dashboard_bundle.py`

**定位：看板编译器（Dashboard Compiler）。**

它负责把模型生成的相对高层、具有灵活性的 DashboardIntent，转换成平台能够稳定执行的 DashboardSpec。

**输入：模型生成的意图**

业务主题、指标引用、图表意图、布局偏好、刷新需求

**输入：平台提供的资源**

授权数据引用、组件目录、模板、Schema、设计规范

**Dashboard Compiler**

模板实例化

组件参数标准化

栅格布局计算

数据绑定解析

默认属性填充

交互规则编译

衍生数据计算

稳定 ID 分配

**标准 DashboardBundle**

Spec + Bindings + Dependencies + BuildManifest

例如，模型只需要表达下面这样的意图：

```
{
  "template": "executive-overview",
  "title": "全渠道经营看板",
  "sections": [
    {
      "purpose": "核心经营表现",
      "metrics": ["gmv", "order_count", "gross_margin"],
      "preferredView": "kpi"
    },
    {
      "purpose": "经营趋势",
      "metrics": ["gmv"],
      "dimension": "date",
      "preferredView": "line"
    },
    {
      "purpose": "渠道贡献",
      "metrics": ["gmv"],
      "dimension": "channel",
      "preferredView": "bar"
    }
  ]
}
```

模型不需要手工计算每个卡片的像素位置、CSS、字号、颜色、坐标轴参数。

这些由编译器结合平台组件规范和布局模板确定。

这与传统编译器的思想非常类似：

**LLM 生成高层声明式意图，Compiler 负责将意图转换为合法的运行时产物。**

## **4.3 脚本二：**`validate_dashboard.py`

**定位：看板质量门禁（Dashboard Quality Gate）。**

它至少需要提供六类确定性校验。

| 校验类型      | 具体检查                 |
| --------- | -------------------- |
| Schema 校验 | 必填字段、数据类型、枚举、版本兼容    |
| 引用校验      | 指标、数据集、字段、组件 ID 是否存在 |
| 数值校验      | 加总关系、比率重算、同比环比、精度    |
| 图表校验      | 数据类型、量纲、坐标轴、图表参数     |
| 布局校验      | 栅格越界、组件重叠、最小尺寸       |
| 交互校验      | 筛选字段、联动目标、下钻路径是否有效   |

例如，顶部 KPI 显示 GMV 为 1,280 万元，渠道分布图分别显示 480 万、390 万、260 万和 150 万。

顶部 KPI

# **1,280 万**

渠道 GMV 加总

# **1,280 万**

0万150万300万450万600万线上商城平台电商直营门店经销渠道

**总分项一致性校验通过**

模拟数据；校验前需确认指标可加总、渠道互斥且完整、统计范围一致。

如果校验失败，脚本不能只返回一段模糊的报错文本，而应该返回可供 Agent 自愈的结构化错误。

```
{
  "passed": false,
  "errors": [
    {
      "code": "METRIC_SUM_MISMATCH",
      "severity": "blocking",
      "componentId": "channel_gmv",
      "expected": 12800000,
      "actual": 13500000,
      "possibleCauses": [
        "inconsistent_filter_scope",
        "duplicate_join",
        "metric_definition_mismatch"
      ],
      "suggestedAction": "requery_and_rebuild"
    }
  ]
}
```

Agent 根据错误重新查询、调整绑定或修正视图规划，再次执行构建和校验。

需要注意，脚本能够精确验证已定义的规则，但不能保证所有业务含义都正确。指标口径是否符合真实业务，仍然需要语义平台和必要的人审。

## **4.4 脚本三：**`compile_refresh_plan.py`

**定位：看板运行计划编译器。**

它解决的是一个非常容易被忽略的问题：

Agent 在对话中完成的查询，怎样变成未来可以重复执行的数据任务？

例如，用户今天要求查看上个月的数据，Agent 实际查询的是一个固定日期范围。

但如果用户要求创建一个长期的「上月经营看板」，就不能把这次查询的绝对日期永久写死。

脚本需要把它转换为明确的时间表达式：

```
{
  "timeWindow": {
    "type": "relative",
    "expression": "previous_calendar_month",
    "timezone": "Asia/Shanghai"
  },
  "refresh": {
    "mode": "scheduled",
    "cron": "0 9 * * *",
    "timezone": "Asia/Shanghai"
  },
  "datasets": [
    {
      "id": "ds_overview",
      "queryRef": "query_001"
    },
    {
      "id": "ds_channel",
      "queryRef": "query_002"
    }
  ],
  "publishMode": "atomic_snapshot",
  "onFailure": "keep_last_successful_snapshot"
}
```

脚本负责生成和校验计划，但真正注册定时任务、管理凭据、执行查询和更新资产，应该由平台服务负责，而不是让 Sandbox 脚本直接写生产数据库。

# **五、如何保证 Agent 创建出来的看板不是五花八门的？**

我认为这里应该借鉴 Generative UI 的设计思想，但不要采用完全自由的代码生成模式。

最合适的方案是：

**Constrained Generative Dashboard（受约束的生成式看板）。**

## **5.1 三种看板生成技术路线**

| 路线      | 实现方式                       | 灵活性 | 可控性 | 建议             |
| ------- | -------------------------- | --- | --- | -------------- |
| 自由代码生成  | LLM 直接生成 React / HTML / JS | 极高  | 低   | 临时分析原型         |
| 固定模板填充  | 预先写死看板页面，模型只填数据            | 低   | 极高  | 固定标准报表         |
| 声明式组件编排 | LLM 选择组件、布局、数据绑定           | 高   | 高   | 企业级 Agentic BI |

第三种方式是我最推荐的。

它不是让 Agent 自由开发一个前端应用，也不是把 Agent 限制在几个完全固定的看板模板中。

而是提供一套有限但具有组合能力的可视化原语，让 Agent 在这个空间内自由编排。

## **5.2 建设四层受控可视化能力**

**L4 · Dashboard Templates — 看板模板**

经营总览

渠道分析

库存健康

专题复盘

**L3 · Layout Patterns — 布局模式**

总览式

趋势对比式

主从式

矩阵式

**L2 · Component Registry — 标准组件库**

KPI 卡片

折线图

柱状图

环形图

散点图

数据表

洞察卡片

筛选器

**L1 · Design Tokens & Rendering Primitives**

字体、字号、颜色、间距、栅格、数值格式、图例、Tooltip、加载状态、响应式规范

这四层构成了 Agent 创建看板的设计空间。

### **L1：Design Tokens**

平台统一规定视觉规范，包括主色、状态色、字体、字号、间距、数字格式、图表配色、卡片圆角等。

Agent 不应该随意定义颜色值和 CSS。

### **L2：Component Registry**

平台提供一组具有严格参数契约的标准组件。

例如，柱状图组件的描述可以是：

```
{
  "type": "bar",
  "version": 1,
  "requiredBindings": {
    "category": ["string", "date"],
    "value": ["number"]
  },
  "allowedOptions": [
    "orientation",
    "sort",
    "stack",
    "showLegend",
    "showDataLabel"
  ],
  "minGridSize": {
    "w": 4,
    "h": 3
  },
  "supportedInteractions": [
    "filter",
    "drilldown",
    "tooltip"
  ]
}
```

Agent 只能使用组件声明中支持的能力。

### **L3：Layout Patterns**

使用 12 列栅格系统，提供总览、主从、矩阵、趋势对比等布局模式。

脚本负责计算位置、宽高、避免重叠，并检查组件最小尺寸。

### **L4：Dashboard Templates**

模板是具有业务语义的看板配方，而不仅仅是视觉布局。

例如「经营总览」模板可以预设：

- 顶部为核心经营 KPI。
- 中部为经营趋势和目标达成情况。
- 下部为渠道、区域、商品结构。
- 最后提供异常洞察和明细入口。

Agent 可以替换指标、增删组件、调整分析维度，但仍然在统一的设计系统内运行。

这也是未来 Skill 自进化可以重点沉淀的内容：**进化的是业务看板配方，而不是底层渲染代码。**

# **六、DashboardSpec：看板资产的核心数据结构应该是什么？**

这是整个技术方案中最重要的契约。

一个长期看板绝对不能只是一个 HTML 文件，也不能只是一次查询结果的 JSON。

**它应该是一份能够被平台解释、执行、渲染和持续更新的声明式定义。**

我建议将一个完整的看板资产拆成五类对象：

Dashboard Asset

资产 ID · 所有者 · 租户 · 当前发布版本

**DashboardSpec — 看板长什么样**

布局、组件、过滤器、交互、主题

**DatasetSpec / QuerySpec — 数据从哪里来**

指标引用、查询定义、参数、数据契约

**RefreshPlan — 数据怎样持续更新**

调度策略、任务依赖、失败处理

**DataSnapshot — 当前展示什么数据**

查询结果、数据版本、更新时间

**GovernanceMetadata — 资产怎样被治理**

权限、版本、血缘、校验、发布记录

其中最重要的是将**看板定义、查询定义和实际数据分离**。

## **6.1 DashboardSpec 完整示例**

下面是一个适合 Compass 第30课实现的精简版 Schema 实例。

```
{
  "schemaVersion": "1.0",
  "title": "全渠道经营看板",
  "description": "监控集团全渠道经营表现",
  "template": "executive-overview",
  "theme": "compass-default",

  "layout": {
    "type": "grid",
    "columns": 12
  },

  "filters": [
    {
      "id": "time_range",
      "type": "date_range",
      "default": "previous_calendar_month"
    },
    {
      "id": "channel",
      "type": "multi_select",
      "dimensionRef": "channel"
    }
  ],

  "datasets": [
    {
      "id": "ds_overview",
      "queryRef": "query_overview_v1"
    },
    {
      "id": "ds_channel",
      "queryRef": "query_channel_v1"
    }
  ],

  "components": [
    {
      "id": "kpi_gmv",
      "type": "kpi",
      "version": 1,
      "title": "GMV",
      "layout": {
        "x": 0, "y": 0,
        "w": 4, "h": 2
      },
      "binding": {
        "dataset": "ds_overview",
        "value": "gmv",
        "comparison": "gmv_mom"
      },
      "format": {
        "type": "currency",
        "currency": "CNY",
        "scale": "auto"
      }
    },
    {
      "id": "channel_gmv",
      "type": "bar",
      "version": 1,
      "title": "各渠道 GMV",
      "layout": {
        "x": 0, "y": 2,
        "w": 12, "h": 4
      },
      "binding": {
        "dataset": "ds_channel",
        "category": "channel_name",
        "value": "gmv"
      },
      "options": {
        "orientation": "horizontal",
        "sort": "descending"
      }
    }
  ],

  "interactions": [
    {
      "trigger": {
        "component": "channel_gmv",
        "event": "select"
      },
      "action": {
        "type": "set_filter",
        "filter": "channel",
        "valueField": "channel_id"
      }
    }
  ],

  "refreshPlanRef": "refresh_plan_v1"
}
```

这里有几个重要的设计细节：

- 组件引用数据集，而不是直接内嵌大段 SQL。
- 多个组件可以复用同一个数据集。
- 交互行为也是声明式定义，而不是任意 JavaScript。
- 组件类型和版本必须存在于平台 Component Registry。
- 看板结构版本与数据刷新版本独立管理。
- 真实权限由平台服务维护，不信任模型生成的权限字段。

## **6.2 QuerySpec：数据绑定机制**

数据绑定是看板能否长期运行的关键。

建议至少支持两种查询类型。

**类型 A：语义指标绑定**

Metric Query · 优先使用

指标：GMV、毛利率

维度：渠道、区域

参数：时间、筛选条件

执行：query_metric

口径统一、可治理、可复用

**类型 B：受控 SQL 绑定**

SQL Query · 灵活补充

数据源：授权数据库

查询：版本化参数化 SQL

参数：时间、筛选条件

执行：Readonly Query Runtime

覆盖尚未语义建模的分析需求

例如语义指标查询的持久化定义：

```
{
  "id": "query_channel_v1",
  "type": "metric_query",
  "metrics": [
    {
      "ref": "gmv",
      "version": 3
    }
  ],
  "dimensions": ["channel_id", "channel_name"],
  "parameters": {
    "timeRange": {
      "filterRef": "time_range"
    },
    "channelIds": {
      "filterRef": "channel"
    }
  },
  "outputSchema": [
    {"name": "channel_id", "type": "string"},
    {"name": "channel_name", "type": "string"},
    {"name": "gmv", "type": "decimal"}
  ]
}
```

对于 SQL 查询，则持久化经过验证的参数化 SQL、数据源引用、参数 Schema 和输出 Schema。

这里还涉及一个关键架构取舍：

**长期看板默认保存已验证的查询计划，而不是每次刷新时重新让 LLM 生成 SQL。**

这样可以避免指标漂移、查询结果不稳定和不必要的模型成本。

当指标版本、数据库 Schema 或业务口径发生变化时，再触发兼容性检查，必要时重新激活 Agent 进行修复。

# **七、看板资产应该如何持久化？**

对于 Compass 这样的多租户 SaaS 产品，我建议采用 **PostgreSQL 关系型元数据 + JSONB 声明式定义 + 独立数据结果存储** 的方式。

不需要一开始就建设复杂的资产管理平台。

## **7.1 数据库核心实体设计**

建议的核心数据实体关系示意，省略部分外键、索引与审计字段

| 数据表                      | 存储内容                  |
| ------------------------ | --------------------- |
| `dashboards`             | 看板资产主体、归属、状态、当前发布版本   |
| `dashboard_versions`     | 不可变的 DashboardSpec 版本 |
| `dashboard_queries`      | 指标查询或参数化 SQL 定义       |
| `dashboard_schedules`    | 刷新策略与已有调度系统的关联        |
| `dashboard_snapshots`    | 每次成功刷新生成的数据快照         |
| `dashboard_refresh_runs` | 刷新任务的执行记录             |
| `dashboard_permissions`  | 资产访问、编辑、发布权限          |

其中，权限和调度相关的数据表可以复用 Compass 已有模块，不一定需要单独创建。

## **7.2 必须区分三种版本**

这是非常重要的工程细节。

| 版本类型             | 什么时候变化       | 示例                          |
| ---------------- | ------------ | --------------------------- |
| Spec Version     | 看板结构、组件、交互变化 | v1 → v2                     |
| Query Version    | 指标口径、查询逻辑变化  | query_v3 → query_v4         |
| Snapshot Version | 数据刷新成功       | snapshot_101 → snapshot_102 |

例如，某张看板每天刷新一次数据，不应该每天都产生一个新的 DashboardSpec 版本。

只有当用户增加指标、修改布局、调整查询逻辑时，才产生新的定义版本。

## **7.3 数据结果存在哪里？**

根据数据量分级即可。

| 结果规模    | 推荐存储方式                 |
| ------- | ---------------------- |
| 小型聚合结果  | PostgreSQL JSONB       |
| 高频访问结果  | Redis 缓存 + 持久化快照       |
| 大型明细数据集 | 对象存储中的 Parquet / Arrow |
| 高并发交互分析 | OLAP 或分析数据库            |

看板资产保存的是结果引用和查询定义，而不是把大量业务明细永久塞进 DashboardSpec。

# **八、看板发布之后，运行时到底如何工作？**

这里需要彻底区分三条链路。

## **8.1 构建链路：Agentic Build**

这条链路由 Autonomous Agent 主导。

## **8.2 刷新链路：Deterministic Refresh**

刷新链路需要具备幂等性、失败重试、并发控制、数据质量检查和告警。

尤其需要采用原子快照更新机制：当一张看板有多个关联数据集时，应在全部必要数据集计算成功并通过校验后，再切换当前快照，避免不同卡片展示不同批次的数据。

如果刷新失败，可以继续展示上一次成功的数据，并明确提示数据更新时间和刷新异常。

## **8.3 交互链路：Interactive Query**

这里还要区分三种数据服务模式：

| 模式                    | 机制         | 适用场景        |
| --------------------- | ---------- | ----------- |
| Live Query            | 打开或筛选时实时查询 | 小数据量、实时性要求高 |
| Cached Query          | 查询结果按参数缓存  | 高频重复查询      |
| Materialized Snapshot | 后台定时预计算    | 复杂查询、固定经营看板 |

一张看板可以同时使用这三种模式。

例如，顶部经营 KPI 使用每天预计算的快照，渠道筛选使用缓存查询，订单明细使用实时分页查询。

但不同用户的行级权限可能不同，不能直接共享不受权限约束的结果快照。缓存和快照必须按授权数据范围隔离，访问时还要重新检查当前权限。

# **九、前端 Dashboard Renderer 应该怎么实现？**

前端不需要为 Agent 创建的每一张看板生成新的 React 页面。

只需要开发一个通用的 Dashboard Renderer。

其核心机制就是根据 DashboardSpec 动态实例化组件。

```
const ComponentRegistry = {
  kpi: KpiCard,
  line: LineChart,
  bar: BarChart,
  pie: PieChart,
  table: DataTable,
  insight: InsightCard
};

function DashboardRenderer({ spec }) {
  return (
    <DashboardGrid layout={spec.layout}>
      {spec.components.map(component => {
        const Component =
          ComponentRegistry[component.type];

        if (!Component) {
          return <UnsupportedComponent />;
        }

        return (
          <DashboardCell
            key={component.id}
            layout={component.layout}
          >
            <Component
              spec={component}
              dataBinding={component.binding}
            />
          </DashboardCell>
        );
      })}
    </DashboardGrid>
  );
}
```

以上是简化的机制示意。生产实现还需要数据加载、组件版本兼容、权限校验、错误隔离和交互事件总线。

技术选型上可以考虑：

| 能力        | 推荐方案                         |
| --------- | ---------------------------- |
| 前端框架      | React + TypeScript           |
| 栅格布局      | React Grid Layout 或 CSS Grid |
| 图表引擎      | Apache ECharts               |
| 数据表格      | TanStack Table               |
| 数据请求与缓存   | TanStack Query               |
| Schema 校验 | JSON Schema + Ajv            |
| 后端数据契约    | Python + Pydantic            |
| 资产存储      | PostgreSQL + JSONB           |

这里没有必要重新开发图表引擎。

真正需要自研的是图表引擎之上的 **Component Registry、DashboardSpec 解释器、数据绑定和交互协议**。

# **十、哪些能力应该放在 Skill，哪些必须放在平台？**

这是本课架构设计必须讲清楚的边界。

| 能力           | Skill | 平台 |
| ------------ | ----- | -- |
| 业务需求理解       | ✓     |    |
| 指标与视图规划      | ✓     |    |
| 行业看板配方       | ✓     |    |
| 构建 SOP       | ✓     |    |
| 确定性 Spec 编译  | ✓     |    |
| 看板质量检查       | ✓     | ✓  |
| 权威 Schema 定义 |       | ✓  |
| 组件注册与版本      |       | ✓  |
| 数据查询权限       |       | ✓  |
| 资产持久化        |       | ✓  |
| 发布门禁         |       | ✓  |
| 调度任务注册       |       | ✓  |
| 看板数据刷新       |       | ✓  |
| 前端渲染         |       | ✓  |
| 版本管理与回滚      |       | ✓  |

尤其需要注意：平台必须独立验证 Skill 生成的产物。

不能因为某个 Skill 声称已经通过校验，平台就直接接受它的产物。

权威 Schema、组件注册表和安全规则应由平台维护。Skill 中的 `assets/` 可以保存相应版本的只读副本或引用，用于辅助生成和预校验，但不能成为另一个独立的规范来源。

# **十一、Compass 第30课的最小可行实现方案**

如果从教学和工程投入两个角度考虑，我建议第一期不要追求完整的 BI 编辑器。

只需要实现下面七项新增能力。

**本期实现任务清单**

0/7

**DashboardSpec v1**

定义布局、组件、数据绑定、筛选与交互

**标准可视化组件库**

KPI、折线图、柱状图、环形图、数据表、洞察卡片

**Dashboard Renderer**

根据 Spec 动态渲染可交互看板

**Dashboard Builder Skill**

SOP、设计规范、行业模板、三个确定性脚本

**看板资产服务**

草稿、预览、发布、版本管理、权限

**数据绑定与刷新执行器**

复用指标查询、SQL 查询和已有调度系统

**受控文件自进化**

沉淀看板配方、图表偏好和纠错经验

第一期可以暂时不实现任意拖拽编辑、用户自定义组件代码、跨数据源复杂 Join、完整 OLAP Cube、复杂实时流计算等能力。

这些并不是验证 Agentic Dashboard 技术范式的必要条件。

# **十二、最终的技术方案收敛**

我会将这套方案归纳为六个核心技术机制。

# **01**

**Skill-driven**

智能构建

通过 SOP 指导 Agent 理解需求、自主探索、规划看板。

# **02**

**Compiler-based**

确定性编译

将高层 DashboardIntent 编译为标准 DashboardSpec。

# **03**

**Component-based**

受控生成

基于标准组件、布局模板和设计规范组合看板。

# **04**

**Declarative Spec**

声明式资产

看板定义、查询定义和数据结果解耦，独立持久化。

# **05**

**Deterministic Runtime**

稳定运行

复用查询引擎和调度系统，无需 LLM 即可刷新和交互。

# **06**

**Self-evolving Skill**

持续进化

从用户反馈和构建轨迹中沉淀可复用的业务配方。

我认为，这套方案最值得讲给学员的，并不是三个 Python 脚本具体写了多少行代码，而是背后的工程方法论：

**如何将一个概率性的 Agent，转化为一个能够生产确定性、标准化、可持续运行的企业级业务资产的生产者。**

这个方法论不仅适用于数据看板，同样适用于分析报告、数据监控任务、财务模型、业务 Workflow 等其他复杂产物。

其通用架构公式就是：

\\[ \boxed{ \begin{aligned} \text{Agentic Artifact}={}&\text{Skill SOP}\\\ &+\text{Deterministic Scripts}\\\ &+\text{Declarative Spec}\\\ &+\text{Component Registry}\\\ &+\text{Artifact Runtime} \end{aligned} } \\]

对于 Compass 第30课，我建议以这套公式作为整节课的核心技术主线。

上述方案是基于你描述的 Compass 已有能力做出的架构设计建议，尚未对照实际仓库接口进行验证。其中三个脚本的拆分、数据表设计、12 列栅格及前端技术栈，都是建议选型，可以根据现有代码结构进一步收敛。
