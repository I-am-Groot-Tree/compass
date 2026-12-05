import pg from "pg";
import { fileURLToPath } from "node:url";
import { cli, connectionUrl } from "./db-common.mjs";
import { CredentialVault } from "../src/security/credential-vault.ts";
import { seedBuiltinDataScenarioServers } from "../src/bootstrap-defaults.ts";

export async function runSeed() {
  const dbUrl = process.env.MCP_GATEWAY_DATABASE_URL
    ? connectionUrl("MCP_GATEWAY_DATABASE_URL")
    : connectionUrl("MCP_GATEWAY_MIGRATION_DATABASE_URL");
  const encryptionKey =
    process.env.MCP_GATEWAY_ENCRYPTION_KEY ??
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const serviceSecret =
    process.env.MCP_GATEWAY_SERVICE_SECRET ?? "compass_mcp_gateway_service_local_only";
  const publicUrl = process.env.MCP_GATEWAY_PUBLIC_URL ?? "http://127.0.0.1:8105";

  const pool = new pg.Pool({ connectionString: dbUrl, max: 2 });
  try {
    const vault = new CredentialVault(encryptionKey, serviceSecret);
    const summary = await seedBuiltinDataScenarioServers(pool, vault, publicUrl);
    return summary;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  cli(async () => {
    const result = await runSeed();
    console.log(JSON.stringify({ status: "ok", ...result }));
  });
