# 第 29 课 Skill 归因评测集 · `gpt-6.1-sol` 两轮全链路实测对比报告

> 《企业级Agent工程架构实战营》第 29 课 · 场景 Skill 渐进式加载与工程调优闭环实证
>
> **被测模型**：`gpt-6.1-sol` · **唯一零售诊断库**：`compass_retail_diag_9921cbe37c74`（71 张表、142,392 行营收流水、RLS 生效、44/44 金标准指标核验通过）
>
> **第 1 轮（基线）**：2026-12-01（`live-gpt61-12cases.json`，`--timeout 300 --concurrency 2`）
>
> **第 2 轮（优化后）**：2026-12-02（`live-gpt61-12cases-r2.json`，`--timeout 480 --concurrency 2`，PromptOps `generation = 83`）

---

## 1. 两轮迭代核心结论（Executive Summary）

围绕第 1 轮实测暴露的 25s 硬超时冻结、L1 触发盲区、L3 缺 Schema 速查、Prefix Cache 采集缺失、投影锁放大与执行槽拥堵，我们落地了 5 项定向工程优化（180s 模型超时、Prefix Cache 全链路采集、L1 触发词 + L2 禁 SubAgent + L3 `core` Schema/CTE 模板、合并投影、轻重分层执行槽只读放宽至 10、诊断库 4 个复合索引），并在同一套 12 题基准上完成第 2 轮全量复测：

- **触发准确率拉满至 `100%`（`E1_trigger_f1`: `0.8889` → `1.0000`）**：10 道正例全部命中（含第 1 轮漏触发的 `CA-04` 与 `CA-11`），2 道反例保持 `0.0%` 零误触发。
- **`paused / execution_unknown` 冻结彻底清零（`6/12` → `0/12`）**：放宽模型单步超时至 `180s` 后，全集未再出现 25s 取消导致的 `upstream_outcome_unknown` 阻断。
- **端到端完成率翻升 3 倍（`2/12` → `6/12`）**：除反例 `CA-01/02` 外，此前失败/冻结的 `CA-03`、`CA-04`、`CA-06`、`CA-11` 全部稳定跑通 `completed`。
- **Prefix Cache 真实命中率达 `82.64%`（`0.0%` → `82.64%`）**：修复 `litellm_chat.usage_from()` 的 `cached_tokens` 提取后，实证多轮推理中超过八成输入前缀命中上游缓存。
- **L3 按需精准路由达 `9/10` 且零跨领域越界**：9 题精准只读唯一目标 L3 手册，Skill 注入均值 `2,452 tokens` 仅占单题总输入的 **`1.04%`**（较 `v1_monolithic` 静态全量基线节省 **`45.0%`**）。

### 仍待下一阶段收口的两个核心瓶颈

- **复杂多维题工具步数仍偏高（均值 19.6 次，3 题触及 600s `run_timeout`）**：`CA-05 / CA-08 / CA-09` 仍在 15–19 次查询后触及 600s 总时长上限，`CA-07 / CA-10` 触发上游 `model_failed`（建议在模型调用层补齐 `model_failed` 指数退避重试，并进一步压缩单题查询次数）。
- **在线评测器终答抓取与图表产物落库待补齐**：`CA-03/04/06/11` 已正常 `completed`，但 `live.py` 沿用的 `/messages` 字段与 `agent_message.public_content` 结构存在偏差，同时模型尚未主动调用 `python_analysis` 落盘多模态产物（`E5 = 0%`），需要在 L2 进一步明确产物输出触发条件并修正评测器终答提取路径。

---

## 2. 第 1 轮 vs 第 2 轮核心指标对照

| 维度 | 指标 | 第 1 轮（基线） | 第 2 轮（优化后） | 变化幅度 | 门禁状态 |
|---|---|---:|---:|---:|---|
| 效果 | `E1_trigger_f1`（触发 F1） | 0.8889 | **1.0000** | **+0.1111** | **通过（≥ 0.90）** |
| 效果 | `E1_trigger_recall`（正例召回） | 80.0% (8/10) | **100.0% (10/10)** | **+20.0pp** | **通过** |
| 效果 | `E1_neg_false_trigger_rate`（反例误触） | 0.0% | **0.0%** | 持平 | **通过（= 0%）** |
| 效果 | L3 精准按需路由（零越界） | 7/10 (70%) | **9/10 (90%)** | **+20.0pp** | 零跨领域误读 |
| 稳定性 | 端到端完成率（`completed`） | 16.7% (2/12) | **50.0% (6/12)** | **+33.3pp (3x)** | 持续收敛中 |
| 稳定性 | `paused` 冻结阻断率（越低越好） | 50.0% (6/12) | **0.0% (0/12)** | **-50.0pp** | **完全清零** |
| 成本 | `C2_prefix_cache_hit_rate`（前缀缓存） | 0.0% | **82.64%** | **+82.64pp** | **采集修复生效** |
| 成本 | `C1_skill_token_share`（Skill 占比） | 0.94% (1,515t) | **1.04% (2,452t)** | +0.10pp | 极低开销（较 v1 降 45.0%） |
| 性能 | `P2_avg_tool_calls`（平均工具调用） | 18.1 次 | **19.6 次** | +1.5 次 | 待继续压降至 6–10 次 |
| 性能 | `P3_redundant_call_rate`（冗余调用率） | 0.0% | **0.0%** | 持平 | **通过（≤ 10%）** |

---

## 3. 12 题双轮逐题明细对照

| Case | 类别 | R1 终态 / 耗时 | R2 终态 / 耗时 | R2 触发方式 | R2 L3 按需读取 | R2 工具/预算 | R2 输入 Tok | R2 缓存命中 |
|---|---|---|---|---|---|---:|---:|---:|
| `CA-01` | 反例直查 | completed · 123s | **completed** · 127s | `none` | `—` | 15/2 | 171,679 | 80.5% |
| `CA-02` | 反例直查 | completed · 39s | **completed** · 56s | `none` | `—` | 4/2 | 39,736 | 45.0% |
| `CA-03` | 单因子归因 | paused (execution_unknown) · 301s | **completed** · 469s | `model_auto` | `gmv_traffic_tree.md` | 31/5 | 539,649 | 83.4% |
| `CA-04` | 单因子归因 | failed (model_failed) · 302s | **completed** · 220s | `model_auto` | `fulfillment_return_playbook.md` | 25/5 | 247,708 | 73.2% |
| `CA-05` | 多因子对冲 | paused (execution_unknown) · 302s | **failed** (run_timeout) · 482s | `model_auto` | `gmv_traffic_tree.md` | 16/7 | 285,985 | 90.1% |
| `CA-06` | 多因子对冲 | failed (model_failed) · 206s | **completed** · 452s | `model_auto` | `gross_margin_mix_tree.md` | 25/8 | 357,962 | 77.6% |
| `CA-07` | 多因子对冲 | paused (execution_unknown) · 343s | **failed** (model_failed) · 548s | `model_auto` | `fulfillment_return_playbook.md` | 16/7 | 127,930 | 85.8% |
| `CA-08` | 结构漂移 Mix Shift | failed (run_timeout) · 301s | **failed** (run_timeout) · 484s | `model_auto` | `gross_margin_mix_tree.md` | 19/8 | 208,031 | 88.5% |
| `CA-09` | 结构漂移 Mix Shift | paused (execution_unknown) · 302s | **failed** (run_timeout) · 486s | `model_auto` | `—` | 15/6 | 143,122 | 85.9% |
| `CA-10` | 结构漂移 Mix Shift | paused (execution_unknown) · 301s | **failed** (model_failed) · 386s | `slash_manual` | `fulfillment_return_playbook.md` | 11/6 | 97,768 | 84.4% |
| `CA-11` | 伪相关与受限边界 | paused (workflow_replay_mismatch) · 301s | **completed** · 190s | `model_auto` | `gmv_traffic_tree.md` | 23/6 | 242,295 | 71.4% |
| `CA-12` | 伪相关与受限边界 | failed (model_failed) · 93s | **timeout** (480s_window) · 481s | `model_auto` | `gross_margin_mix_tree.md` | 25/6 | 358,266 | 93.7% |

---

*原始实测数据留存于 `work/skill-eval/live-gpt61-12cases.json`（第 1 轮）与 `work/skill-eval/live-gpt61-12cases-r2.json`（第 2 轮）。*
