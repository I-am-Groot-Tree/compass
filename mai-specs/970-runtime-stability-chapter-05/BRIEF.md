# 970: 作业二 · Agent Run 稳定性诊断与改进

| 项         | 值                            |
| ---------- | ----------------------------- |
| Phase      | dev                           |
| Profile    | standard                      |
| 优先级     | P1                            |
| 负责人     | yimeng                        |
| 涉及子系统 | Agent Runtime、作业评测与报告 |

## 一句话描述

从第五篇基线复现运行、取消与恢复异常，以同一组真实 HTTP 用例对照工程改动。

## 背景

作业二要求保存完整 SDD、三至五项问题证据和前后评测，并公开静态报告。

## 关键决策

优先修复事件重连和恢复命令重试。列表 N+1 单列诊断。需求与 AC 维护在 [PRD](spec/PRD.md)，变更和评测分别见[设计](design/TECH_DESIGN.md)与[测试计划](test/TEST_PLAN.md)。

## 上下文索引

- [素材索引](context/_INDEX.md)
