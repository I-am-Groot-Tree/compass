import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const revisions = ["0001_gateway_foundation"];
export const revision = revisions.at(-1);
export const databaseRoot = new URL("../db/main/", import.meta.url);
export const migrationDirectory = fileURLToPath(new URL("migrations/", databaseRoot));
export const provisionLockKey = "965000";
export const lockKey = "965001";
export const databaseMarker = "compass:mcp-gateway/main";
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
export const identifier = (value) => `"${String(value).replaceAll('"', '""')}"`;

export async function loadRevision(id = revision) {
  if (!revisions.includes(id)) throw new Error("Unknown migration revision");
  const path = new URL(`migrations/${id}.sql`, databaseRoot);
  const bytes = await readFile(path);
  const text = bytes.toString("utf8");
  const segments = text.split(/^-- (?:Up|Down) Migration\s*$/m);
  if (
    segments.length !== 3 ||
    !text.includes("-- Up Migration") ||
    !text.includes("-- Down Migration")
  )
    throw new Error("Invalid migration markers");
  return { id, path: fileURLToPath(path), sha256: hash(bytes), up: segments[1].trim() };
}

export function connectionUrl(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw new Error("PostgreSQL URL required");
  if (
    name !== "MCP_GATEWAY_PROVISION_DATABASE_URL" &&
    !/^\/compass_mcp_gateway(?:_[a-z0-9_]+)?$/.test(url.pathname)
  )
    throw new Error("Refusing a non-MCP-Gateway database target");
  return value;
}

export async function connectManaged(url = connectionUrl("MCP_GATEWAY_MIGRATION_DATABASE_URL")) {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const {
      rows: [db],
    } = await client.query(
      "SELECT current_database() AS name, shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname=current_database()",
    );
    if (!/^compass_mcp_gateway(?:_[a-z0-9_]+)?$/.test(db.name) || db.marker !== databaseMarker)
      throw new Error("Unregistered MCP Gateway database target");
    await client.query("SET ROLE compass_gateway_owner");
    await client.query(
      "SET lock_timeout='5s'; SET statement_timeout='30s'; SET search_path=gateway,pg_catalog",
    );
    return client;
  } catch (error) {
    await client.end();
    throw error;
  }
}

export async function withMigrationLock(work, url) {
  const client = await connectManaged(url);
  try {
    await client.query("SELECT pg_advisory_lock($1::bigint)", [lockKey]);
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function inspectVersion(client) {
  const unexpected = await client.query(
    `SELECT nspname FROM pg_namespace WHERE nspname NOT IN ('public','gateway','gateway_meta','information_schema') AND nspname NOT LIKE 'pg_%'
     UNION ALL SELECT n.nspname||'.'||c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','gateway','gateway_meta') AND c.relkind IN ('v','m','f')
     UNION ALL SELECT n.nspname||'.'||p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','gateway','gateway_meta')`,
  );
  if (unexpected.rows.length) throw new Error("Unknown database objects; refusing migration");
  const { rows: tables } = await client.query(
    "SELECT schemaname,tablename FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY schemaname,tablename",
  );
  const names = tables.map((t) => `${t.schemaname}.${t.tablename}`);
  if (names.length === 0) return "empty";
  if (names.length === 1 && names[0] === "gateway_meta.pgmigrations") {
    const { rows } = await client.query("SELECT * FROM gateway_meta.pgmigrations");
    if (rows.length === 0) return "empty";
  }
  if (
    !names.includes("gateway_meta.pgmigrations") ||
    !names.includes("gateway_meta.migration_source")
  )
    throw new Error("Unknown database objects; refusing migration");
  const { rows: ledger } = await client.query(
    "SELECT name FROM gateway_meta.pgmigrations ORDER BY id",
  );
  const { rows: sources } = await client.query(
    "SELECT revision,sha256 FROM gateway_meta.migration_source ORDER BY revision",
  );
  if (!ledger.length || ledger.length > revisions.length || sources.length !== ledger.length)
    throw new Error("Migration history or source checksum mismatch");
  for (let i = 0; i < ledger.length; i++) {
    const source = await loadRevision(revisions[i]);
    if (
      ledger[i].name !== source.id ||
      sources[i].revision !== source.id ||
      sources[i].sha256 !== source.sha256
    )
      throw new Error("Migration history or source checksum mismatch");
  }
  const expected = [
    "access_tokens",
    "approval_proposals",
    "lifecycle_events",
    "marketing_campaigns_state",
    "mcp_servers",
    "mcp_tool_policies",
    "mcp_tools",
    "ops_tickets_state",
    "security_alerts",
    "tool_audit_log",
    "workspace_bindings",
  ]
    .map((name) => `gateway.${name}`)
    .concat(["gateway_meta.migration_source", "gateway_meta.pgmigrations"])
    .sort();
  if (JSON.stringify(names) !== JSON.stringify(expected))
    throw new Error("Unknown database objects; refusing migration");
  return ledger.at(-1).name;
}

export function sourceRecordSql(source) {
  return `INSERT INTO gateway_meta.migration_source(revision,sha256) VALUES (${literal(source.id)},${literal(source.sha256)});`;
}

export function cli(main) {
  main().catch((error) => {
    console.error(
      error.code
        ? `MCP Gateway database operation failed (${error.code}).`
        : String(error.message).replace(/postgres(?:ql)?:\/\/\S+/g, "[redacted]"),
    );
    process.exitCode = 1;
  });
}
