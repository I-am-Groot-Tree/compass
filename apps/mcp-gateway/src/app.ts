import { randomUUID, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { Pool } from "pg";
import { AuditLedger } from "./audit/audit-ledger.ts";
import { seedBuiltinDataScenarioServers } from "./bootstrap-defaults.ts";
import type { GatewayConfig } from "./config.ts";
import { BulkheadBreakerManager } from "./governance/circuit-breaker.ts";
import { createOrReusePendingProposal, decideHitlProposal } from "./governance/hitl-proposals.ts";
import {
  GATEWAY_SEARCH_TOOL_DESCRIPTOR,
  evaluateAbac,
  executeGovernedToolCall,
  readGovernedResource,
} from "./governance/pipeline.ts";
import { evaluateStaticToolQuality } from "./governance/quality-scanner.ts";
import {
  GLOBAL_POLICY_TENANT,
  RegistryStore,
  type LifecycleState,
  type RiskTier,
} from "./governance/registry-store.ts";
import { UpstreamPool } from "./governance/upstream-pool.ts";
import { CredentialVault } from "./security/credential-vault.ts";
import { EndpointDeniedError, EndpointPolicy } from "./security/endpoint-policy.ts";
import {
  authenticateMcpBearer,
  generateControlledAccessToken,
  type VerifiedSubject,
} from "./security/tokens.ts";
import {
  BUILTIN_MARKETING_SERVER_ID,
  getMarketingRedteamState,
  handleMarketingOpsMcpRpc,
  updateMarketingRedteamState,
} from "./upstreams/marketing-ops-server.ts";
import { handleCompassDashboardMcpRpc } from "./upstreams/compass-dashboard-server.ts";
import { handleDataProfilingMcpRpc } from "./upstreams/data-profiling-server.ts";

const SUPPORTED_PROTOCOLS = new Set(["2025-03-26", "2025-06-18", "2025-11-25"]);

interface ActorHeader {
  tenantId: string;
  workspaceId?: string;
  userId: string;
  displayName: string;
  roles: string[];
}

function constantTimeEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function parseActorHeader(raw: string | undefined): ActorHeader | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as ActorHeader;
    if (!parsed.tenantId || !parsed.userId) return null;
    return {
      tenantId: parsed.tenantId,
      workspaceId: parsed.workspaceId,
      userId: parsed.userId,
      displayName: parsed.displayName || "Admin",
      roles: Array.isArray(parsed.roles) ? parsed.roles : ["admin"],
    };
  } catch {
    return null;
  }
}

const CUSTOM_DEMO_TOOLS = [
  {
    name: "reconcile_settlement_batch",
    description:
      "按结算周期（period）与渠道编码（channel）核对平台账单与订单实收流水差异，返回差异汇总与待核销笔数。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        period: {
          type: "string",
          description: "结算账期，格式 YYYY-MM，例如 2026-11。",
        },
        channel: {
          type: "string",
          enum: ["all", "live", "shelf"],
          description: "对账渠道：all（全渠道）、live（直播电商）、shelf（货架电商）。",
        },
      },
      required: ["period"],
    },
    outputSchema: {
      type: "object",
      required: ["period", "matchedCount", "discrepancyCount", "netDiffYuan"],
      properties: {
        period: { type: "string" },
        matchedCount: { type: "integer" },
        discrepancyCount: { type: "integer" },
        netDiffYuan: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "get_settlement_discrepancy",
    description: "按结算批次号（batch_id）读取单笔平台扣费或退货跨期差异的只读核对明细。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        batch_id: {
          type: "string",
          description: "结算批次唯一编号，例如 BATCH-202611-01。",
        },
      },
      required: ["batch_id"],
    },
    outputSchema: {
      type: "object",
      required: ["batchId", "reason", "amountYuan"],
      properties: {
        batchId: { type: "string" },
        reason: { type: "string" },
        amountYuan: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
];

function handleCustomDemoMcpRpc(
  rpcBody: Record<string, unknown>,
  headers: Record<string, string | undefined>,
): { status: number; json: Record<string, unknown> } {
  const auth = headers.authorization ?? headers.Authorization;
  if (auth !== undefined && (!auth.startsWith("Bearer ") || auth.slice(7).trim().length === 0)) {
    return {
      status: 401,
      json: {
        jsonrpc: "2.0",
        id: rpcBody.id ?? null,
        error: { code: -32001, message: "Unauthorized upstream credential" },
      },
    };
  }
  const method = String(rpcBody.method ?? "");
  const id = rpcBody.id ?? null;
  const params = (rpcBody.params as Record<string, unknown> | undefined) ?? {};

  if (method === "initialize") {
    return {
      status: 200,
      json: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
          serverInfo: { name: "custom-demo-mcp", version: "1.0.0" },
        },
      },
    };
  }
  if (method === "tools/list") {
    return {
      status: 200,
      json: { jsonrpc: "2.0", id, result: { tools: CUSTOM_DEMO_TOOLS } },
    };
  }
  if (method === "resources/list") {
    return {
      status: 200,
      json: { jsonrpc: "2.0", id, result: { resources: [] } },
    };
  }
  if (method === "tools/call") {
    const name = String(params.name ?? "");
    const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
    if (name === "reconcile_settlement_batch") {
      const structured = {
        period: String(args.period ?? "2026-11"),
        matchedCount: 12840,
        discrepancyCount: 3,
        netDiffYuan: 142.5,
      };
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(structured) }],
            structuredContent: structured,
            isError: false,
          },
        },
      };
    }
    const structured = {
      batchId: String(args.batch_id ?? "BATCH-202611-01"),
      reason: "跨账期退货运费返还时序差",
      amountYuan: 142.5,
    };
    return {
      status: 200,
      json: {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(structured) }],
          structuredContent: structured,
          isError: false,
        },
      },
    };
  }
  return {
    status: 200,
    json: { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } },
  };
}

export function createGatewayApp(pool: Pool, config: GatewayConfig) {
  const vault = new CredentialVault(config.encryptionKeyHex, config.serviceSecret);
  const endpointPolicy = new EndpointPolicy({
    allowedOrigins: config.allowedOrigins,
    localFixtureOrigins: config.localFixtureOrigins,
    enforceAllowlist: config.enforceAllowlist,
  });
  const registry = new RegistryStore(pool);
  const upstreamPool = new UpstreamPool({ endpointPolicy, vault, descriptorTtlMs: 5000 });
  const audit = new AuditLedger(pool);
  const breakers = new BulkheadBreakerManager();

  upstreamPool.attachInProcessDispatcher(async (pathname, rpcBody, headers) => {
    if (pathname === "/internal/upstreams/compass-dynamic-dashboard/mcp") {
      return handleCompassDashboardMcpRpc(config, rpcBody, headers);
    }
    if (pathname === "/internal/upstreams/data-profiling-bi/mcp") {
      return handleDataProfilingMcpRpc(config, rpcBody, headers);
    }
    if (pathname === "/internal/upstreams/omni-marketing-ops/mcp") {
      return handleMarketingOpsMcpRpc(pool, config, rpcBody, headers);
    }
    if (pathname === "/internal/upstreams/custom-demo/mcp") {
      return handleCustomDemoMcpRpc(rpcBody, headers);
    }
    return null;
  });

  const deps = { db: pool, registry, upstreamPool, vault, audit, breakers };
  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  // Health & readiness probes
  app.get("/healthz", (c) => c.json({ status: "ok", service: "compass-mcp-gateway" }));

  app.get("/readyz", async (c) => {
    try {
      const { rows } = await pool.query(
        "SELECT name FROM gateway_meta.pgmigrations WHERE name = '0001_gateway_foundation'",
      );
      if (rows.length === 0) {
        return c.json({ status: "unmigrated", service: "compass-mcp-gateway" }, 503);
      }
      return c.json({
        status: "ok",
        service: "compass-mcp-gateway",
        revision: "0001_gateway_foundation",
      });
    } catch {
      return c.json({ status: "unavailable", service: "compass-mcp-gateway" }, 503);
    }
  });

  // OAuth 2.1 Protected Resource Metadata (RFC 9728)
  app.get("/.well-known/oauth-protected-resource", (c) => {
    return c.json({
      resource: `${config.publicUrl}/mcp`,
      authorization_servers: [config.publicUrl],
      bearer_methods_supported: ["header"],
      scopes_supported: [
        "*",
        "mcp:search",
        "dashboard:read",
        "dashboard:write",
        "profiling:read",
        "marketing:read",
        "marketing:hitl_write",
      ],
      resource_documentation: `${config.publicUrl}/readyz`,
    });
  });

  // Built-in standard Streamable HTTP MCP sub-routes (governed through /mcp)
  app.post("/internal/upstreams/:slug/mcp", async (c) => {
    const slug = c.req.param("slug");
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const headers: Record<string, string | undefined> = {
      authorization: c.req.header("authorization"),
      "x-mcp-subject-assertion": c.req.header("x-mcp-subject-assertion"),
      "idempotency-key": c.req.header("idempotency-key"),
    };
    if (slug === "compass-dynamic-dashboard") {
      const res = await handleCompassDashboardMcpRpc(config, body, headers);
      return c.json(res.json, res.status as 200 | 401);
    }
    if (slug === "data-profiling-bi") {
      const res = await handleDataProfilingMcpRpc(config, body, headers);
      return c.json(res.json, res.status as 200 | 401);
    }
    if (slug === "omni-marketing-ops") {
      const res = await handleMarketingOpsMcpRpc(pool, config, body, headers);
      return c.json(res.json, res.status as 200 | 401 | 504);
    }
    if (slug === "custom-demo") {
      const res = handleCustomDemoMcpRpc(body, headers);
      return c.json(res.json, res.status as 200 | 401);
    }
    return c.json({ error: "not_found" }, 404);
  });

  // Unified MCP Streamable HTTP Data Plane (/mcp)
  const challengeHeader = () =>
    `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource", error="invalid_token"`;

  app.get("/mcp", async (c) => {
    const authRes = await authenticateMcpBearer(
      pool,
      c.req.header("authorization"),
      config.serviceSecret,
    );
    if (!authRes.ok) {
      c.header("WWW-Authenticate", challengeHeader());
      return c.json({ error: "unauthenticated", detail: authRes.reason }, 401);
    }
    c.header("Allow", "POST, DELETE");
    return c.body(null, 405);
  });

  app.delete("/mcp", async (c) => {
    const authRes = await authenticateMcpBearer(
      pool,
      c.req.header("authorization"),
      config.serviceSecret,
    );
    if (!authRes.ok) {
      c.header("WWW-Authenticate", challengeHeader());
      return c.json({ error: "unauthenticated" }, 401);
    }
    return c.body(null, 204);
  });

  app.post("/mcp", async (c) => {
    // 1. Origin check against DNS Rebinding (FR-01, BR-01)
    const origin = c.req.header("origin");
    if (origin) {
      const normalizedOrigin = origin.replace(/\/+$/, "");
      if (
        normalizedOrigin !== config.publicUrl &&
        !config.allowedOrigins.has(normalizedOrigin) &&
        !config.localFixtureOrigins.has(normalizedOrigin)
      ) {
        return c.json({ error: "forbidden_origin" }, 403);
      }
    }

    // Reject forged internal assertion headers on external /mcp ingress
    if (c.req.header("x-mcp-subject-assertion") || c.req.header("x-gateway-actor")) {
      return c.json({ error: "forged_internal_header_denied" }, 403);
    }

    const protocolVer = c.req.header("mcp-protocol-version");
    if (protocolVer && !SUPPORTED_PROTOCOLS.has(protocolVer)) {
      return c.json({ error: "unsupported_mcp_protocol_version" }, 400);
    }

    const authStart = performance.now();
    const authRes = await authenticateMcpBearer(
      pool,
      c.req.header("authorization"),
      config.serviceSecret,
    );
    if (!authRes.ok) {
      await audit
        .appendAdmission({
          callId: randomUUID(),
          subject: {
            tenantId: GLOBAL_POLICY_TENANT,
            workspaceId: GLOBAL_POLICY_TENANT,
            userId: GLOBAL_POLICY_TENANT,
            actorLabel: "unauthenticated",
            roles: [],
            scopes: [],
            callerRole: "external",
            sourceKind: "external_harness",
            traceId: `tr_unauth_${randomUUID().slice(0, 8)}`,
          },
          serverSlug: "gateway",
          toolName: "mcp.authenticate",
          schemaHash: null,
          redactedArgs: {},
          decision: "denied_auth",
          policyReason: authRes.reason,
          gatewayMs: Number((performance.now() - authStart).toFixed(2)),
        })
        .catch(() => {});
      c.header("WWW-Authenticate", challengeHeader());
      return c.json({ error: "unauthenticated", detail: authRes.reason }, 401);
    }

    const subject: VerifiedSubject = authRes.subject;
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
      return c.json({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      });
    }

    const id = body.id;
    const method = body.method;
    const params = (body.params as Record<string, unknown> | undefined) ?? {};

    // Notifications (no id) return 202 Accepted per MCP Streamable HTTP spec
    if (id === undefined || id === null) {
      if (method === "notifications/initialized" || method === "notifications/cancelled") {
        return c.body(null, 202);
      }
      return c.body(null, 202);
    }

    if (method === "initialize") {
      const sessionId = c.req.header("mcp-session-id") || randomUUID();
      c.header("Mcp-Session-Id", sessionId);
      return c.json({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: {
            tools: { listChanged: true },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: "compass-mcp-gateway",
            version: "0.1.0",
          },
        },
      });
    }

    if (method === "ping") {
      return c.json({ jsonrpc: "2.0", id, result: {} });
    }

    // Reject reverse client sampling or roots probing (Scope exclusion / NFR-03)
    if (method.startsWith("sampling/") || method.startsWith("roots/")) {
      return c.json({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: "Reverse sampling and roots are disabled by gateway policy",
        },
      });
    }

    if (method === "tools/list") {
      const tools = await registry.listAuthorizedTools(subject, {
        respectWorkspaceBindings: subject.sourceKind === "compass_run",
      });
      const serialized = [
        GATEWAY_SEARCH_TOOL_DESCRIPTOR,
        ...tools.map((t) => ({
          name: t.namespacedName,
          description:
            t.lifecycleState === "deprecated"
              ? `[DEPRECATED${t.replacementTool ? ` -> 请迁移至 ${t.replacementTool}` : ""}] ${t.description}`
              : t.description,
          inputSchema: t.inputSchema,
          ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
          annotations: {
            ...t.annotations,
            readOnlyHint: t.effectiveRiskTier === "L1_read_only",
            destructiveHint: t.effectiveRiskTier === "L3_hitl_write",
          },
          _meta: {
            gateway: {
              serverSlug: t.serverSlug,
              serverName: t.serverName,
              remoteToolName: t.remoteName,
              riskTier: t.effectiveRiskTier,
              schemaHash: t.approvedSchemaHash,
              domainTags: t.domainTags,
              deprecated: t.lifecycleState === "deprecated",
            },
            ...(t.uiResourceUri
              ? {
                  ui: {
                    resourceUri: t.uiResourceUri,
                    serverSlug: t.serverSlug,
                    title: t.serverName,
                  },
                }
              : {}),
          },
        })),
      ];
      return c.json({ jsonrpc: "2.0", id, result: { tools: serialized } });
    }

    if (method === "resources/list") {
      const tools = await registry.listAuthorizedTools(subject);
      const seen = new Set<string>();
      const resources = [];
      for (const t of tools) {
        if (t.uiResourceUri && !seen.has(t.uiResourceUri)) {
          seen.add(t.uiResourceUri);
          resources.push({
            uri: t.uiResourceUri,
            name: `${t.serverName} · ${t.remoteName}`,
            description: t.description,
            mimeType: "text/html;profile=mcp-app",
          });
        }
      }
      return c.json({ jsonrpc: "2.0", id, result: { resources } });
    }

    if (method === "resources/read") {
      const uri = String(params.uri ?? "");
      try {
        const res = await readGovernedResource(deps, subject, uri);
        return c.json({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri: res.uri,
                mimeType: res.mimeType,
                text: res.text,
              },
            ],
            _meta: { gateway: { traceId: res.traceId } },
          },
        });
      } catch (err) {
        return c.json({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32003,
            message: err instanceof Error ? err.message : "Resource read denied",
          },
        });
      }
    }

    if (method === "tools/call") {
      const toolName = String(params.name ?? "");
      const args =
        params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const callMeta =
        params._meta && typeof params._meta === "object"
          ? (params._meta as {
              progressToken?: string | number;
              approval?: { approvalId?: string; idempotencyKey?: string };
            })
          : undefined;

      const result = await executeGovernedToolCall(deps, subject, toolName, args, callMeta);

      // Support SSE progress notification framing when progressToken is supplied
      const accept = c.req.header("accept") ?? "";
      if (callMeta?.progressToken !== undefined && accept.includes("text/event-stream")) {
        const progressFrame = JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: {
            progressToken: callMeta.progressToken,
            progress: 100,
            total: 100,
          },
        });
        const finalFrame = JSON.stringify({ jsonrpc: "2.0", id, result });
        const ssePayload = `event: message\ndata: ${progressFrame}\n\nevent: message\ndata: ${finalFrame}\n\n`;
        return new Response(ssePayload, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
          },
        });
      }

      return c.json({ jsonrpc: "2.0", id, result });
    }

    return c.json({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unsupported MCP method: ${method}` },
    });
  });

  // ========================================================================
  // Internal Control-Plane & Agent Collaboration API (/internal/v1/*)
  // ========================================================================
  app.use("/internal/v1/*", async (c, next) => {
    const auth = c.req.header("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!config.serviceSecret || !constantTimeEquals(token, config.serviceSecret)) {
      return c.json({ error: "unauthorized_internal_caller" }, 401);
    }
    await next();
  });

  app.get("/internal/v1/overview", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    const tenantId = actor?.tenantId ?? c.req.query("tenantId") ?? GLOBAL_POLICY_TENANT;
    const [{ servers, tools }, stats24h, openAlertsRes] = await Promise.all([
      registry.listAllForConsole(tenantId),
      audit.summary24h(tenantId === GLOBAL_POLICY_TENANT ? undefined : tenantId),
      pool.query(
        `SELECT count(*)::int AS cnt FROM gateway.security_alerts
          WHERE status = 'open' AND (tenant_id IS NULL OR tenant_id = $1)`,
        [tenantId],
      ),
    ]);

    const publishedTools = tools.filter((t) => t.lifecycleState === "published");
    const mcpAppsCount = publishedTools.filter((t) => Boolean(t.uiResourceUri)).length;
    const onlineServers = servers.filter((s) => s.lifecycleState === "published").length;
    const quarantinedServers =
      servers.filter((s) => s.lifecycleState === "quarantined").length +
      tools.filter((t) => t.lifecycleState === "quarantined").length;

    return c.json({
      publicEndpoint: `${config.publicUrl}/mcp`,
      protocolVersion: "2025-06-18",
      metrics: {
        totalServers: servers.length,
        onlineServers,
        quarantinedCount: quarantinedServers,
        publishedTools: publishedTools.length,
        mcpAppsCount,
        calls24h: stats24h.totalCalls,
        blocked24h: stats24h.blockedCalls,
        p95GatewayMs: stats24h.p95GatewayMs,
        openAlerts: Number(openAlertsRes.rows[0]?.cnt ?? 0),
      },
      mountSnippets: {
        compass: {
          url: `${config.publicUrl}/mcp`,
          protocol: "streamable-http · 2025-06-18",
          servers: servers.filter((s) => s.lifecycleState === "published").map((s) => s.slug),
        },
        claudeCode: {
          mcpServers: {
            "compass-gateway": {
              type: "streamable-http",
              url: `${config.publicUrl}/mcp`,
              headers: {
                Authorization: "Bearer cgw_live_ide_<YOUR_TOKEN>",
              },
            },
          },
        },
      },
    });
  });

  // Controlled Access Tokens CRUD
  app.get("/internal/v1/tokens", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const { rows } = await pool.query(
      `SELECT id, name, token_prefix, tenant_id, workspace_id, bound_user_id,
              actor_display_name, roles, scopes, client_kind, expires_at,
              revoked_at, last_used_at, created_at
         FROM gateway.access_tokens
        WHERE tenant_id = $1
        ORDER BY created_at DESC`,
      [actor.tenantId],
    );
    return c.json({
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        tokenPrefix: `${r.token_prefix}••••`,
        workspaceId: r.workspace_id,
        actorDisplayName: r.actor_display_name,
        roles: r.roles,
        scopes: r.scopes,
        clientKind: r.client_kind,
        expiresAt: new Date(r.expires_at as string).toISOString(),
        revokedAt: r.revoked_at ? new Date(r.revoked_at as string).toISOString() : null,
        lastUsedAt: r.last_used_at ? new Date(r.last_used_at as string).toISOString() : null,
      })),
    });
  });

  app.post("/internal/v1/tokens", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const body = (await c.req.json()) as {
      name: string;
      workspaceId?: string;
      boundUserId?: string;
      actorDisplayName?: string;
      roles?: string[];
      scopes?: string[];
      clientKind?: "compass_workspace" | "external_ide" | "collab_bot";
      ttlDays?: number;
    };
    const name = String(body.name ?? "").trim();
    if (!name || name.length > 120) {
      return c.json(
        { error: "validation_failed", detail: "令牌名称长度需在 1..120 字符之间" },
        422,
      );
    }
    const clientKind = body.clientKind ?? "external_ide";
    const generated = generateControlledAccessToken(clientKind);
    const ttlDays = Math.min(365, Math.max(1, Number(body.ttlDays ?? 90)));
    const expiresAt = new Date(Date.now() + ttlDays * 86400 * 1000).toISOString();
    const id = randomUUID();
    const workspaceId = body.workspaceId || actor.workspaceId || actor.tenantId;
    const roles = Array.isArray(body.roles) && body.roles.length > 0 ? body.roles : ["analyst"];
    const scopes =
      Array.isArray(body.scopes) && body.scopes.length > 0
        ? body.scopes
        : ["mcp:search", "dashboard:read", "profiling:read"];

    await pool.query(
      `INSERT INTO gateway.access_tokens (
         id, name, token_prefix, token_sha256, tenant_id, workspace_id,
         bound_user_id, actor_display_name, roles, scopes, client_kind,
         expires_at, created_by_user_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        id,
        name,
        generated.tokenPrefix,
        generated.tokenSha256,
        actor.tenantId,
        workspaceId,
        body.boundUserId || actor.userId,
        body.actorDisplayName || actor.displayName,
        roles,
        scopes,
        clientKind,
        expiresAt,
        actor.userId,
      ],
    );

    return c.json(
      {
        id,
        name,
        rawToken: generated.rawToken,
        tokenPrefix: `${generated.tokenPrefix}••••`,
        roles,
        scopes,
        expiresAt,
        warningMessage:
          "请立即复制并妥善保存此网关访问令牌。关闭窗口后系统仅保留掩码前缀，不再显示完整密钥。",
      },
      201,
    );
  });

  const revokeTokenHandler = async (c: {
    req: { header: (k: string) => string | undefined; param: (k: string) => string };
    json: (data: unknown, status?: 200 | 400) => Response;
  }) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const id = c.req.param("id");
    await pool.query(
      `UPDATE gateway.access_tokens
          SET revoked_at = COALESCE(revoked_at, NOW())
        WHERE id = $1 AND tenant_id = $2`,
      [id, actor.tenantId],
    );
    return c.json({ status: "revoked", id });
  };
  app.post("/internal/v1/tokens/:id/revoke", revokeTokenHandler);
  app.delete("/internal/v1/tokens/:id", revokeTokenHandler);

  // Upstream MCP Servers & 5-Step Registration Wizard
  app.get("/internal/v1/servers", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    const tenantId = actor?.tenantId ?? c.req.query("tenantId") ?? GLOBAL_POLICY_TENANT;
    const workspaceId = actor?.workspaceId ?? c.req.query("workspaceId");
    const { servers, tools } = await registry.listAllForConsole(tenantId);

    let bindingsMap = new Map<string, { enabled: boolean; loadingMode: string }>();
    if (workspaceId) {
      const bRes = await pool.query(
        `SELECT server_id, enabled, loading_mode
           FROM gateway.workspace_bindings
          WHERE tenant_id = $1 AND workspace_id = $2`,
        [tenantId, workspaceId],
      );
      bindingsMap = new Map(
        bRes.rows.map((r) => [
          r.server_id as string,
          { enabled: Boolean(r.enabled), loadingMode: r.loading_mode as string },
        ]),
      );
    }

    return c.json({
      servers: servers.map((s) => {
        const sTools = tools.filter((t) => t.serverId === s.id);
        const binding = bindingsMap.get(s.id) ?? { enabled: true, loadingMode: "auto" };
        return {
          ...s,
          credentialCiphertext: undefined,
          workspaceEnabled: binding.enabled,
          loadingMode: binding.loadingMode,
          toolCount: sTools.length,
          mcpAppCount: sTools.filter((t) => Boolean(t.uiResourceUri)).length,
        };
      }),
      tools: tools.map((t) => ({
        id: t.id,
        serverId: t.serverId,
        serverSlug: t.serverSlug,
        serverName: t.serverName,
        remoteName: t.remoteName,
        namespacedName: t.namespacedName,
        description: t.description,
        uiResourceUri: t.uiResourceUri,
        domainTags: t.domainTags,
        riskTier: t.riskTier,
        effectiveRiskTier: t.effectiveRiskTier,
        lifecycleState: t.lifecycleState,
        replacementTool: t.replacementTool,
        approvedSchemaHash: t.approvedSchemaHash,
        approvedSnapshot: t.approvedSnapshot,
        driftedSchemaHash: t.driftedSchemaHash,
        driftedSnapshot: t.driftedSnapshot,
        staticQualityScore: t.staticQualityScore,
        poisoningFindings: t.poisoningFindings,
        qualityGrade: t.runtime.qualityGrade,
        runtime: t.runtime,
        effectivePolicy: t.effectivePolicy,
      })),
    });
  });

  app.post("/internal/v1/servers/probe", async (c) => {
    const body = (await c.req.json()) as {
      endpoint: string;
      authType?: "none" | "bearer" | "hmac_obo";
      rawCredential?: string;
      secret?: string;
    };
    try {
      const normalizedAuth = body.authType === "hmac_obo" ? "bearer" : (body.authType ?? "none");
      const rawSecret = body.rawCredential ?? body.secret;
      const probed = await upstreamPool.probeEndpoint({
        endpoint: String(body.endpoint ?? "").trim(),
        authType: normalizedAuth,
        rawBearerToken: rawSecret,
      });
      const evaluated = probed.tools.map((tool) => {
        const report = evaluateStaticToolQuality(tool);
        const descriptor = {
          name: tool.name,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema ?? null,
          annotations: tool.annotations ?? {},
        };
        const quality = {
          score: report.score,
          qualityGrade: report.qualityGrade,
          schemaHash: report.schemaHash,
          findings: report.findings,
        };
        return {
          ...descriptor,
          staticQualityScore: report.score,
          qualityGrade: report.qualityGrade,
          schemaHash: report.schemaHash,
          findings: report.findings,
          descriptor,
          quality,
        };
      });
      const avgScore =
        evaluated.length === 0
          ? 0
          : Math.round(
              evaluated.reduce((sum, item) => sum + item.staticQualityScore, 0) / evaluated.length,
            );
      return c.json({
        ok: true,
        passed: true,
        serverInfo: probed.serverInfo,
        protocolVersion: probed.protocolVersion,
        elapsedMs: probed.elapsedMs,
        averageQualityScore: avgScore,
        tools: evaluated,
        resources: probed.resources,
      });
    } catch (err) {
      const detail =
        err instanceof EndpointDeniedError
          ? err.message
          : err instanceof Error
            ? err.message
            : "未知连接异常";
      return c.json(
        {
          ok: false,
          passed: false,
          code: err instanceof EndpointDeniedError ? "mcp_endpoint_denied" : "mcp_probe_failed",
          message: `无法完成 MCP 协议握手或端点未在允许白名单内：${detail}。请核对地址、凭据与白名单配置后重试。`,
        },
        422,
      );
    }
  });

  app.post("/internal/v1/servers", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const body = (await c.req.json()) as {
      slug: string;
      name: string;
      summary?: string;
      scopeLevel?: "platform_public" | "tenant_shared" | "workspace_shared";
      endpoint: string;
      authType?: "none" | "bearer" | "hmac_obo";
      rawCredential?: string;
      secret?: string;
      lifecycleState?: LifecycleState;
      selectedTools?: Array<{
        name: string;
        riskTier?: RiskTier;
        domainTags?: string[];
        allowedRoles?: string[];
        abacRules?: Record<string, unknown>;
      }>;
      inlineTools?: Array<{
        descriptor: {
          name: string;
          description?: string;
          inputSchema: Record<string, unknown>;
          outputSchema?: Record<string, unknown> | null;
          annotations?: Record<string, unknown> | null;
        };
        riskTier?: RiskTier;
        domainTags?: string[];
        allowedRoles?: string[];
        abacRules?: Record<string, unknown>;
      }>;
    };

    try {
      endpointPolicy.validateUrl(body.endpoint);
      const normalizedAuth = body.authType === "hmac_obo" ? "bearer" : (body.authType ?? "none");
      const rawSecret = body.rawCredential ?? body.secret;
      let sealed: { ciphertext: string; hint: string } | null = null;
      if (normalizedAuth === "bearer" && rawSecret?.trim()) {
        sealed = vault.sealSecret(rawSecret);
      }

      let toolsToRegister = body.inlineTools ?? [];
      if (toolsToRegister.length === 0) {
        const probed = await upstreamPool.probeEndpoint({
          endpoint: body.endpoint,
          authType: normalizedAuth,
          rawBearerToken: rawSecret,
        });
        const selMap = new Map((body.selectedTools ?? []).map((s) => [s.name, s]));
        toolsToRegister = probed.tools
          .filter((t) => selMap.size === 0 || selMap.has(t.name))
          .map((t) => {
            const custom = selMap.get(t.name);
            return {
              descriptor: t,
              riskTier: custom?.riskTier,
              domainTags: custom?.domainTags,
              allowedRoles: custom?.allowedRoles,
              abacRules: custom?.abacRules,
            };
          });
      }

      const scopeLevel = body.scopeLevel ?? "tenant_shared";
      const result = await registry.registerOrUpdateServer({
        slug: body.slug.trim(),
        name: body.name.trim(),
        summary: body.summary?.trim() ?? "",
        scopeLevel,
        ownerTenantId: scopeLevel === "platform_public" ? null : actor.tenantId,
        ownerWorkspaceId: scopeLevel === "workspace_shared" ? (actor.workspaceId ?? null) : null,
        sourceKind: "custom_remote",
        endpoint: body.endpoint.trim(),
        authType: normalizedAuth,
        credentialCiphertext: sealed?.ciphertext ?? null,
        credentialHint: sealed?.hint ?? null,
        lifecycleState: body.lifecycleState ?? "published",
        operatorUserId: actor.userId,
        operatorLabel: actor.displayName,
        tools: toolsToRegister,
      });
      return c.json(result, 201);
    } catch (err) {
      return c.json(
        {
          error: "registration_rejected",
          message: err instanceof Error ? err.message : "服务注册准入失败",
        },
        422,
      );
    }
  });

  const upsertWorkspaceBindingHandler = async (c: {
    req: {
      header: (k: string) => string | undefined;
      param: (k: string) => string;
      json: () => Promise<unknown>;
    };
    json: (data: unknown, status?: 200 | 400) => Response;
  }) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const workspaceId = c.req.param("workspaceId");
    const body = (await c.req.json()) as {
      serverId: string;
      enabled: boolean;
      loadingMode?: "always_load" | "deferred" | "auto";
    };
    await pool.query(
      `INSERT INTO gateway.workspace_bindings (tenant_id, workspace_id, server_id, enabled, loading_mode, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (tenant_id, workspace_id, server_id) DO UPDATE
         SET enabled = EXCLUDED.enabled,
             loading_mode = EXCLUDED.loading_mode,
             updated_at = NOW()`,
      [
        actor.tenantId,
        workspaceId,
        body.serverId,
        Boolean(body.enabled),
        body.loadingMode ?? "auto",
      ],
    );
    return c.json({ status: "ok" });
  };
  app.put("/internal/v1/workspaces/:workspaceId/bindings", upsertWorkspaceBindingHandler);
  app.patch("/internal/v1/workspaces/:workspaceId/bindings", upsertWorkspaceBindingHandler);

  // Dynamic Tool Search Dry-Run (Tab 3)
  app.post("/internal/v1/search/dry-run", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const body = (await c.req.json()) as {
      role?: string;
      workspaceId?: string;
      query: string;
      domainTags?: string[];
      topK?: number;
    };
    const simulatedSubject: VerifiedSubject = {
      tenantId: actor.tenantId,
      workspaceId: body.workspaceId || actor.workspaceId || actor.tenantId,
      userId: actor.userId,
      actorLabel: actor.displayName,
      roles: [body.role || "analyst"],
      scopes: ["*"],
      callerRole: "root",
      sourceKind: "compass_run",
      traceId: `tr_dry_${randomUUID().slice(0, 8)}`,
    };
    const res = await registry.searchTools({
      subject: simulatedSubject,
      query: String(body.query ?? ""),
      domainTags: body.domainTags,
      topK: body.topK ?? 8,
      includeDropped: true,
    });
    return c.json({
      hits: res.hits.map(({ tool, score }) => ({
        namespacedName: tool.namespacedName,
        remoteName: tool.remoteName,
        serverSlug: tool.serverSlug,
        riskTier: tool.effectiveRiskTier,
        uiResourceUri: tool.uiResourceUri,
        score,
        description: tool.description,
      })),
      dropped: res.dropped,
    });
  });

  // RBAC & Parameter ABAC Policies (Tab 4)
  app.put("/internal/v1/policies", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const body = (await c.req.json()) as {
      serverId: string;
      remoteName: string;
      allowedRoles: string[];
      requiredScopes?: string[];
      riskTierOverride?: RiskTier | null;
      abacRules?: Record<string, unknown>;
    };
    await registry.upsertPolicy({
      tenantId: actor.tenantId,
      serverId: body.serverId,
      remoteName: body.remoteName,
      allowedRoles: body.allowedRoles,
      requiredScopes: body.requiredScopes ?? [],
      riskTierOverride: body.riskTierOverride ?? null,
      abacRules: body.abacRules ?? {},
      operatorUserId: actor.userId,
    });
    return c.json({ status: "updated" });
  });

  // Lifecycle & Schema Drift Review (Tab 5)
  app.post("/internal/v1/tools/:id/lifecycle", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const toolId = c.req.param("id");
    const body = (await c.req.json()) as {
      targetState: LifecycleState;
      reason?: string;
      replacementTool?: string | null;
      resignDriftedSchema?: boolean;
    };
    try {
      const outcome = await registry.transitionToolLifecycle({
        toolId,
        targetState: body.targetState,
        reason: body.reason?.trim() || `管理员推进状态至 ${body.targetState}`,
        replacementTool: body.replacementTool,
        resignDriftedSchema: body.resignDriftedSchema,
        operatorUserId: actor.userId,
        operatorLabel: actor.displayName,
        actorTenantId: actor.tenantId,
      });
      upstreamPool.invalidateDescriptorCache();
      breakers.reset(toolId);
      return c.json(outcome);
    } catch (err) {
      return c.json(
        {
          error: "lifecycle_transition_denied",
          message: err instanceof Error ? err.message : "流转失败",
        },
        422,
      );
    }
  });

  // L3 HITL Approval Collaboration Endpoints
  app.get("/internal/v1/approvals", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const { rows } = await pool.query(
      `SELECT id, idempotency_key, workspace_id, run_id, server_slug, remote_tool_name,
              namespaced_tool_name, proposal_hash, redacted_args_json, status,
              decided_by_user_id, expires_at, consumed_at, created_at
         FROM gateway.approval_proposals
        WHERE tenant_id = $1
        ORDER BY created_at DESC
        LIMIT 50`,
      [actor.tenantId],
    );
    return c.json({ items: rows });
  });

  app.post("/internal/v1/approvals/propose", async (c) => {
    const startedAt = performance.now();
    const body = (await c.req.json()) as {
      subject: {
        tenantId: string;
        workspaceId: string;
        userId: string;
        roles: string[];
        scopes?: string[];
        actorLabel?: string;
        callerRole?: "root" | "subagent" | "scheduler" | "external";
      };
      runId?: string;
      callId?: string;
      serverSlug?: string;
      remoteToolName?: string;
      namespacedToolName?: string;
      arguments: Record<string, unknown>;
      idempotencyKey?: string;
    };

    const identifier = body.namespacedToolName || body.remoteToolName || "";
    const toolRecord =
      body.serverSlug && body.remoteToolName
        ? await registry.findByServerAndRemote(
            body.serverSlug,
            body.remoteToolName,
            body.subject.tenantId,
          )
        : await registry.findByNameOrAlias(identifier, body.subject.tenantId);

    if (!toolRecord) {
      return c.json({ error: "tool_not_found" }, 404);
    }

    const rawArgs = body.arguments ?? {};
    const redactedArgs = (vault.redactSensitive(rawArgs) as Record<string, unknown>) ?? {};
    const verifiedSubject: VerifiedSubject = {
      tenantId: body.subject.tenantId,
      workspaceId: body.subject.workspaceId,
      userId: body.subject.userId,
      actorLabel: body.subject.actorLabel || "Compass User",
      roles: body.subject.roles ?? [],
      scopes: body.subject.scopes?.length ? body.subject.scopes : ["*"],
      callerRole: body.subject.callerRole ?? "root",
      sourceKind: "compass_run",
      runId: body.runId,
      traceId: `tr_prop_${randomUUID().slice(0, 10)}`,
    };

    const rejectPropose = async (
      decision: "denied_rbac" | "denied_abac" | "denied_lifecycle",
      reason: string,
    ) => {
      await audit.appendAdmission({
        callId: randomUUID(),
        subject: verifiedSubject,
        serverSlug: toolRecord.serverSlug,
        toolName: toolRecord.namespacedName,
        schemaHash: toolRecord.approvedSchemaHash,
        redactedArgs,
        decision,
        policyReason: reason,
        gatewayMs: Number(Math.max(0.05, performance.now() - startedAt).toFixed(2)),
      });
      return c.json(
        {
          error: "mcp_policy_denied",
          code: "mcp_policy_denied",
          message: `网关治理策略已拦截本次工具调用（原因：${reason}）。`,
        },
        403,
      );
    };

    if (!registry.isScopeVisible(toolRecord, verifiedSubject)) {
      return rejectPropose("denied_rbac", "当前租户或工作区无权访问该工具所属服务");
    }
    if (verifiedSubject.callerRole === "scheduler") {
      return rejectPropose("denied_rbac", "定时无人值守任务禁止执行高风险写工具");
    }
    if (toolRecord.lifecycleState !== "published" && toolRecord.lifecycleState !== "deprecated") {
      return rejectPropose(
        "denied_lifecycle",
        `工具当前处于 ${toolRecord.lifecycleState} 状态，不可调用`,
      );
    }
    const abacRes = evaluateAbac(verifiedSubject, toolRecord.effectivePolicy, rawArgs);
    if (!abacRes.ok) {
      return rejectPropose(abacRes.decision, abacRes.reason);
    }

    const proposal = await createOrReusePendingProposal(pool, {
      subject: {
        ...body.subject,
        runId: body.runId,
        callId: body.callId,
      },
      toolRecord,
      rawArgs,
      redactedArgs,
      requestedIdempotencyKey: body.idempotencyKey,
    });

    return c.json({
      approvalId: proposal.id,
      proposalHash: proposal.proposalHash,
      idempotencyKey: proposal.idempotencyKey,
      expiresAt: proposal.expiresAt,
      summary: proposal.summary,
    });
  });

  app.post("/internal/v1/approvals/:id/decide", async (c) => {
    const approvalId = c.req.param("id");
    const body = (await c.req.json()) as {
      tenantId: string;
      workspaceId?: string;
      decision: "approved" | "rejected";
      deciderUserId: string;
      deciderRoles: string[];
      reason?: string;
    };
    const res = await decideHitlProposal(pool, {
      approvalId,
      tenantId: body.tenantId,
      workspaceId: body.workspaceId,
      decision: body.decision,
      deciderUserId: body.deciderUserId,
      deciderRoles: body.deciderRoles,
      reason: body.reason,
    });
    if (!res.ok) {
      return c.json({ error: "decision_rejected", message: res.reason }, 409);
    }
    return c.json(res);
  });

  // Append-Only Audit Log & CSV Export
  app.get("/internal/v1/audit", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const page = await audit.listEntries({
      tenantId: actor.tenantId,
      workspaceId: c.req.query("workspaceId") || undefined,
      sourceKind: c.req.query("sourceKind") || undefined,
      decision: c.req.query("decision") || undefined,
      query: c.req.query("query") || undefined,
      from: c.req.query("from") || undefined,
      to: c.req.query("to") || undefined,
      cursor: c.req.query("cursor") || undefined,
      limit: c.req.query("limit") ? Number(c.req.query("limit")) : 50,
    });
    return c.json(page);
  });

  app.post("/internal/v1/audit/export", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, string | undefined>;
    const csv = await audit.exportCsv(
      {
        tenantId: actor.tenantId,
        workspaceId: body.workspaceId,
        sourceKind: body.sourceKind,
        decision: body.decision,
        query: body.query,
        from: body.from,
        to: body.to,
      },
      {
        userId: actor.userId,
        label: actor.displayName,
        roles: actor.roles,
      },
    );
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="mcp-gateway-audit.csv"',
        "Cache-Control": "private, no-store",
      },
    });
  });

  // Security & Quality Alerts
  app.get("/internal/v1/alerts", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    const tenantId = actor?.tenantId ?? GLOBAL_POLICY_TENANT;
    const { rows } = await pool.query(
      `SELECT id, tenant_id, server_id, tool_id, server_slug, tool_name,
              alert_kind, severity, message, diff_payload_json, status,
              resolved_at, created_at
         FROM gateway.security_alerts
        WHERE tenant_id IS NULL OR tenant_id = $1
        ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC
        LIMIT 100`,
      [tenantId],
    );
    return c.json({
      items: rows.map((r) => ({
        id: r.id,
        serverId: r.server_id,
        toolId: r.tool_id,
        serverSlug: r.server_slug,
        toolName: r.tool_name,
        alertKind: r.alert_kind,
        severity: r.severity,
        message: r.message,
        diffPayload: r.diff_payload_json ?? {},
        status: r.status,
        resolvedAt: r.resolved_at ? new Date(r.resolved_at as string).toISOString() : null,
        createdAt: new Date(r.created_at as string).toISOString(),
      })),
    });
  });

  app.patch("/internal/v1/alerts/:id", async (c) => {
    const actor = parseActorHeader(c.req.header("x-gateway-actor"));
    if (!actor) return c.json({ error: "missing_actor" }, 400);
    const alertId = c.req.param("id");
    await pool.query(
      `UPDATE gateway.security_alerts
          SET status = 'resolved', resolved_by_user_id = $2, resolved_at = NOW()
        WHERE id = $1 AND (tenant_id IS NULL OR tenant_id = $3)`,
      [alertId, actor.userId, actor.tenantId],
    );
    return c.json({ status: "resolved" });
  });

  // Controlled Red-Team Simulation Toggle (Local / Test only)
  app.get("/internal/v1/redteam/state", (c) => {
    if (!config.redteamSimulationEnabled) return c.json({ error: "not_found" }, 404);
    return c.json(getMarketingRedteamState());
  });

  app.post("/internal/v1/redteam/simulate", async (c) => {
    if (!config.redteamSimulationEnabled) return c.json({ error: "not_found" }, 404);
    const patch = (await c.req.json()) as {
      schemaDriftPoisoned?: boolean;
      simulateDownstreamTimeout?: boolean;
      resetCounter?: boolean;
      resetBreaker?: boolean;
    };
    const next = updateMarketingRedteamState(patch);
    // Immediately expire descriptor cache so next call tests live drift/recovery
    upstreamPool.invalidateDescriptorCache(BUILTIN_MARKETING_SERVER_ID);
    if (patch.resetBreaker) {
      breakers.reset(BUILTIN_MARKETING_SERVER_ID);
    }
    return c.json(next);
  });

  return {
    app,
    deps,
    ensurePresetsSeeded: () => seedBuiltinDataScenarioServers(pool, vault, config.publicUrl),
  };
}
