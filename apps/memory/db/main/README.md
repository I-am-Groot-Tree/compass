# Memory / main 数据库

Owner 为 `apps/memory`，逻辑库为 `compass_memory`。首个版本 `0000 → 0001_memory_foundation` 创建一张业务表 `memory_items`，pgvector 预留列为 `vector(1536)`。短期提问继续使用 Agent 消息表。本库在租户、工作区、个人或共享作用域内保存中长期记忆、业务有效期和实际记录时间。

## 供应与发布

1. 从项目根目录的 `.env.example` 配置独立的三条 PostgreSQL URL。供应管理员使用 `MEMORY_PROVISION_DATABASE_URL`，迁移角色 `compass_memory_migrator` 使用 `MEMORY_MIGRATION_DATABASE_URL`，运行角色 `compass_memory_runtime` 使用 `MEMORY_DATABASE_URL`。
2. 运行 `pnpm db:provision -F memory`。本地供应在同一 PostgreSQL 17 实例创建自己的库与角色，标记 owner，撤销公共建表和临时对象权限，并用管理员安装 pgvector 扩展。重复供应保留已有密码与数据。
3. 运行 `pnpm db:migrate -F memory`。工具使用事务 advisory lock，核验库标记、当前版本和迁移文件摘要，执行唯一的 [Alembic revision](migrations/versions/0001_memory_foundation.py)。运行角色可查询、插入业务条目，仅可更新状态和更新时间，并只读版本表。
4. 启动 Memory 后访问 `/readyz`，收到 `stage=foundation` 再接入 Agent。所有应用请求通过独立服务契约读写。

## 可复现 SQL 与恢复

[交付清单](sql/manifest.json) 登记版本、源摘要、完整与增量 SQL 摘要。使用 `pnpm db:sql -F memory` 重生成，`pnpm db:sql:check -F memory` 检查字节一致性。供应后的空库可以用下列任一入口安装。

```bash
pnpm db:apply-sql -F memory
pnpm db:apply-sql -F memory -- --from 0000 --to 0001_memory_foundation
```

第一个入口回放 [bootstrap.sql](sql/bootstrap.sql)，第二个核验指定起点并回放[首期增量](sql/upgrades/0000__0001_memory_foundation.sql)。首次发布前持久库起点为空。通常先停写并保留原库，将服务切回上一版本；需要清除新增表时先用 PostgreSQL 17 `pg_dump` 备份并核对文件。在已停写且已备份的库，显式配置迁移 URL 后从项目根运行 `uv run --locked python apps/memory/scripts/database.py downgrade`，将删除业务表和本应用版本记录。恢复先在专用库供应并迁移，再用 `pg_restore --data-only` 恢复 `memory_items` 数据，核对版本、行数与条目内容后切换连接。

## 验证

`pnpm test:integration -F memory` 使用 `MEMORY_TEST_ADMIN_URL` 及独立的 `MEMORY_TEST_MIGRATION_DATABASE_URL`、`MEMORY_TEST_DATABASE_URL`。后两者指向同一 `compass_memory_test_<名称>` 并沿用该测试实例的 Memory 角色凭据。测试给库名追加随机后缀，创建并清理自己的临时库。使用与服务端兼容的 `pg_dump` 和 `pg_restore`；设置 `MEMORY_TEST_PG_CONTAINER` 可直接调用该 PostgreSQL 容器内的工具。覆盖空库迁移、SQL 两种回放和结构比对、重复执行、错误版本、运行 DDL 权限、降级与数据恢复，以及真实多租户读写和有效期。
