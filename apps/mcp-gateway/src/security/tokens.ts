import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";

export const GATEWAY_MCP_AUDIENCE = "compass-mcp-gateway:/mcp";

export interface VerifiedSubject {
  tenantId: string;
  workspaceId: string;
  userId: string;
  actorLabel: string;
  roles: readonly string[];
  scopes: readonly string[];
  callerRole: "root" | "subagent" | "scheduler" | "external";
  sourceKind: "compass_run" | "mcp_app" | "external_harness";
  traceId: string;
  runId?: string;
  sessionId?: string;
  tokenId?: string;
}

export interface GatewayOboClaims {
  iss: "compass-agent" | "compass-web";
  aud: typeof GATEWAY_MCP_AUDIENCE;
  tenantId: string;
  workspaceId: string;
  userId: string;
  actorLabel: string;
  roles: string[];
  scopes?: string[];
  callerRole?: "root" | "subagent" | "scheduler";
  sourceKind: "compass_run" | "mcp_app";
  traceId?: string;
  runId?: string;
  sessionId?: string;
  iat: number;
  exp: number;
}

export function hashAccessToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function generateControlledAccessToken(
  clientKind: "compass_workspace" | "external_ide" | "collab_bot",
): { rawToken: string; tokenPrefix: string; tokenSha256: string } {
  const tag =
    clientKind === "compass_workspace" ? "ws" : clientKind === "collab_bot" ? "bot" : "ide";
  const randomPart = randomBytes(20).toString("hex");
  const rawToken = `cgw_live_${tag}_${randomPart}`;
  const tokenPrefix = `cgw_live_${tag}_${randomPart.slice(0, 4)}`;
  return {
    rawToken,
    tokenPrefix,
    tokenSha256: hashAccessToken(rawToken),
  };
}

export function signGatewayOboToken(
  serviceSecret: string,
  input: Omit<GatewayOboClaims, "aud" | "iat" | "exp">,
  ttlSeconds = 300,
): string {
  if (!serviceSecret) throw new Error("MCP_GATEWAY_SERVICE_SECRET is required");
  const now = Math.floor(Date.now() / 1000);
  const claims: GatewayOboClaims = {
    ...input,
    aud: GATEWAY_MCP_AUDIENCE,
    iat: now,
    exp: now + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const sig = createHmac("sha256", serviceSecret).update(encoded, "ascii").digest("hex");
  return `cgw_obo_${encoded}.${sig}`;
}

export function verifyGatewayOboToken(rawToken: string, serviceSecret: string): VerifiedSubject {
  if (!serviceSecret) throw new Error("Service secret unavailable");
  const body = rawToken.slice("cgw_obo_".length);
  const dot = body.indexOf(".");
  if (dot <= 0) throw new Error("Invalid OBO token format");
  const encoded = body.slice(0, dot);
  const sigHex = body.slice(dot + 1);
  const expectedSig = createHmac("sha256", serviceSecret).update(encoded, "ascii").digest();
  const actualSig = Buffer.from(sigHex, "hex");
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    throw new Error("Invalid OBO signature");
  }
  const claims = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as GatewayOboClaims;
  const now = Math.floor(Date.now() / 1000);
  if (
    claims.aud !== GATEWAY_MCP_AUDIENCE ||
    !["compass-agent", "compass-web"].includes(claims.iss) ||
    claims.exp <= now ||
    claims.iat > now + 30 ||
    !claims.tenantId ||
    !claims.workspaceId ||
    !claims.userId
  ) {
    throw new Error("Invalid or expired OBO claims");
  }
  return {
    tenantId: claims.tenantId,
    workspaceId: claims.workspaceId,
    userId: claims.userId,
    actorLabel: claims.actorLabel || "Compass User",
    roles: Array.isArray(claims.roles) && claims.roles.length > 0 ? claims.roles : ["analyst"],
    scopes: Array.isArray(claims.scopes) && claims.scopes.length > 0 ? claims.scopes : ["*"],
    callerRole: claims.callerRole ?? "root",
    sourceKind: claims.sourceKind,
    traceId: claims.traceId || `tr_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
    runId: claims.runId,
    sessionId: claims.sessionId,
  };
}

export async function authenticateMcpBearer(
  pool: Pool,
  authHeader: string | undefined,
  serviceSecret: string,
): Promise<{ ok: true; subject: VerifiedSubject } | { ok: false; reason: string }> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { ok: false, reason: "Missing Bearer token" };
  }
  const rawToken = authHeader.slice("Bearer ".length).trim();
  if (!rawToken) {
    return { ok: false, reason: "Empty Bearer token" };
  }
  if (rawToken.startsWith("cgw_obo_")) {
    try {
      return { ok: true, subject: verifyGatewayOboToken(rawToken, serviceSecret) };
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : "Invalid OBO token" };
    }
  }
  if (!rawToken.startsWith("cgw_live_")) {
    return { ok: false, reason: "Unrecognized token prefix" };
  }
  const digest = hashAccessToken(rawToken);
  const { rows } = await pool.query(
    `SELECT id, tenant_id, workspace_id, bound_user_id, actor_display_name,
            roles, scopes, expires_at, revoked_at
       FROM gateway.access_tokens
      WHERE token_sha256 = $1`,
    [digest],
  );
  const row = rows[0];
  if (!row) {
    return { ok: false, reason: "Unknown access token" };
  }
  if (row.revoked_at !== null) {
    return { ok: false, reason: "Access token has been revoked" };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: false, reason: "Access token has expired" };
  }
  void pool
    .query("UPDATE gateway.access_tokens SET last_used_at = NOW() WHERE id = $1", [row.id])
    .catch(() => {});
  return {
    ok: true,
    subject: {
      tenantId: row.tenant_id as string,
      workspaceId: row.workspace_id as string,
      userId: row.bound_user_id as string,
      actorLabel: row.actor_display_name as string,
      roles: (row.roles as string[]) ?? [],
      scopes: (row.scopes as string[]) ?? [],
      callerRole: "external",
      sourceKind: "external_harness",
      traceId: `tr_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      tokenId: row.id as string,
    },
  };
}
