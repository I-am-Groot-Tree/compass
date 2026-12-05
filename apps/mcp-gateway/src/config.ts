export interface GatewayConfig {
  port: number;
  host: string;
  publicUrl: string;
  databaseUrl: string;
  serviceSecret: string;
  encryptionKeyHex: string;
  allowedOrigins: ReadonlySet<string>;
  localFixtureOrigins: ReadonlySet<string>;
  enforceAllowlist: boolean;
  redteamSimulationEnabled: boolean;
  agentApiUrl: string | null;
  agentServiceToken: string | null;
}

function parseOrigins(raw: string | undefined): Set<string> {
  const result = new Set<string>();
  if (!raw) return result;
  for (const item of raw.split(",")) {
    const trimmed = item.trim().replace(/\/+$/, "");
    if (trimmed) result.add(trimmed);
  }
  return result;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): GatewayConfig {
  const port = Number(env.MCP_GATEWAY_PORT ?? env.PORT ?? "8105");
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid MCP_GATEWAY_PORT");
  }
  const host = env.HOSTNAME ?? "127.0.0.1";
  const publicUrl = (env.MCP_GATEWAY_PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/+$/, "");
  const databaseUrl = env.MCP_GATEWAY_DATABASE_URL ?? "";
  const serviceSecret = env.MCP_GATEWAY_SERVICE_SECRET ?? "";
  const encryptionKeyHex = env.MCP_GATEWAY_ENCRYPTION_KEY ?? "";

  const localOrigin = `http://127.0.0.1:${port}`;
  const localFixtureOrigins = parseOrigins(env.MCP_GATEWAY_LOCAL_FIXTURE_ORIGINS);
  localFixtureOrigins.add(localOrigin);
  localFixtureOrigins.add(`http://localhost:${port}`);

  const allowedOrigins = parseOrigins(env.MCP_GATEWAY_ALLOWED_ORIGINS);
  const enforceAllowlist = env.MCP_GATEWAY_ENFORCE_ALLOWLIST !== "false";
  const redteamSimulationEnabled = env.MCP_GATEWAY_REDTEAM_SIMULATION_ENABLED === "true";

  return {
    port,
    host,
    publicUrl,
    databaseUrl,
    serviceSecret,
    encryptionKeyHex,
    allowedOrigins,
    localFixtureOrigins,
    enforceAllowlist,
    redteamSimulationEnabled,
    agentApiUrl: env.AGENT_API_URL ? env.AGENT_API_URL.replace(/\/+$/, "") : null,
    agentServiceToken: env.COMPASS_AGENT_SERVICE_TOKEN || null,
  };
}
