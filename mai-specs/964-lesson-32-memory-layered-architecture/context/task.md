# Lesson 32 任务：Memory 分层架构与独立服务边界——Go/No-Go、短中长三层模型与存储选型

## 任务来源

- 单课大纲：[`lesson_outline.md`](lesson_outline.md)
- 总大纲来源：`course/curriculum/v5/chapter8_outline_replan.md`（`uncommitted`）
- 内容版本：`v5`
- 课程轨道：`formal`

## 课程目标与边界

脚手架抽取的原文区是初始课程范围；`geektime-lesson-outline-refiner` 将在同一文件中与课程负责人协同形成页级大纲。本课聚焦第八篇第一阶段“搭记忆分层架构”，明确企业级持久化资产六分法、短/中/长三层记忆模型、主流 Memory 架构路线对比与独立 `apps/memory` 服务底座；具体写入流水线、召回重排与 MemoryOps 自进化归后续三课。

## 待验证命题

以下命题须在页级大纲批准后的 Research 阶段查证一手信源与工程基准，不得预先视为已证实结论：

1. **主流 Memory 架构对比证据**：File-based（Claude Code `MEMORY.md` 等）、Structured DB + Vector（Mem0 等）、Agentic Self-Managed（Letta/MemGPT 等）与 Temporal Knowledge Graph（Zep/Graphiti 等）在多租户隔离、延迟、冲突处理与维护成本上的真实一手架构文档与 benchmark 证据。
2. **近期 `userPrompt` 窗口（Recent Focus）实践证据**：ChatGPT 等主流产品将近期用户提问摘要/原句作为轻量近短期记忆注入上下文的公开架构细节与 Token/隐私边界。
3. **Bi-temporal 双时间轴建模**：在业务例外（带 TTL）与跨周期决策记忆场景下，双时间轴（`valid_from/valid_to` vs `recorded_at`）相比单时间戳的查询与纠错优势。
4. **独立 `apps/memory` 服务与 Compass 现状对齐**：核对 `learner-kit/code/compass/apps/memory/`、`apps/web/src/lib/page-catalog.ts` 及 `docs/database-migrations.md` 的最新契约。

## 交付要求

- 深度研究只写入 `research/synthesis.md` 和 `research/reports/`。
- 内容设计只写入 `design/slide_blueprint.md`。
- `outline_refinement_status` 未达到 `approved` 时不得开始深度研究。
- 定稿后下游不得修改 `brief/lesson_outline.md`；发现大纲与证据冲突时记录冲突并请求课程负责人决策。
