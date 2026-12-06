---
id: lesson-32-outline
title: 第 32 课：Memory 分层架构与独立服务边界——Go/No-Go、短中长三层模型与存储选型
type: lesson-outline
scope: lesson-32
status: active
owner: course-author
updated: 2026-12-01
curriculum_version: v5
course_track: formal
outline_refinement_status: pending
outline_approved_at:
source_outline: course/curriculum/v5/chapter8_outline_replan.md
source_commit: uncommitted
source_section: "第八篇：Agent Memory 架构选型与治理篇——构建独立记忆服务，让 DataAgent 推理更高效、回答更聪明 / 第 32 课：Memory 分层架构与独立服务边界——Go/No-Go、短中长三层模型与存储选型"
extracted_at: 2026-12-01
---

# 第 32 课单课大纲：Memory 分层架构与独立服务边界——Go/No-Go、短中长三层模型与存储选型

本文件是本课唯一大纲。原文区由脚手架从已登记总大纲逐字抽取，不得改写；页级大纲区由 `geektime-lesson-outline-refiner` 与课程负责人协同打磨，明确批准后才可进入 Research。

> 来源可追溯提示：源大纲 `course/curriculum/v5/chapter8_outline_replan.md` 当前状态为 `uncommitted`，提交后应按需锁定来源快照。

## 总大纲原文快照

<!-- SOURCE_EXCERPT_START -->
## **第 32 课：Memory 分层架构与独立服务边界——Go/No-Go、短中长三层模型与存储选型**

**本课目标：** 先用 Go/No-Go 框架判断 DataAgent 哪些跨会话需求真正需要长期记忆，彻底厘清企业级持久化资产六分法与 DataAgent 短期、中期、长期三层记忆定义，并完成独立 `apps/memory` 服务的架构选型与数据模型落地。

### **核心教学内容（技术拆解）**

1. **Memory Go/No-Go 决策与企业级持久化资产六分法：** 明确不同持久化信息的归属边界——全局角色与行为指令归 PromptOps（L21）、官方指标口径与血缘归语义层（L22）、制度与公告长文档归企业知识库（L23）、单次超长任务进度归 Goal & Progress Ledger（L25）、团队看板/流程硬规范归 Skill `learned/`（L30）、跨会话的“人、阶段性业务背景、历史决策与分析捷径”归独立 `apps/memory`。只有跨会话复用价值可验证且更新、权限、纠错、删除责任明确时，才引入长期记忆。
2. **DataAgent 短期、中期、长期三层记忆模型：**
   - **短期记忆（Working Memory + Recent Focus）：** 包含两层——① 单次 Session/Run 内的对话现场、当前工具结果与压缩窗口（归 `apps/agent` L19/L24）；② 吸收 ChatGPT 实战经验的 **Recent User Prompts（跨会话近期关注窗口）**：默认将用户最近 N 条高信号提问（原句或轻量摘要）注入上下文，以极低成本捕捉“用户最近几天正在持续琢磨什么主题”。
   - **中期记忆（Mid-term / Temporal & Task Memory）：** 单 Goal 跨窗口进度由 L25 进度账本承担；跨 Session 的**带 TTL 阶段性业务例外**（如“Q4 华南仓搬迁导致履约波动，有效期至 12 月底”）与**进行中的经营行动追踪**由 `apps/memory` 承载，到期自动降权或归档。
   - **长期记忆（Long-term Persistent Memory）：** 跨周期稳定复用的用户画像与分析习惯、重要经营归因决策谱系（摘要 + 原报告 Artifact 引用）、验证过的分析路径捷径、私有业务实体别名。
3. **DataAgent 值得记的 5 类高价值对象与 4 条绝对禁区：**
   - **5 类值得记：** 用户关注域与汇报偏好、跨周期经营决策与行动追踪、带有效期的业务例外、验证过的分析下钻捷径、私有业务别名与实体关注清单。
   - **4 条绝对禁区：** 禁止存实时经营数值与原始 SQL 结果（必须实时重查）、禁止存未经语义层审批的官方指标口径修改、禁止存一次性审批授权与敏感凭据、禁止存未经验证的模型推测草稿。
4. **主流 Memory 架构路线深度选型：** 横向对比 **File-based Memory（如 `MEMORY.md`）**、**Structured DB + Vector（Mem0 类）**、**Agentic Self-Managed Memory（Letta/MemGPT 工具自读写）** 与 **Temporal Knowledge Graph（Zep/Graphiti）** 在多租户权限隔离、冲突治理、检索时延、可解释性与运维复杂度上的权衡，确定 Compass 采用“**独立服务 + PostgreSQL 关系主存 + `pgvector` 语义索引 + 实体标签 + 双轨工具/钩子**”的务实混合方案。
5. **独立 `apps/memory` 服务契约与核心数据模型：** 定义 `MemoryItem` 契约——`memory_type`、`scope`（`user / workspace / tenant`）、`entity_tags`、`confidence`、`source_type`、`source_run_id / artifact_id`、**Bi-temporal 双时间轴**（`valid_from / valid_to` 业务有效窗 + `recorded_at` 系统记录时间）、`status`（`candidate / active / superseded / archived / deleted`）及租户隔离不变量。

### **产品落地与 Compass 实践要点**

- **产品规划与页面收敛：** 明确 Compass 记忆控制面信息架构——个人侧点亮 **「个人设置 → 我的记忆 (`settings/memory`)」**，管理侧聚焦 **「记忆与资产 → 记忆候选 (`admin/memory/candidates`)」** 与 **「记忆治理 (`admin/memory/memories`)」**，将原空页中已归属 L23/L25/L30 的文件与产物模块从记忆篇范围清晰剥离。
- **Compass 工程落地：**
  - 输出 **Memory Go/No-Go 与独立服务拓扑 ADR**，说明为何启用独立 `apps/memory` 服务而非耦合进 `apps/agent` 数据库。
  - 将 [apps/memory](../../../learner-kit/code/compass/apps/memory/README.md) 从 `/healthz` 脚手架升级为带独立 PostgreSQL Schema、`pgvector` 扩展、Alembic 迁移与租户鉴权中间件的真实服务底座。
  - 在 `apps/agent` 中实现 `MemoryServiceClient` 与近期 `userPrompt` 窗口读取接口，打通跨服务契约测试。

### **验收标准**

| 验收维度 | 验收要求 |
| --- | --- |
| 资产边界清晰 | 给出六类持久化资产的归属判定矩阵，与 L21/L22/L23/L25/L30 零职责冲突 |
| 三层模型完备 | 明确定义短期（含近期 `userPrompt` 窗口）、中期（带 TTL 例外与行动追踪）、长期记忆的载体与流转 |
| 服务独立运行 | `apps/memory` 拥有独立 DB Schema 与迁移，通过健康检查、租户隔离与契约测试 |
| 架构决策可证 | 输出 Memory Go/No-Go ADR，清晰记录候选路线对比、放弃原因与演进触发条件 |

**本课交付：** Memory Go/No-Go 与服务拓扑 ADR、企业级持久化资产六分法矩阵、独立 `apps/memory` 数据模型与迁移脚本、`MemoryServiceClient` 跨服务契约。
<!-- SOURCE_EXCERPT_END -->

## 定稿页级大纲

> 当前状态：`pending`。等待人工协同打磨到“Part—内容页标题—主讲内容”粒度。
