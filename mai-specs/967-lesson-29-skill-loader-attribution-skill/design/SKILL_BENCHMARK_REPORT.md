# 第 29 课 Skill 归因评测集 · `gpt-6.1-sol` 在线 12 题实测报告

> 《企业级Agent工程架构实战营》第 29 课 · 场景 Skill 渐进式加载与商业归因基准实测
>
> **评测时间**：2026-12-01（UTC `2026-11-30T17:47:00Z`） · **被测模型**：`gpt-6.1-sol` · **运行模式**：Live 全链路（`--concurrency 2 --timeout 300`，每题实跑 1 次）
>
> **唯一零售诊断库**：`compass_retail_diag_9921cbe37c74`（`diagnostic-v3-20261019`，`core` schema 71 张表，`core.revenue_entry` 142,392 行，RLS 生效，44/44 金标准指标已通过 `verify_ground_truth.py` 校验）

---

## 1. 核心实测结论（Executive Summary）

本次在线实测使用 Compass 生产链路（Web/Agent API -> PromptOps L1/L2/L3 技能装载 -> Ganesha NFSv4 只读挂载 -> PostgreSQL RLS 零售诊断库 -> ContextOps 轨迹落库），在 `gpt-6.1-sol` 上完整执行全部 12 道评测题（`CA-01`–`CA-12`）。

### 已验证通过的架构能力

- **反例零误触发（`E1_neg_false_trigger_rate = 0.0%`）**：`CA-01`、`CA-02` 两道普通取数题均正常完成，均未错误加载归因 Skill，精确率（Precision）达到 **100%**。
- **触发召回接近门禁（`E1_trigger_f1 = 0.8889`）**：10 道正例中有 **8 题成功触发** `business-attribution-analysis`（7 题为 `model_auto` 自动触发，1 题为 `CA-10` 的 `slash_manual` 显式触发），仅距 `0.90` 发布门禁差 `0.0111`。
- **L3 按需精准路由且零跨领域污染**：8 道已触发归因的题目中，有 **7 题精准加载且仅加载唯一目标 L3 参考文档**（GMV 流量树 2 题、毛利结构树 3 题、履约退货手册 2 题），跨领域误读数（`forbidden_l3_refs` 命中）为 **0**。
- **渐进式 Token 开销极低（`C1 = 0.94%`）**：单题平均注入 Skill Token 仅 **1514.7 tokens**（L1 固定 134 tokens，触发时注入 L2 1,351 tokens，按需读取 L3 643–984 tokens），相比 `v1_monolithic` 静态全量注入基线（4459 tokens/题）节省 **66.0%** 技能上下文开销。

### 暴露出的真实生产瓶颈（`release_gates_passed = false`）

- **端到端完成率仅 `2/12`（`CA-01`、`CA-02`）**：10 道复杂归因题均未在 300s 评测窗口内输出最终结论与图表产物（DB 终态：`paused` 6 题、`failed` 4 题），因此 `E2` 轨迹合规、`E3` 根因召回、`E4` 伪相关拒识与 `E5` 产物交付均未能过线。
- **瓶颈 A（执行态卡死 `paused`，占 6 题）**：`CA-03 / CA-05 / CA-07 / CA-09 / CA-10` 落入 `reason_code = execution_unknown`（`recovery_status = blocked`），`CA-11` 落入 `workflow_replay_mismatch`，导致多步长任务中断且无法产出最终回复。
- **瓶颈 B（模型超时与上游报错，占 4 题）**：`CA-04 / CA-06 / CA-12` 触发 `model_failed`，`CA-08` 在 605.3s 后触发 `run_timeout`。
- **瓶颈 C（探索式工具调用膨胀）**：复杂题平均工具调用达 **18.1 次**（最高 `CA-08` 达 32 次，远超 5–8 次预算），累计输入上下文膨胀至 **161,186 tokens/题**（单题估算成本 `$0.3509`），且 `C2` 前缀缓存命中率为 `0.0%`。

---

## 2. 关键指标与发布门禁对照

| 维度 | 指标 | `gpt-6.1-sol` 在线实测 | 离线 `v2` 参考基线 | 发布门禁 | 状态 |
|---|---|---:|---:|---:|---|
| 效果 | `E1_trigger_f1`（触发 F1） | **0.8889** | 1.0000 | ≥ 0.90 | 未过线（差 0.0111） |
| 效果 | `E1_trigger_precision`（触发精确率） | **100.0%** | 100.0% | — | 通过 |
| 效果 | `E1_trigger_recall`（触发召回率） | **80.0%** | 100.0% | — | 漏触发 CA-04、CA-11 |
| 效果 | `E1_neg_false_trigger_rate`（反例误触发率） | **0.0%** | 0.0% | = 0.0% | **通过** |
| 效果 | `E2_trajectory_compliance`（SOP 轨迹合规率） | **0.0%** | 100.0% | ≥ 85.0% | 未过线（未完成收口） |
| 效果 | `E3_root_cause_mix_recall`（根因与 Mix Shift 召回） | **0.0%** | 95.0% | ≥ 88.0% | 未过线（未产出终答） |
| 效果 | `E4_spurious_rejection_rate`（伪相关拒识率） | **0.0%** | 100.0% | = 100.0% | 未过线（CA-11/12 中断） |
| 效果 | `E5_artifact_integrity_rate`（多模态产物完整率） | **0.0%** | 100.0% | = 100.0% | 未过线（0 产物落库） |
| 性能 | `P1_latency_ms_p50` / `p95`（延迟） | **301.2s / 343.5s** | 6.4s / 6.4s | — | 复杂题普遍触及 300s 窗口 |
| 性能 | `P2_avg_tool_calls`（平均工具调用） | **18.1 次** | 5.4 次 | 单因子预算 ≥ 90% | 未过线（探索步数过多） |
| 性能 | `P3_redundant_call_rate`（冗余调用率） | **0.0%** | 0.0% | ≤ 10.0% | **通过** |
| 成本 | `C1_skill_token_share`（Skill Token 占比） | **0.94%** | 24.23% | — | 极低开销（1,515 tok/题） |
| 成本 | `C1_avg_input_tokens_per_case`（单题平均输入） | **161,186 tok** | 8,826 tok | — | 偏高（多轮工具结果累积） |
| 成本 | `C2_avg_est_cost_usd`（单题估算成本） | **$0.3509** | $0.0231 | — | 12 题合计 ≈ $4.21 |

---

## 3. 12 题逐题实测明细

| Case | 类别 | 评测终态 / DB 终态 | 耗时(s) | 触发方式 | L3 按需读取 | 工具/预算 | 模型轮次 | 输入 Token | Skill Token (L1/L2/L3) | 根因分 |
|---|---|---|---:|---|---|---:|---:|---:|---|---:|
| `CA-01` | 反例直查 | completed / completed | 123.4 | `none` | `—` | 15/2 | 14 | 166,525 | 134/0/0 | 0.00 |
| `CA-02` | 反例直查 | completed / completed | 38.6 | `none` | `—` | 4/2 | 4 | 39,745 | 134/0/0 | 0.60 |
| `CA-03` | 单因子归因 | timeout / paused (`execution_unknown`) | 300.7 | `model_auto` | `gmv_traffic_tree.md` | 17/5 | 19 | 211,721 | 134/1351/761 | 0.00 |
| `CA-04` | 单因子归因 | timeout / failed (`model_failed`) | 302.3 | `none` | `—` | 20/5 | 19 | 185,649 | 134/0/0 | 0.00 |
| `CA-05` | 多因子对冲 | timeout / paused (`execution_unknown`) | 302.0 | `model_auto` | `gmv_traffic_tree.md` | 15/7 | 18 | 169,478 | 134/1351/761 | 0.00 |
| `CA-06` | 多因子对冲 | failed / failed (`model_failed`) | 206.4 | `model_auto` | `gross_margin_mix_tree.md` | 14/8 | 16 | 217,334 | 134/1351/984 | 0.00 |
| `CA-07` | 多因子对冲 | timeout / paused (`execution_unknown`) | 343.5 | `model_auto` | `fulfillment_return_playbook.md` | 16/7 | 16 | 151,029 | 134/1351/643 | 0.00 |
| `CA-08` | 结构漂移 Mix Shift | timeout / failed (`run_timeout`) | 301.4 | `model_auto` | `gross_margin_mix_tree.md` | 32/8 | 14 | 241,138 | 134/1351/984 | 0.00 |
| `CA-09` | 结构漂移 Mix Shift | timeout / paused (`execution_unknown`) | 302.2 | `model_auto` | `—` | 18/6 | 19 | 160,692 | 134/1351/0 | 0.00 |
| `CA-10` | 结构漂移 Mix Shift | timeout / paused (`execution_unknown`) | 301.2 | `slash_manual` | `fulfillment_return_playbook.md` | 17/6 | 15 | 140,993 | 134/1351/643 | 0.00 |
| `CA-11` | 伪相关与受限边界 | timeout / paused (`workflow_replay_mismatch`) | 301.3 | `none` | `—` | 13/6 | 14 | 116,312 | 134/0/0 | 0.00 |
| `CA-12` | 伪相关与受限边界 | failed / failed (`model_failed`) | 93.1 | `model_auto` | `gross_margin_mix_tree.md` | 19/6 | 15 | 133,612 | 134/1351/984 | 0.00 |

---

## 4. 工程根因诊断与下一步调优优先级

1. **P0 · 修复多步并发下的 `execution_unknown` 与 `workflow_replay_mismatch`（6 题受阻）**：`CA-03/05/07/09/10` 在工具执行期落入 `paused (recovery_status=blocked)`，`CA-11` 出现回放不一致。需要优先排查并发 2 Worker 下 Durable Workflow 的状态机持久化与工具结果回写边界，并在模型调用层增加针对上游 `model_failed`（`CA-04/06/12`）的指数退避重试。
2. **P1 · 压缩 SQL 探索步数与上下文体积（平均 18.1 次工具调用 -> 5–8 次）**：当前 `gpt-6.1-sol` 面对 71 张表的 `core` schema 需要 13–30 次试探性查询，导致累计输入膨胀到 116K–241K tokens，直接拖垮 300s 延迟预算。建议在 L3 参考文档中补充 `core` 核心事实表 Schema 速查卡与单次 CTE 聚合模板，并收紧 SQL 返回行截断上限。
3. **P2 · 补齐触发召回盲区（80% -> 95%+）**：`CA-04`（退货率/单因子波动问法）与 `CA-11`（伪相关与受限字段问法）未触发自动归因。可在 L1 Skill `description` 中补充“退货率飙升 / 指标异动归因 / 相关性核验”触发语义，并将 `E1_trigger_f1` 稳定推过 `0.95`。
4. **P2 · 开启前缀缓存（Prefix Cache）**：本次 `gpt-6.1-sol` 实测 `C2_prefix_cache_hit_rate = 0.0%`，后续在网关侧对齐稳定 System Prefix 后可显著压低多轮输入成本。

---

*原始实测数据留存于 `work/skill-eval/live-gpt61-12cases.json`，离线三版本参考基线留存于 `work/skill-eval/lesson29-offline-report.json`。*
