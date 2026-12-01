# 第 29 课 Skill Eval（实库反推金标准评测套件）

本目录属于测试资产，生产源码与公开 Run 请求均不导入它，Python wheel 只打包 `src/compass_agent`。

## 构建原则

`dataset.json` 中的全部 12 个标准 Case 均基于 Compass 正式零售数据包 `data/retail/compass-retail.sql`（release `diagnostic-v3-20261019`，`tenant_id=101`，时区 `Asia/Shanghai`，知识截止 `available_at <= '2026-04-01T00:00:00+08'`）经四步闭环反向生成：

1. **实库全景探索与假设提出**；
2. **多路径 SQL 与 Python 交叉验证**；
3. **三重校验锁定金标准（Gold Standard）**；
4. **反向定义业务提问与最优路径 SOP 期望**。

Skill 调优的本质在于围绕这套实库金标准 Benchmark 持续迭代，收敛出覆盖该类经营异动诊断任务的**全局最优路径 SOP**（准确、高效、可靠）。

## 校验命令

在 Compass 根目录执行：

```bash
# 1. 对真实 PostgreSQL 零售库逐项复算并校验 dataset.json 全部金标准数值
uv run --locked --package compass-agent python -m tests.skill_eval.verify_ground_truth \
  --dbname compass_retail_student_diagnostic_v3 --schema retail_course

# 2. 运行离线数据集契约与三维十项指标单测
uv run --locked --package compass-agent pytest apps/agent/tests/skill_eval/test_skill_eval_metrics.py -q

# 3. 执行 v0_none / v1_monolithic / v2_progressive 三组对照评测并生成 JSON 报告
PYTHONPATH=apps/agent uv run --locked --package compass-agent python -m tests.skill_eval.runner \
  --mode offline --out work/skill-eval/offline-report.json
```
