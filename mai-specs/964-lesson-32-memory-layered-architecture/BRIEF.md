# 964: 第 32 课｜Memory 分层架构与独立服务边界

| 项         | 值                                           |
| ---------- | -------------------------------------------- |
| Phase      | done                                         |
| Profile    | standard                                     |
| 优先级     | P1                                           |
| 负责人     | andy                                         |
| 目标日期   | 待填                                         |
| 涉及子系统 | apps/memory, apps/agent, apps/web, contracts |

## 一句话描述

启用独立 apps/memory 服务底座（PostgreSQL + pgvector 独立逻辑库、业务有效期、记录时间及多作用域数据模型），建立 MemoryServiceClient 跨服务契约与租户隔离校验，在 Agent 既有消息上构建近期提问窗口，并收敛 Web 记忆页面。

## 背景

前七篇已完成 LLM Runtime、Agent Runtime、PromptOps、语义层、企业知识库、长任务 Goal、插件与 Skill 体系，但跨会话缺少独立可治理的记忆底座。本课作为第八篇首课，先确立企业级持久化资产六分法与短中长三层记忆边界，将 apps/memory 从健康检查脚手架升级为独立存储与契约底座，为第 33–35 课的写入、召回与 MemoryOps 自进化打好基础。

## 关键决策

- 采用 `standard` 规格推进 SDD 流程，以 [产品需求规格（PRD）](spec/PRD.md) 作为本课功能范围与验收标准（AC-01～AC-07）的唯一有效维护源。
- 第 32 课定位于 **Walking Skeleton（架构全貌定型 + 最小可演示实现）**：短期近期 `userPrompt` 窗口由 `apps/agent` 实时查询既有消息表 + Redis 旁路容错缓存承载（含单条 ≤ 240 字头尾裁剪与四区块/2800 Tokens 总预算，零新表、删会话即刻失效）；独立 `apps/memory` 收敛为极简 **1 表 `memory_items`**，坚持“低误伤门禁、缺参自动补默认 TTL、多级兜底检索、1500ms Fail-Open 降级”保障任务成功率，配套 4 个最小端点、3 个正交工具与 Web 3 页收敛；深度能力留给第 33–35 课。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（Walking Skeleton 有效需求与 AC-01～AC-07）
- [设计评审报告](review/design_review.md)（MVP 复审：减法清单、保留底线与补齐项）
- [技术方案](design/TECH_DESIGN.md)（Walking Skeleton MVP 版 · [审阅版 HTML](design/TECH_DESIGN.html)）

## 实施与验收

- `memory/main` 的发布、幂等迁移、确定性 SQL 和恢复步骤见[数据库说明](../../apps/memory/db/main/README.md)。
- 三个 Chat 工具、模型消息拼装和旧快照升级见 [Agent 运行说明](../../apps/agent/README.md#第-32-课跨会话记忆)。实现采用方案首页及 §2.3.2–2.3.3 的最终参数；旧图示中的 800ms、1400 Tokens 和四类硬拦截沿用了早期草案。
- [代码评审](review/code_review.md)及[端到端验收](test/TEST_PLAN.md)记录本次结果。

2026-12-06 完成 AC-01 至 AC-07。普通 Chat 四轮用时 177.981 秒，另用两位用户验证了共享审批与读取。代码评审的三项 P1 均已修复并复验。全仓检查、构建和 Memory smoke 均通过。
