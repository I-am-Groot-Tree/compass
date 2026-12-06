# 素材索引 — 964

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [chapter8_outline_replan.md](./chapter8_outline_replan.md) | md | 课程仓库第八篇重排计划 | 第八篇记忆篇四课总体规划，定义短中长三层记忆（含近期 userPrompt 窗口与回答末尾受控关联延展）、独立 apps/memory 服务边界与跨周期贯穿主线。 | 2026-12-03 | — |
| [lesson_outline.md](./lesson_outline.md) | md | 课程仓库第 32 课单课大纲（冻结原文快照） | 第 32 课初始教学目标、核心技术拆解、产品落地要点与验收标准。 | 2026-12-03 | — |
| [lesson_outline_by_page.md](./lesson_outline_by_page.md) | md | 课程仓库第 32 课逐页大纲草案（23 页） | 第 32 课 23 页详细编排：PART 1 通用 Agent Memory 概念/流派/全链路技术方案，PART 2 行业共识/开源基建/企业级挑战/分场景选型，PART 3 Compass 选型与独立 Memory 服务架构。 | 2026-12-03 | — |
| [task.md](./task.md) | md | 课程仓库第 32 课任务包 | 第 32 课范围边界、待验证命题与交付要求。 | 2026-12-03 | — |

## 关键发现

- apps/memory 当前为 FastAPI 脚手架（仅 /healthz 与 /readyz），启用持久化时须按 docs/database-migrations.md 独立管理逻辑库/schema、迁移历史与运行账号，不读取 apps/agent 数据库配置。
- Compass 已落地 PromptOps（L21）、语义层（L22）、企业知识文档（L23）、长任务 Goal 账本（L25）与 Skill learned/ 文件自进化（L30），Memory 须严格与之划清边界，聚焦跨会话的用户偏好、跨周期决策追踪、带 TTL 业务例外、分析捷径、私有别名与近期 userPrompt 关注窗口。
- Web 端 page-catalog.ts 预留的记忆页面将收敛聚焦于个人侧「我的记忆（settings/memory）」与管理侧「记忆候选（admin/memory/candidates）」「记忆治理（admin/memory/memories）」三页，其余已归属 L23/L25/L30 的文档、产物与模板空页从记忆篇范围剥离。

## 开放问题

- apps/memory 独立数据库迁移与本地 Docker Compose / pnpm db:migrate -F memory 的初始化入口、账号权限及 pgvector 扩展启用的具体落地细节。
- 近期 userPrompt 滚动窗口（recent_user_prompts）的默认窗口条数上限、隐私脱敏规则与保留周期。
- apps/agent 调用 apps/memory 的 MemoryServiceClient 内部鉴权透传协议与超时降级策略。
