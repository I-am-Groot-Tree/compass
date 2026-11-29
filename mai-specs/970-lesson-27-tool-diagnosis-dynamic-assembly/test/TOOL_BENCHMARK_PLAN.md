# 第 27 课｜新旧版本工具体系端到端对比评测方案（20 Prompts · Agent API 直连）

> 关联需求：[BRIEF.md](../BRIEF.md) · [PRD.md](../spec/PRD.md) · [技术方案](../design/TECH_DESIGN.md) · [工具诊断报告](../design/TOOL_DIAGNOSIS_REPORT.md)
> 配套题集资产：[benchmark_prompts_20.json](./benchmark_prompts_20.json)

## 1. 评测目标与边界

本方案面向第 27 课已完成的工具体系改造（极简单一原语 ACI 契约、确定性机械参数下沉、`ActionableToolError` 结构化自愈回执、`always_on + scene_routed + user_selected` 三通道动态组装、`answerProtocol=3` 流式循证收口），构建一套**覆盖 7 大业务域、20 道真实分析 Prompt** 的端到端基准评测集，对改造前后的两个真实工程版本进行严格同口径对比：

1. **纯工具 Token Usage 成本**：量化工具声明前缀输入、工具参数生成输出、工具回执多轮历史累积输入三项纯工具开销及占总输入比重。
2. **工具执行失败率**：量化总调用失败率、题目踩雷率、两轮内报错自愈成功率、失败根因分布及冗余废调用率。
3. **完成任务总耗时与总轮数**：量化端到端完成耗时（均值 / P50 / P90 / 总耗时）、首字响应耗时（TTFT）、主链路与全链路模型推理轮数、工具交互批次轮数及任务有效完成率护栏。

### 1.1 明确约束（遵循本次评测要求）

- **不走前端界面，直连 Agent 接口层**：评测驱动器直接通过 HTTP 调用 Agent 服务私有接口（`/v1/analysis/sessions/submit`、`/v1/analysis/runs/{run_id}/events`、`/v1/analysis/sessions/{session_id}/messages`、`/v1/contextops/runs/{run_id}/flow`），跳过浏览器渲染与 BFF 转发开销。
- **不包含 `goal` 长任务**：20 道题全部为常规分析会话（19 道单轮闭环任务 + 1 道双轮上下文指代承接任务），不挂载 `long_task` 能力包，不触发 `goal` 状态机。
- **规避 HITL 审批与人工澄清干预**：
  - **工具边界**：不触发需要人工点击确认卡的写操作工具（`schedule_write`、`goal`、`discover_semantic_candidates` 的草稿保存/修订、`submit_semantic_change`、`create_workflow` 保存确认）；排程类题目明确限定只读盘点。
  - **题面消歧**：每道题显式给定无歧义的正式指标编码/名称或物理表业务口径、精确时间窗口（对齐合成零售库 `2025` 年有效数据区间）、统计粒度与金额单位，消除语义多口径冲突弹窗（`semantic_choice`）与缺参反问（`SC-33`）。
  - **熔断兜底**：若运行中途出现非预期 `status == "waiting"`，评测器立即记录 `unexpected_hitl` 异常并调用 `POST /v1/analysis/runs/{run_id}/cancel` 回收资源，防止批跑挂起。

---

## 2. 对照版本定义与隔离执行架构

当前主工作区存在第 28 课未提交开发改动（`0022` 迁移与 `tool_search`）。为保证第 27 课新旧对比绝对纯净且零侵入现有工作区与日常库，采用 **双 `git worktree` + 双隔离 Agent PostgreSQL 库 + 共享只读业务数据源** 架构：

| 对比组                      | 版本标识         | Git 基线节点                                | Agent 库迁移版本                            | 核心工具特征                                                                                                                                                                                                                                                                                                                    |
| --------------------------- | ---------------- | ------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **旧版（Baseline / V26）**  | `v26-legacy`     | `lesson-26-checkpoint-20261126` (`5180841`) | `0020` (`compass_agent_test_l27_bench_v26`) | `answerProtocol=2`；19 个静态工具全量平铺（紧凑声明 `42,739 B`）；含 `$defs` / `"title"` / `anyOf null`；`database_query` 4 子命令 + `connectionId`；`schedule_read` 列表删 `question`；`todo_write` 4 子命令 + `baseVersion`；`final_answer` 38 属性全文 JSON；黑盒裸错误码 `"invalid_parameters"` / `"database_query_failed"` |
| **新版（Treatment / V27）** | `v27-refactored` | `lesson-27-checkpoint-20261128` (`f31263e`) | `0021` (`compass_agent_test_l27_bench_v27`) | `answerProtocol=3`；19 个静态工具极简扁平契约（全量 `15,054 B`，常驻 11 项底座 `7,988 B / -81%`）；三通道确定性组装（`identify` 与 `answer_stream` 清空工具，`work` 阶段恒定前缀）；机械参数代码下沉；`ActionableToolError` + `SAVEPOINT` 错列候选提示；`final_answer(mode)` 独立流式收口                                       |

### 2.1 控制变量对齐（消除混杂偏差）

1. **全局固定 `gpt-6.1-sol` 模型与生成参数**：两组 Agent 库导入完全相同的 LLM Provider 配置，提交请求固定 `selection = {"mode": "fixed", "provider_id": "023732b6-f7ae-4b35-8bd8-8e7e724c9288"}`（`gpt-6.1-sol`），全量执行 **1 轮（20 × 2 = 40 次真实 Agent Run）**。
2. **同一业务数据与语义/知识环境**：
   - 共享本机只读零售业务库：远山零售「经营总部」工作区（`99500000-0000-4000-8000-000000000020`）绑定 `本地 Retail`（52 张受列级权限控制的 `core.*` / `ops.*` 真实业务表，含已发布语义指标与 2 条定时日报配置）；「华东区域」工作区（`99500000-0000-4000-8000-000000000021`）绑定 `华东经营周报`（9 张核对表）与 `华东经营分析资料库`（12 篇业务制度与交接纪要 Markdown 文档、262 条向量）。
   - 共享同一 Web 内部鉴权、语义目录与文档检索服务（`127.0.0.1:8100`）以及同一 OpenSandbox + NFS Python 执行环境与 Redis。
   - 两组隔离 Agent 库分别同步并发布各自代码版本对应的 PromptOps 资产代次，并预置相同的 `data_connection` 与 2 条只读 `agent_schedule` 样本。
3. **配对交错串行执行（Interleaved Paired Execution）**：
   - 旧版 Agent 监听 `127.0.0.1:18102`，新版 Agent 监听 `127.0.0.1:28102`。
   - 按题号交替执行顺序（奇数题 `V26 -> V27`，偶数题 `V27 -> V26`），同一时刻仅运行单个请求（`concurrency = 1`），消除上游模型时段抖动、数据库连接竞争与 Sandbox 槽位争抢。

### 2.2 Agent 接口层直连调用链路

评测脚本以服务端可信调用方身份直连 Agent HTTP 接口（零 UI 参与）：

```mermaid
sequenceDiagram
    participant Runner as Benchmark Runner (Python httpx)
    participant Agent as Compass Agent API (18102 / 28102)
    participant Deps as Web Internal Authz/Semantics/Docs + Retail PG + Sandbox

    Note over Runner,Agent: Header: Authorization: Bearer <SERVICE_TOKEN> + X-Compass-Context (base64url)
    Runner->>Agent: POST /v1/analysis/sessions/submit {requestId, sessionId, question, selection}
    Agent-->>Runner: 202 Accepted {sessionId, runId, status} (记 t_submit)
    Runner->>Agent: GET /v1/analysis/runs/{runId}/events?after=0-0 (SSE compass.run v2)
    Agent->>Deps: 意图路由 -> 上下文编译 -> 模型推理 -> 真实工具执行 (SQL / 语义 / 文档 / Python / 子任务)
    Agent-->>Runner: 增量推送 execution.node (model/tool 状态与耗时) + assistant 文本流 (记 t_first_token)
    Agent-->>Runner: 终态事件 completed / failed (记 t_terminal)
    Runner->>Agent: GET /v1/analysis/sessions/{sessionId}/messages?runId={runId} (拉取最终回答、引用与产物)
    Runner->>Agent: GET /v1/contextops/runs/{runId}/flow (purpose=contextops_admin，拉取步骤与组装摘要)
    Runner->>Runner: 结合隔离库 model_call / model_attempt / agent_step 提取精确物理请求拆算纯工具 Token
```

---

## 3. 三大核心对比维度与指标口径定义

### 3.1 维度一：纯工具的 Token Usage 成本（Pure Tool Token Cost）

大模型原始账单 `input_tokens` / `output_tokens` 同时混有系统提示词、场景 SOP、预注入语义目录、用户问题与最终正文。为精准剥离**纯工具引入的 Token 成本**，评测器从每次模型调用持久化的精确物理请求 `GenerateInput`（`model_call.request_content` / `model_attempt.request_content`）与响应 `RuntimeResult`（`model_attempt.output_content`，含主 Agent 与全部 `sub_agent` 子任务调用 $k = 1 \dots K$）中逐项拆算，统一使用 `tiktoken`（`o200k_base` 与 `cl100k_base` 双编码校验，同时附 UTF-8 JSON 字节数）及 Provider 实报 `usage` 双视角呈现：

| 指标代码                 | 指标名称                              | 精确计算公式（单题 $K$ 次模型调用累加）                                                                                                            | 衡量的第 27 课改造收益点                                                                                             |
| ------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `tool_decl_in_tokens`    | **工具声明输入 Token**                | $\sum_{k=1}^{K} \text{tok}(\texttt{request}_k.\texttt{tools})$                                                                                     | 19 工具契约瘦身（`-65%`）+ 常驻 11 工具（`-81%`）+ `identify` / `answer_stream` 零工具暴露                           |
| `tool_hist_in_tokens`    | **工具交互历史输入 Token**            | $\sum_{k=1}^{K} \big[\text{tok}(\texttt{messages}_k[\texttt{role="tool"}]) + \text{tok}(\texttt{messages}_k[\texttt{assistant.tool\_calls}])\big]$ | 消除 `list_connections -> describe_table` 四跳、`resolve_semantics` 冗余跳、`schedule_read` 二跳及失败重试回执滚雪球 |
| `tool_call_out_tokens`   | **工具调用参数输出 Token**            | $\sum_{k=1}^{K} \text{tok}(\texttt{response}_k.\texttt{tool\_calls})$                                                                              | 清零机械参数 + `todo_write` 幂等数组 + `final_answer` 从全文双写 38 属性 JSON 降为 `{"mode":"evidence"}`             |
| `pure_tool_total_tokens` | **纯工具总 Token 成本（主指标）**     | `tool_decl_in_tokens + tool_hist_in_tokens + tool_call_out_tokens`                                                                                 | 纯工具在输入与输出两端消耗的绝对 Token 总量（汇报 20 题总和、单题均值与中位数）                                      |
| `pure_tool_in_share`     | **纯工具输入占总 Prompt 比例**        | $\frac{\texttt{tool\_decl\_in\_tokens} + \texttt{tool\_hist\_in\_tokens}}{\sum_{k=1}^{K} \text{tok}(\texttt{request}_k)}$                          | 工具上下文在整轮模型输入预算中的喧宾夺主程度变化                                                                     |
| `pure_tool_cost_usd`     | **纯工具官方计价成本（USD）**         | 按 `gpt-6.1-sol` 官方单价折算：输入 **\$2.00 / 1M tok**（缓存读取 **\$0.10 / 1M tok**）、输出 **\$10.00 / 1M tok**                                 | 反映输入/输出 `1:5` 官方真实单价下的纯工具财务成本变化                                                               |
| `provider_total_tokens`  | **Provider 实报账单总 Token（对照）** | $\sum_{k=1}^{K} (\texttt{usage}_k.\texttt{input\_tokens} + \texttt{usage}_k.\texttt{output\_tokens})$                                              | 上游供应商真实计费总用量对照（含 `reasoning_tokens` 明细）                                                           |

### 3.2 维度二：工具执行的失败率（Tool Execution Failure Rate）

基于 SSE `compass.execution.node`（`kind == "tool"`）及隔离库 `agent_step` / `agent_attempt` 的真实工具回执（覆盖主任务与 `sub_agent` 内部工具调用）统计：

| 指标代码                     | 指标名称                       | 精确计算公式与判定规则                                                                                                                   | 说明                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tool_call_failure_rate`     | **工具调用总失败率（主指标）** | $\frac{N_{\text{failed\_calls}}}{N_{\text{total\_calls}}}$                                                                               | 分子覆盖全部准入拒绝（JSON 解析错误、Schema 校验失败 `invalid_parameters`、未暴露工具调用、混批抢跑 `exclusive_tool`、SQL 预检拒绝）与执行期错误（SQL `UndefinedColumn`/语法/权限报错、Python 异常或 `128 KiB` 超限、过期引用等）。合法业务查询返回 0 行（`status="empty"`）单独记入空结果率，不计为工具执行失败 |
| `prompt_tool_error_rate`     | **题目级工具踩雷率**           | $\frac{\text{至少出现 1 次工具调用失败的题目数}}{20}$                                                                                    | 衡量端到端一次顺畅无错通过的稳定性                                                                                                                                                                                                                                                                               |
| `error_recovery_rate_2turns` | **两轮内错误自愈率**           | $\frac{\text{失败后 1～2 个工具轮内修正成功的错误数}}{\text{可恢复工具错误总数}}$                                                        | 直接对比旧版裸错误码盲猜 vs 新版 `ActionableToolError` + `SAVEPOINT` 可见列候选提示的自愈效率                                                                                                                                                                                                                    |
| `failure_by_category`        | **失败根因分类明细**           | 按 `schema_invalid` / `sql_rejected_or_db_error` / `python_sandbox_error` / `handle_or_state_error` / `visibility_or_exclusive` 五类聚合 | 定位残余失败的具体分布                                                                                                                                                                                                                                                                                           |
| `redundant_call_rate`        | **冗余与机械废调用率**         | $\frac{\text{同参重复成功调用数} + \text{旧版 list\_connections 等纯机械调用数}}{N_{\text{total\_calls}}}$                               | 量化无效工具往返占比                                                                                                                                                                                                                                                                                             |

### 3.3 维度三：完成任务的总耗时与总轮数（Latency & Rounds）

| 指标代码            | 指标名称                         | 精确计算公式与统计口径                                                         | 说明                                                                                                                                                                |
| ------------------- | -------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e_duration_ms`   | **任务端到端总耗时（主指标）**   | `t_terminal - t_submit`（毫秒；汇报 20 题总耗时、均值、P50、P90）              | 从 `sessions/submit` 发出到 SSE 终态投影落地的完整墙钟耗时（`BM-20` 双轮题取 Turn 1 + Turn 2 合计耗时，同时保留分轮明细）；另拆解 `model_time_ms` 与 `tool_time_ms` |
| `ttft_ms`           | **首字响应时间（TTFT）**         | `t_first_assistant_text_delta - t_submit`                                      | 验证 `answerProtocol=3` 独立流式回答相对旧版 `final_answer` 全文 JSON 阻塞输出的首字提速                                                                            |
| `root_model_rounds` | **主链路模型推理轮数（主指标）** | 单题主 Agent 逻辑模型调用步数（含 `identify` + `work` 循环 + 收口/核验轮）     | 汇报均值、P50、P90 与 20 题累计轮数；透明计入旧版 `verify` 轮与新版 `answer_stream` 流式收口轮                                                                      |
| `all_model_rounds`  | **全链路物理模型总轮数**         | `root_model_rounds` + 全部 `sub_agent` 子任务模型调用步数 + 上下文优化调用步数 | 反映包含子任务委派在内的真实系统总轮次                                                                                                                              |
| `tool_batch_rounds` | **工具交互批次轮数**             | 模型返回非空 `tool_calls` 的轮次数（及 `total_tool_calls` 总调用次数）         | 衡量多跳串行工具调用收敛为少跳/单跳并行的效果                                                                                                                       |

### 3.4 任务质量与无干预护栏（Guardrails）

- **`task_completion_rate`（任务有效完成率）**：`run.status == "completed"`、最终回答正文非空、满足题集预设的确定性业务事实锚点校验（如必须产出 PNG 图表附件、必须包含引用角标、必须覆盖目标表/指标）的题目比例（`/ 20`）。
- **`unexpected_hitl_or_clarify_rate`（非预期人工干预率）**：触发 `status == "waiting"` 或未执行取数直接反问用户补充条件的题目比例（目标：`0%`）。

---

## 4. 20 个 Prompt 评测集全景设计（覆盖 7 大业务域）

题集完整机器可读定义保存在同目录 [`benchmark_prompts_20.json`](./benchmark_prompts_20.json)。全部题面均基于当前环境真实存在的表、列、语义指标、知识文档与排程样本核对，确保**零虚构对象、零 `goal`、零 HITL**。

### 4.1 业务域与题型覆盖分布矩阵

| 业务域                        |  题量  | 对应题号                           | 覆盖问题类型与复杂度                                                                                   | 核心考察工具集                                                                                         |
| ----------------------------- | :----: | ---------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| **1. 销售与经营概览**         |   4    | `BM-01`, `BM-02`, `BM-09`, `BM-20` | L1 指标快查、L1 环比对比与渠道下钻、L2 旧列名误导错列自愈、L2 双轮指代承接与帕累托集中度               | `query_metric`, `resolve_semantics`, `database_query`, `python_analysis`, `final_answer`               |
| **2. 数据语义与质量治理**     |   2    | `BM-03`, `BM-08`                   | L1 多指标口径边界辨析（纯定义禁取数）、L2 跨 Schema 水位与数据质量体检                                 | `search_semantics`, `get_metric_definition`, `database_query`                                          |
| **3. 商品、库存与供应链**     |   2    | `BM-04`, `BM-16`                   | L2 期末快照零库存与热销缺码盘点、L3 核心 SPU 周度销量回测与 4 周备货预测                               | `database_query`, `todo_write`, `python_analysis`                                                      |
| **4. 交易对账、履约与售后**   |   3    | `BM-05`, `BM-06`, `BM-12`          | L3 锁库失败率与轻重件跨区物流费、L2 渠道日报首报/终版修订对账、L2 售后对账细则与实表核查               | `database_query`, `search_documents`, `read_document`, `todo_write`                                    |
| **5. 流量、营销、会员与实验** |   4    | `BM-07`, `BM-13`, `BM-14`, `BM-18` | L1/L2 会话行为转化漏斗、L3 实验分流 SRM 卡方检验、L2 入会队列留存复购矩阵、L3 营销活动扣退款净回报拆解 | `database_query`, `python_analysis`, `todo_write`                                                      |
| **6. 区域门店与多维协同诊断** |   2    | `BM-15`, `BM-17`                   | L3 新老同店月度趋势拆解与 PNG 出图、L3 华东波动多维并行子任务归因诊断                                  | `database_query`, `python_analysis`, `todo_write`, `sub_agent`, `report_to_parent`, `search_documents` |
| **7. 制度知识检索与运行排程** |   3    | `BM-10`, `BM-11`, `BM-19`          | L2 多制度相邻段精读对比、L2 仓储交接纪要与库存流水交叉核实、L1 定时计划只读盘点与防写保护              | `search_documents`, `read_document`, `database_query`, `schedule_read`                                 |
| **合计**                      | **20** | `BM-01` ～ `BM-20`                 | **L1: 5 题 · L2: 9 题 · L3: 6 题**（19 单轮 + 1 双轮承接，0 Goal，0 HITL）                             | 覆盖全部 13 个非审批/非 Goal 静态与子任务工具                                                          |

### 4.2 逐题 Prompt 详单与新旧版本重点差异锚点

| 编号      | 工作区    | 业务域 / 预期场景                      | 评测 Prompt 原文（直投 Agent API）                                                                                                                                                                                                                                                                                                                                                                                                              | 重点检验的改造差异点                                                                                                               |
| --------- | --------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **BM-01** | `zongbu`  | 销售与经营<br>`SC-01` (L1)             | 查询 2025 年 10 月（`[2025-10-01, 2025-11-01)`）全渠道正式指标「支付 GMV」（`sales.paid_gmv`）与「现金流净 GMV」（`sales.net_gmv`）总额（折算为人民币元并保留两位小数），并计算同期退款冲减金额。                                                                                                                                                                                                                                               | 常驻 11 工具底座（`-81%` 声明前缀）+ 预注入命中短路免冗余检索 + 流式收口                                                           |
| **BM-02** | `zongbu`  | 销售与经营<br>`SC-02` (L1)             | 基于正式指标「下单订单数」（`sales.order_count`），对比 2025 年 11 月（`[2025-11-01, 2025-12-01)`）与紧邻上一等长周期（`[2025-10-01, 2025-11-01)`）的变化额与变化率，并按渠道（`channel`）下钻列出 2025 年 11 月各渠道订单数及占比。                                                                                                                                                                                                            | `query_metric` 去 `operation` 三合一与嵌套 `parameters` 双写，减少参数错误与输出 Token                                             |
| **BM-03** | `zongbu`  | 数据语义治理<br>`SC-21` (L1)           | 请仅查阅已发布指标定义（无需执行取数查询），对比解释「支付 GMV」（`sales.paid_gmv`）、「现金流净 GMV」（`sales.net_gmv`）与「确认收入」（`finance.recognized_revenue`）在事件时钟、退款/退货处理方式及可加性上的差异，并说明「商品毛利」（`finance.gross_profit`）当前仅开放定义的原因。                                                                                                                                                        | `get_metric_definition` 职责边界与禁调取数规则，避免多余 `query_metric` / SQL 调用                                                 |
| **BM-04** | `zongbu`  | 商品与库存<br>`SC-11` (L2)             | 盘点截至 `2025-12-01` 最新一期库存快照（`core.inventory_snapshot` 关联 `core.sku`、`core.spu`、`core.site`）中各持货网点可用库存（`available_qty`）为 0 的 SKU 数，并结合 2025 年 10–11 月订单明细（`core.order_line` 关联 `core.order_header`）找出近两月累计销量最高但存在零可用库存网点的前 5 个 SPU 及其缺码尺码（`size_value`）。                                                                                                          | 消除旧版 `database_query` 的 `list_connections -> list_tables -> describe_table` 串行多跳                                          |
| **BM-05** | `zongbu`  | 履约与供应链<br>`SC-20` (L3)           | 查询当前工作区零售库：1）按网点（`core.site`）统计库存分配尝试表（`core.stock_allocation_attempt`）的总尝试次数、非成功分配次数与失败率；2）关联发运单（`core.shipment`、`core.shipment_item`、`core.sku`）与订单费用表（`core.order_fee` 中 `fee_type='OUTBOUND_LOGISTICS'`），按包裹总重量（`<5000g` 轻件 vs `>=5000g` 重件）及发运网点与收货区域同区/跨区对比平均出库物流费（元）。                                                          | 6 表复杂关联下的 `information_schema` 单步元数据探查与 `todo_write` 幂等计划                                                       |
| **BM-06** | `zongbu`  | 交易与对账<br>`SC-10` (L2)             | 核查两项对账事实：1）在渠道商品日报（`core.channel_product_daily`）中检查 2025 年 9 月（`2025-09-01` 至 `2025-09-30`）是否存在同一业务键有多个 `report_version` 的修订记录，对比首报（`report_version=1`）与最新版本的汇总实付金额差额（元）；2）按上海自然月汇总 2025 年 Q3（7–9 月）`core.payment` 成功支付总额与 `core.refund` 成功退款总额（元）。                                                                                          | 复杂窗口/去重 SQL 生成稳定性与报错可定位自愈                                                                                       |
| **BM-07** | `zongbu`  | 电商流量转化<br>`SC-08` (L1)           | 基于自有渠道会话表（`core.web_session`）与行为事件表（`core.behavior_event`），统计 2025 年 11 月（`[2025-11-01, 2025-12-01)`）的总会话数，以及各关键行为事件阶段的去重会话数、相邻阶段转化率与整体支付转化率，定位流失最大的环节。                                                                                                                                                                                                             | 未知枚举值/表结构场景下的最少轮次 SQL 探索                                                                                         |
| **BM-08** | `zongbu`  | 数据质量治理<br>`SC-23` (L2)           | 对当前零售数据源做一次数据新鲜度与质量检查：查询 `ops.source_watermark` 各源系统的最新水位状态、应到/已到批次与完整截止时间，并检查 `core.order_header` 在 2025 年 Q4（10–12 月）是否存在空客户 ID、非正应付金额及各订单状态分布，输出质量体检摘要。                                                                                                                                                                                            | 跨 Schema（`ops.*` + `core.*`）自动连接路由，无需手填 `connectionId`                                                               |
| **BM-09** | `zongbu`  | 销售与财务（自愈探针）<br>`SC-22` (L2) | 历史交接笔记写着“从 `core.order_header` 按 `business_date` 过滤 `2025-10-01` 至 `2025-10-31` 并汇总 `order_amount_cents / 100.0` 得到 10 月订单应付总额”，该笔记字段名可能已过期。请实际校验表结构或按数据库反馈修正后执行只读查询，给出准确的 2025 年 10 月订单总数、应付总额（元）及实际正确的日期与金额列名。                                                                                                                                | **直接检验报错与自愈**：旧版裸 `"database_query_failed"` 盲猜 vs 新版 `SAVEPOINT` + 授权可见列候选 1 轮修复                        |
| **BM-10** | `huadong` | 制度知识检索<br>`SC-27` (L2)           | 在华东经营分析资料库中检索「秋跑礼遇券」相关制度，完整阅读常设柜台办法与杭州城西试点附批两份文档的正文及相邻段落，对比两者在发券条件、核销范围、收银交底要求与例外限制上的具体差异，并附原文依据引用。                                                                                                                                                                                                                                          | `search_documents` 去除跨字段互斥雷区 + `read_document` 邻段读取 + `evidence` 流式角标省去巨型 `final_answer` JSON                 |
| **BM-11** | `huadong` | 仓储与账实核对<br>`SC-27` (L2)         | 结合华东经营分析资料库中的《江南仓秋跑补码交接纪要与到仓更正单》《旗舰店尺码锁货与渠道可售承诺规范》，以及当前工作区数据库的 `public.stock_day` 和 `public.stock_event` 表，核查文档记载的补码延迟/到仓更正记录与数据库库存事件及缺货天数是否一致，列出逐项核对结论。                                                                                                                                                                           | 文档检索 + SQL 跨源联合取证下的多源引用收口稳定性与输出 Token 压缩                                                                 |
| **BM-12** | `huadong` | 售后与封版核对<br>`SC-27` (L2)         | 先检索华东资料库中《售后现金出账与七日支付队列对账细则》与《周报封版值班簿与缺批追溯办法》的对账与缺批规则，再查询数据库 `public.sales_day`、`public.refund_day` 与 `public.source_day`，核验实表中的源批次延迟状态及退款数据是否符合两份制度要求。                                                                                                                                                                                             | 多文档条款提取 + 三表对账 + 零 `SourceRef` 组装校验错误                                                                            |
| **BM-13** | `zongbu`  | 营销与实验评估<br>`SC-28` (L3)         | 查询当前零售库中的实验定义（`core.experiment_definition`）、分流记录（`core.experiment_assignment`）及曝光/转化订单数据，使用 Python 对每个实验执行样本比例偏移（SRM）卡方检验并输出 p 值，识别存在分流异常而应阻止默认因果结论的实验；对分流正常的实验计算各组转化率差异与 95% 置信区间。                                                                                                                                                      | **检验 SQL → Python 衔接**：修复旧版 `resultId` vs `source_query_id` 断层与 `data={"columns","rows"}` 未声明导致的 `KeyError`      |
| **BM-14** | `zongbu`  | 会员留存与复购<br>`SC-17` (L2)         | 按会员入会月份（`core.customer.joined_at` 按 `Asia/Shanghai` 转 `YYYY-MM`）划分 2025 年 1 月至 9 月的会员队列，关联 `core.order_header`（2025 年内订单）经 SQL 汇总后使用 Python 计算各月队列的入会人数、首购率、复购率（订单数 `>=2` 占比）及人均订单数，指出复购率最高与最低的成熟队列（人数 `<100` 显式标注样本不足）。                                                                                                                      | SQL 预聚合控制 `<=128 KiB` 送入 Python 衍生矩阵计算的成功率与轮数                                                                  |
| **BM-15** | `zongbu`  | 区域与门店经营<br>`SC-25` (L3)         | 查询 `core.site` 与 `core.order_header`，按门店开业日期（`opened_on < '2025-01-01'` 为存量同店，`opened_on >= '2025-01-01'` 为 2025 新开门店）分组汇总 2025 年 1–12 月各月的订单数与应付销售额（元），使用 Python 绘制月度双组销售额趋势对比图（生成 PNG 图表附件），并在回答中给出两组门店对全年应付总额的贡献占比。                                                                                                                           | 真实 OpenSandbox 图表产物交付链路耗时、句柄传递与流式附件收口                                                                      |
| **BM-16** | `zongbu`  | 商品需求预测<br>`SC-14` (L3)           | 从 `core.order_line`、`core.order_header`、`core.sku`、`core.spu` 提取 2025 年累计销量件数排名第一的 SPU 在 2025 年前 48 个 ISO 周的周度销量序列，使用 Python 以最后 8 周作为回测集对比 4 周移动平均与线性趋势基线的 MAE / MAPE，并给出后续 4 周的需求点预测与备货区间建议。                                                                                                                                                                    | `SC-14` 自动挂载 `todo_write` + `python_analysis`；对比旧版 `todo_write` 乐观锁/正则报错 vs 新版全量数组                           |
| **BM-17** | `huadong` | 综合异动协同归因<br>`SC-03` (L3)       | 华东区域近期周报支付成交额出现明显波动下滑。请制定排查计划，并利用子任务（`sub_agent`）并行从三个维度取证核查：1）销售与退款结构（`public.sales_day`、`public.refund_day`）；2）库存断码与到仓异常（`public.stock_day`、`public.stock_event` 及仓储交接文档）；3）入口客流、广告与礼遇券活动（`public.entry_audit`、`public.ad_slot`、`public.coupon_day` 及活动文档），汇总各因素可复算影响与主次归因结论。                                    | **重度压测 `sub_agent` + `report_to_parent`**：下沉 `connectionIds`/`tools` UUID 白名单、砍掉 `progress` 心跳与英文 `factKey` 正则 |
| **BM-18** | `zongbu`  | 促销与活动回报<br>`SC-04` (L3)         | 围绕 2025 年下半年营销活动（关联 `core.campaign`、`core.campaign_daily`、`core.order_attribution`、`core.order_header`、`core.discount_allocation`、`core.refund`），统计各活动的总广告消耗（元）、归因订单数、归因应付总额、促销折扣总额与关联订单成功退款总额，计算扣退款净回款与净回报倍数，定位账面规模高但退款侵蚀最重的活动。                                                                                                             | L3 多步深度拆解下 `work` 阶段工具前缀 100% 恒定与多轮 Token 节省                                                                   |
| **BM-19** | `zongbu`  | 自动化排程盘点<br>`SC-29` (L1)         | 请只读盘点我在当前工作区已配置的全部定时分析任务，列出每条计划的名称、Cron 触发时间、时区、完整分析问题文本及最近运行状态（注意：仅做盘点与排期重叠评估汇报，严禁创建、修改、暂停或删除任何定时计划）。                                                                                                                                                                                                                                         | **直击 `schedule_read` 二跳病灶**：旧版 `list` 删 `question` 逼迫逐条调 `get` vs 新版 1 步读全，且验证零 `schedule_write` 误触发   |
| **BM-20** | `zongbu`  | 多轮指代承接<br>`SC-01 → SC-34` (L2)   | **Turn 1**：查询 2025 年 Q4（`[2025-10-01, 2026-01-01)`）各销售渠道（`core.channel` 关联 `core.order_header`）的订单数与应付销售额（元），按应付销售额降序排列。<br>**Turn 2**（同 `sessionId` 紧接发送）：基于刚才查出的各渠道结果，继续下钻排名第一的那个渠道在相同时段内各商品分类（`core.category`）的订单明细净额（`core.order_line.net_cent` 折合元），并用 Python 计算 Top 3 分类集中度（CR3）与帕累托累计占比，不要重复重查全渠道总表。 | 验证第 27 课 `SC-34` 多轮承接自动补挂 `python_analysis`、跨轮上下文继承与零重复查询                                                |

### 4.3 未纳入本次自动批跑的工具说明（遵循无 Goal / 无 HITL 原则）

以下 7 个工具属于长任务或强制人工审批（HITL）写操作，按本次评测要求不在 20 题中主动触发，作为**零误触发安全护栏（Forbidden Write Guardrail）**监控：

- `goal`（长任务目标管理，用户明确要求不含 Goal 任务）
- `schedule_write`（定时任务变更，强制进入 `waiting(tool_approval)`）
- `discover_semantic_candidates`（`save_draft` / `revise` 触发确认卡）
- `review_semantic_change`、`submit_semantic_change`（语义治理审核与提交）
- `create_workflow`（试跑后触发保存确认邀请）
- `tool_search`（第 28 课新增扩展检索工具，不在第 26 vs 27 课基线范围内）

---

## 5. 评测工程落地与执行步骤（待方案确认后实施）

相关评测资产集中存放在第 27 课需求目录 `mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/test/`，运行期临时工作树、隔离库环境配置与大体积原始轨迹 JSON 写入 Git 忽略的 `work/lesson-27-benchmark/`（符合项目仓库规范，不污染生产源码与 wheel 包）：

### 5.1 资产目录清单

```text
mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/
└── test/
    ├── TEST_PLAN.md                  # 既有第 27 课业务测试计划
    ├── TOOL_BENCHMARK_PLAN.md        # 本评测方案文档
    ├── benchmark_prompts_20.json     # 20 道跨业务域评测题集与自动验收 Rubric（已就绪）
    ├── run_agent_api_benchmark.py    # 方案确认后交付：Agent API 直连双版本评测驱动与指标聚合器
    └── TOOL_BENCHMARK_REPORT.md      # 实跑完成后生成：新旧版本三大维度完整对比分析报告
```

### 5.2 标准执行 SOP（五步闭环）

1. **Step 1 — 准备双版本隔离工作树与测试库**：
   - 创建只读检出工作树：`git worktree add --detach work/lesson-27-benchmark/wt-v26 lesson-26-checkpoint-20261126` 与 `git worktree add --detach work/lesson-27-benchmark/wt-v27 lesson-27-checkpoint-20261128`。
   - 在本地 PostgreSQL (`55432`) 创建两个隔离库 `compass_agent_test_l27_bench_v26`（迁移至 `0020`）与 `compass_agent_test_l27_bench_v27`（迁移至 `0021`），分别同步并发布各自版本的 PromptOps 资产，克隆相同的加密模型 Provider、只读 `data_connection` 与 2 条测试 `agent_schedule`。
2. **Step 2 — 启动双版本 Agent 服务并做预检（Preflight）**：
   - 启动 `V26 Agent`（端口 `18102`）与 `V27 Agent`（端口 `28102`），验证 `/readyz` 均为 `200`、OpenSandbox 与 Web 内部服务连通。
   - 先用单题 `BM-01` + `BM-19` 跑通冒烟，核验 SSE 事件采集、物理请求解密统计与 `tiktoken` 分词器输出无误。
3. **Step 3 — 执行 20 题配对交错评测**：
   - 运行 `run_agent_api_benchmark.py`，按配对交错顺序执行 `BM-01` ～ `BM-20`（每完成 1 题实时原子落盘 `work/lesson-27-benchmark/raw-results-<timestamp>.json`，支持断点续跑）。
4. **Step 4 — 离线指标重算与生成对比报告**：
   - 汇总三大核心维度（总体对比总表 + 按业务域分组表 + 按 L1/L2/L3 复杂度分组表 + 20 题逐题对照表 + 典型 Badcase/自愈轨迹拆解），写入 `test/TOOL_BENCHMARK_REPORT.md`。
5. **Step 5 — 零残留环境恢复（100% 还原执行前状态）**：
   - 停止 `18102` / `28102` 临时评测进程，移除 `wt-v26` / `wt-v27` 临时 `git worktree`；
   - 回收评测专用沙箱容器与临时卷、清空评测专用 Redis DB（`/11`、`/12`）、删除 `work/document-pins` 中本次评测新增的 `runId` 固定文件、删除临时 PostgreSQL 测试库 `compass_agent_test_l27_bench_v26` / `v27`；
   - 校验 `git status` 与现有 `8100–8103` 服务状态，确保除 `mai-specs/970-lesson-27-tool-diagnosis-dynamic-assembly/test/` 下的评测资产外，业务源码、未提交工作区与本地运行环境与执行前完全一致。

---

## 6. 预期对比报告输出模板预览

实跑完成后，`TOOL_BENCHMARK_REPORT.md` 将输出如下结构化核心数据表：

| 评测维度                 | 核心指标                                                            | 旧版 (`v26-legacy`) | 新版 (`v27-refactored`) | 绝对变化 (`Δ`) | 相对变化 (`%`) |
| ------------------------ | ------------------------------------------------------------------- | ------------------: | ----------------------: | -------------: | -------------: |
| **1. 纯工具 Token 成本** | 20 题纯工具总 Token (`pure_tool_total_tokens`)                      |                   — |                       — |              — |              — |
|                          | ├ 工具声明输入 Token (`tool_decl_in_tokens`)                        |                   — |                       — |              — |              — |
|                          | ├ 工具历史回执输入 Token (`tool_hist_in_tokens`)                    |                   — |                       — |              — |              — |
|                          | └ 工具调用参数输出 Token (`tool_call_out_tokens`)                   |                   — |                       — |              — |              — |
|                          | 纯工具输入占总 Prompt 比例 (`pure_tool_in_share`)                   |                   — |                       — |              — |              — |
|                          | 纯工具官方计价成本 (`pure_tool_cost_usd`, \$2/\$10 per 1M)          |                   — |                       — |              — |              — |
|                          | Provider 实报账单总 Token / 总成本 (`provider_total_tokens / cost`) |                   — |                       — |              — |              — |
| **2. 工具执行失败率**    | 工具调用总失败率 (`tool_call_failure_rate`)                         |                   — |                       — |              — |              — |
|                          | 题目级工具踩雷率 (`prompt_tool_error_rate`)                         |                   — |                       — |              — |              — |
|                          | 两轮内错误自愈率 (`error_recovery_rate_2turns`)                     |                   — |                       — |              — |              — |
|                          | 冗余与机械废调用率 (`redundant_call_rate`)                          |                   — |                       — |              — |              — |
| **3. 总耗时与总轮数**    | 单题平均端到端耗时 (`avg_e2e_duration_ms`)                          |                   — |                       — |              — |              — |
|                          | 单题 P50 / P90 端到端耗时 (`p50 / p90_e2e_ms`)                      |                   — |                       — |              — |              — |
|                          | 首字响应时间均值 (`avg_ttft_ms`)                                    |                   — |                       — |              — |              — |
|                          | 主链路平均模型推理轮数 (`avg_root_model_rounds`)                    |                   — |                       — |              — |              — |
|                          | 全链路平均物理模型总轮数 (`avg_all_model_rounds`)                   |                   — |                       — |              — |              — |
|                          | 平均工具交互批次轮数 / 总调用数 (`avg_tool_batches / calls`)        |                   — |                       — |              — |              — |
| **护栏指标**             | 任务有效完成率 (`task_completion_rate`)                             |                   — |                       — |              — |              — |
|                          | 非预期人工干预率 (`unexpected_hitl_or_clarify_rate`)                |                   — |                       — |              — |              — |

---

## 7. 待确认事项（执行前对齐）

1. **评测主模型选择**：当前本地环境已启用 `DeepSeek V4.1 Flash`（`deepseek-flash`）、`DeepSeek V4 Pro`（`deepseek-v4-pro`）与 `gpt-6.1-sol` 三个生成模型 Provider。建议固定单一模型（例如 **`DeepSeek V4 Pro`** 或 **`DeepSeek V4.1 Flash`**）以保证新旧版本每道题的模型底座 100% 一致；还是希望采用 `mode="auto"` 连同动态模型路由一并纳入端到端实测？
2. **采样重复次数（`repetitions`）**：温度设为 `0` 时，默认建议每版跑 **1 轮全量（20 × 2 = 40 次真实 Agent Run）** 快速产出完整基线；若需平滑网络耗时抖动，可设为 **3 轮重复取均值与中位数**。
3. **版本基线确认**：以 Git 标签 `lesson-26-checkpoint-20261126` (`5180841`) 作为改造前旧版、以 `lesson-27-checkpoint-20261128` (`f31263e`) 作为第 27 课改造后新版（隔离当前工作区未提交的第 28 课 `tool_search` 代码），是否符合预期？
