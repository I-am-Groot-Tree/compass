import { serve } from "@hono/node-server";
import pg from "pg";
import { createGatewayApp } from "./app.ts";
import { loadConfig } from "./config.ts";

async function main() {
  const config = loadConfig(process.env);
  if (!config.databaseUrl) {
    throw new Error("MCP_GATEWAY_DATABASE_URL is required to start @compass/mcp-gateway");
  }
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 16,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  const gateway = createGatewayApp(pool, config);
  // Idempotently ensure the 3 default data-scenario MCP servers are registered when DB is already migrated
  try {
    const mig = await pool.query(
      "SELECT 1 FROM gateway_meta.pgmigrations WHERE name = '0001_gateway_foundation'",
    );
    if (mig.rows.length > 0 && config.encryptionKeyHex && config.serviceSecret) {
      await gateway.ensurePresetsSeeded();
    }
  } catch {
    // Database may not be migrated yet; /readyz will accurately report 503 without crashing /healthz
  }

  const server = serve(
    {
      fetch: gateway.app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      console.log(`Compass MCP Gateway listening on http://${info.address}:${info.port}`);
    },
  );

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close();
    await pool.end().catch(() => {});
  }
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
