# Memory

Compass 独立记忆服务采用 FastAPI 与 PostgreSQL 17 + pgvector。当前版本在 `memory/main` 保存用户偏好、经营例外、行动追踪、决策结论、分析捷径与实体别名。Agent 负责短期近期提问、上下文拼装和工具调用。

从 Compass 根目录运行：

```bash
pnpm db:provision -F memory
pnpm db:migrate -F memory
pnpm dev -F memory        # http://127.0.0.1:8103/docs
pnpm lint -F memory
pnpm typecheck -F memory
pnpm test -F memory
pnpm build -F memory
```

`/healthz` 返回进程状态，`/readyz` 读取 pgvector、业务表及 Alembic 版本。运行连接为 `MEMORY_DATABASE_URL`，服务令牌为两端相同的 `COMPASS_MEMORY_INTERNAL_TOKEN`。供应、SQL 回放与恢复见[数据库操作说明](db/main/README.md)。

## 内部记忆接口

四个接口统一使用前缀 `/internal/v1/memory`。请求携带 `X-Compass-Internal-Token` 和 `X-Compass-Tenant-Id`、`X-Compass-Workspace-Id`、`X-Compass-User-Id`。身份或作用域不完整时分别返回 401、403。运行服务只读自己的连接配置。Agent 在主对话确认单条记忆可共享后才提交工作区写入。共享记忆供同租户、同工作区使用，创建者可以显式遗忘。遗忘执行器通过内部 `created_by_me=true` 在检索匹配和截取前限定创建者；普通检索包括当前用户可见的共享记忆。

| 方法及路径           | 行为                                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /preload`       | 在同一快照返回最多 8 条偏好和 8 条生效中的经营例外或行动跟踪。                                                                                  |
| `POST /search`       | 按可见范围、类型与有效期过滤，再依次匹配精确子串、关键词或标签、最近条目。响应含 `items` 与 `match_stage`。                                     |
| `POST /items`        | 保存显式记忆，校验类型、作用域、正文和标签。中期记忆缺省有效期为 60 天，长期默认无期限。Agent 可发送稳定的内部 `item_id` 供同一次工具调用重试。 |
| `DELETE /items/{id}` | 对当前创建者的生效条目标记软删除，返回 `deleted_count` 和 `deleted_ids`。                                                                       |

第 33–35 课继续建设异步抽取与候选确认、向量重排、治理及记忆生命周期。业务接口当前通过内网调用，用户在 Chat 中使用 Agent 的 `memory_save`、`memory_search` 和 `memory_forget`。
