# MCP 网关主数据库（`mcp-gateway/main`）

Owner 为 `apps/mcp-gateway`，key 为 `mcp-gateway/main`；PostgreSQL 17，数据库标记 `compass:mcp-gateway/main`，业务 schema `gateway`，版本账本 schema `gateway_meta`。历史 SQL 在共享后不可修改。

迁移唯一源为 [migrations/0001_gateway_foundation.sql](migrations/0001_gateway_foundation.sql)。完整与增量 SQL 由受管工具生成并校验零漂移：[bootstrap.sql](sql/bootstrap.sql) · [empty → 0001_gateway_foundation](sql/upgrades/empty__0001_gateway_foundation.sql) · [manifest.json](sql/manifest.json)。

## 角色与最小权限隔离

- `compass_gateway_owner`：`NOLOGIN` 对象所有者。
- `compass_gateway_migrator`：迁移与种子写入登录角色（读取 `MCP_GATEWAY_MIGRATION_DATABASE_URL`）。
- `compass_gateway_runtime`：运行期受限角色（读取 `MCP_GATEWAY_DATABASE_URL`）。对 `gateway.tool_audit_log` 与 `gateway.lifecycle_events` 仅持有 `SELECT, INSERT` 权限，无 `UPDATE`、`DELETE`、`TRUNCATE` 权限。
- 首次本地初始化读取 `MCP_GATEWAY_PROVISION_DATABASE_URL`，运行进程不持有供应或迁移凭据。

## 受管命令

从 Compass 根目录执行：

```bash
pnpm db:provision -F mcp-gateway
pnpm db:migrate -F mcp-gateway
pnpm db:sql -F mcp-gateway
pnpm db:sql:check -F mcp-gateway
pnpm db:apply-sql -F mcp-gateway -- --from empty --to 0001_gateway_foundation
pnpm db:seed -F mcp-gateway
```

## 备份与恢复

使用 `pg_dump --schema=gateway --schema=gateway_meta` 备份到受控目录，向新供应的同所有权数据库执行 `pg_restore`，核验 `0001_gateway_foundation` 源摘要、数据完整性与 `compass_gateway_runtime` 只追加权限，断开旧会话后切换连接并重启服务，保留旧库备查。
