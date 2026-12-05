import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { uuid } from "../../contracts/web";
import { authorizeRuntime, execute } from "../composition";
import { ApplicationError, reject } from "../platform/errors";
import { errorResponse, jsonResponse, privateHeaders, readJson } from "./responses";
import { requireCsrf, requireSameOrigin } from "./security";

const GATEWAY_MCP_AUDIENCE = "compass-mcp-gateway:/mcp";
const MCP_APP_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';";

const workspaceScopeSchema = z.strictObject({
  tenantId: uuid,
  workspaceId: uuid,
});

const tenantScopeSchema = z.strictObject({
  tenantId: uuid,
  workspaceId: uuid.optional(),
});

const upstreamListEnvelope = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
});

const upstreamServersEnvelope = z.object({
  servers: z.array(z.record(z.string(), z.unknown())),
  tools: z.array(z.record(z.string(), z.unknown())),
});

const upstreamAuditEnvelope = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
  total: z.number(),
  nextCursor: z.string().nullable(),
});

const jsonRpcEnvelope = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z
    .object({
      code: z.number(),
      message: z.string(),
    })
    .optional(),
});

function gatewayConfig(): { baseUrl: string; publicMcpUrl: string; serviceSecret: string } {
  const baseUrl = (process.env.MCP_GATEWAY_URL ?? "http://127.0.0.1:8105")
    .trim()
    .replace(/\/+$/, "");
  const publicBase = (process.env.MCP_GATEWAY_PUBLIC_URL ?? baseUrl).trim().replace(/\/+$/, "");
  const serviceSecret = (process.env.MCP_GATEWAY_SERVICE_SECRET ?? "").trim();
  if (!baseUrl || !serviceSecret) {
    throw new ApplicationError("unavailable", "MCP 工具网关暂不可用。");
  }
  return {
    baseUrl: baseUrl.endsWith("/mcp") ? baseUrl.slice(0, -4) : baseUrl,
    publicMcpUrl: publicBase.endsWith("/mcp") ? publicBase : `${publicBase}/mcp`,
    serviceSecret,
  };
}

function encodeActorHeader(actor: {
  tenantId: string;
  workspaceId?: string;
  userId: string;
  displayName: string;
  roles: string[];
}): string {
  return Buffer.from(JSON.stringify(actor), "utf8").toString("base64url");
}

function signWebOboToken(
  serviceSecret: string,
  params: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    actorLabel: string;
    roles: string[];
    sourceKind: "mcp_app";
  },
): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "compass-web",
    aud: GATEWAY_MCP_AUDIENCE,
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    actorLabel: params.actorLabel.slice(0, 120),
    roles: params.roles.length ? params.roles : ["analyst"],
    scopes: ["*"],
    callerRole: "root",
    sourceKind: params.sourceKind,
    traceId: `tr_ui_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
    iat: now,
    exp: now + 180,
  };
  const encoded = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const sig = createHmac("sha256", serviceSecret).update(encoded, "ascii").digest("hex");
  return `cgw_obo_${encoded}.${sig}`;
}

export function injectStrictMcpAppCsp(rawHtml: string): string {
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${MCP_APP_CSP}">`;
  const cleaned = rawHtml.replace(/<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>/gi, "");
  if (/<head[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<head([^>]*)>/i, `<head$1>${cspTag}`);
  }
  return `<!doctype html><html><head>${cspTag}</head><body>${cleaned}</body></html>`;
}

async function fetchGatewayInternal(
  path: string,
  options: {
    method?: string;
    actor?: {
      tenantId: string;
      workspaceId?: string;
      userId: string;
      displayName: string;
      roles: string[];
    };
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
  },
): Promise<Response> {
  const { baseUrl, serviceSecret } = gatewayConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
  if (options.signal) {
    options.signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${serviceSecret}`,
    };
    if (options.actor) {
      headers["X-Gateway-Actor"] = encodeActorHeader(options.actor);
    }
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const resp = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });
    if (resp.status >= 500) {
      throw new ApplicationError("unavailable", "MCP 工具网关暂不可用。");
    }
    return resp;
  } catch (err) {
    if (err instanceof ApplicationError) throw err;
    throw new ApplicationError("unavailable", "MCP 工具网关暂不可用。");
  } finally {
    clearTimeout(timer);
  }
}

async function callGatewayMcpRpc(
  oboToken: string,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const { baseUrl } = gatewayConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  if (signal) {
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  try {
    const resp = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
        Authorization: `Bearer ${oboToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: randomUUID(),
        method,
        params,
      }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!resp.ok) {
      throw new ApplicationError("unavailable", "MCP 工具网关调用不可用。");
    }
    const parsed = jsonRpcEnvelope.safeParse(await resp.json());
    if (!parsed.success || parsed.data.error || !parsed.data.result) {
      throw new ApplicationError("unavailable", "MCP 工具网关契约响应异常。");
    }
    return parsed.data.result;
  } catch (err) {
    if (err instanceof ApplicationError) throw err;
    throw new ApplicationError("unavailable", "MCP 工具网关暂不可用。");
  } finally {
    clearTimeout(timer);
  }
}

async function resolveSessionAndRoles(
  token: string,
  scope: { tenantId: string; workspaceId?: string },
) {
  if (!token) reject("unauthenticated");
  const sessionRes = await execute(token, "query", ({ queries }) => queries.session(token, scope));
  const view = sessionRes.value;
  let roles = ["viewer"];
  if (view.isPlatformAdmin || view.tenantCapabilities.includes("members.write")) {
    roles = ["admin"];
  } else if (scope.workspaceId && view.capabilities.includes("module.analysis")) {
    try {
      const rt = await authorizeRuntime(
        {
          actor_user_id: view.user.id,
          purpose: "contextops_read",
          scope: { kind: "tenant", tenant_id: scope.tenantId, workspace_id: scope.workspaceId },
        },
        false,
        false,
        false,
        true,
      );
      if (rt.actorContext?.roles?.length) {
        roles = rt.actorContext.roles;
      } else {
        roles = ["analyst"];
      }
    } catch {
      roles = ["analyst"];
    }
  } else if (
    view.capabilities.includes("audit.read") ||
    view.tenantCapabilities.includes("audit.read")
  ) {
    roles = ["auditor"];
  }
  return {
    view,
    viewRevision: sessionRes.viewRevision,
    actor: {
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      userId: view.user.id,
      displayName: view.user.displayName,
      roles,
    },
  };
}

export async function handleMcpGatewayRequest(
  request: Request,
  token: string,
  segments: string[],
  query: Record<string, string>,
): Promise<Response> {
  try {
    if (!token) reject("unauthenticated");
    const method = request.method;
    if (method !== "GET") {
      requireSameOrigin(request);
      requireCsrf(request, token);
    }

    const [group, sub, third, fourth] = segments;

    // 1. MCP App Sandboxed Resource Loader (GET /api/web/v1/mcp-gateway/resources)
    if (group === "resources" && segments.length === 1 && method === "GET") {
      const parsedQuery = z
        .strictObject({
          tenantId: uuid,
          workspaceId: uuid,
          uri: z
            .string()
            .min(6)
            .max(160)
            .regex(/^ui:\/\/[a-z0-9][a-z0-9_-]{0,63}\/[a-z0-9][a-z0-9_./-]{0,95}$/),
          serverSlug: z
            .string()
            .min(2)
            .max(64)
            .regex(/^[a-z0-9][a-z0-9_-]{1,63}$/)
            .optional(),
        })
        .parse(query);

      const { view, viewRevision, actor } = await resolveSessionAndRoles(token, {
        tenantId: parsedQuery.tenantId,
        workspaceId: parsedQuery.workspaceId,
      });
      if (!view.capabilities.includes("module.analysis")) reject("forbidden");

      const { serviceSecret } = gatewayConfig();
      const oboToken = signWebOboToken(serviceSecret, {
        tenantId: parsedQuery.tenantId,
        workspaceId: parsedQuery.workspaceId,
        userId: actor.userId,
        actorLabel: actor.displayName,
        roles: actor.roles,
        sourceKind: "mcp_app",
      });

      const rpcRes = await callGatewayMcpRpc(
        oboToken,
        "resources/read",
        {
          uri: parsedQuery.uri,
          ...(parsedQuery.serverSlug ? { _meta: { serverSlug: parsedQuery.serverSlug } } : {}),
        },
        request.signal,
      );
      const contents = z
        .array(
          z.object({
            uri: z.string(),
            mimeType: z.string(),
            text: z.string(),
          }),
        )
        .min(1)
        .safeParse(rpcRes.contents);
      if (!contents.success || !contents.data[0].mimeType.startsWith("text/html;profile=mcp-app")) {
        throw new ApplicationError("unavailable", "MCP App 视图资源契约不兼容。");
      }
      const item = contents.data[0];
      return jsonResponse(
        {
          uri: item.uri,
          mimeType: item.mimeType,
          html: injectStrictMcpAppCsp(item.text),
          traceId:
            typeof (rpcRes._meta as { traceId?: unknown } | undefined)?.traceId === "string"
              ? (rpcRes._meta as { traceId: string }).traceId
              : null,
        },
        viewRevision,
      );
    }

    // 2. MCP App Host Bridge Read-Only Tool Proxy (POST /api/web/v1/mcp-gateway/app-bridge)
    if (group === "app-bridge" && segments.length === 1 && method === "POST") {
      const body = z
        .strictObject({
          tenantId: uuid,
          workspaceId: uuid,
          serverSlug: z
            .string()
            .min(2)
            .max(64)
            .regex(/^[a-z0-9][a-z0-9_-]{1,63}$/),
          toolName: z
            .string()
            .min(2)
            .max(128)
            .regex(/^[A-Za-z0-9_-]+$/),
          arguments: z.record(z.string(), z.unknown()).default({}),
        })
        .parse(await readJson(request, 32 * 1024));

      const { view, viewRevision, actor } = await resolveSessionAndRoles(token, {
        tenantId: body.tenantId,
        workspaceId: body.workspaceId,
      });
      if (!view.capabilities.includes("module.analysis")) reject("forbidden");

      const { serviceSecret } = gatewayConfig();
      const oboToken = signWebOboToken(serviceSecret, {
        tenantId: body.tenantId,
        workspaceId: body.workspaceId,
        userId: actor.userId,
        actorLabel: actor.displayName,
        roles: actor.roles,
        sourceKind: "mcp_app",
      });

      // Enforce that MCP App iframe can ONLY invoke L1 read-only tools of its own serverSlug
      const listRes = await callGatewayMcpRpc(oboToken, "tools/list", {}, request.signal);
      const rawTools = Array.isArray(listRes.tools)
        ? (listRes.tools as Array<Record<string, unknown>>)
        : [];
      const targetTool = rawTools.find((t) => {
        const meta = (
          t._meta as
            | { gateway?: { serverSlug?: string; remoteToolName?: string; riskTier?: string } }
            | undefined
        )?.gateway;
        if (!meta || meta.serverSlug !== body.serverSlug) return false;
        return t.name === body.toolName || meta.remoteToolName === body.toolName;
      });
      if (!targetTool) {
        return jsonResponse(
          {
            isError: true,
            code: "mcp_policy_denied",
            message:
              "网关治理策略已拦截本次工具调用（原因：目标工具未向当前会话开放或不属于该视图服务）。",
          },
          viewRevision,
        );
      }
      const tier = (targetTool._meta as { gateway?: { riskTier?: string } } | undefined)?.gateway
        ?.riskTier;
      if (tier !== "L1_read_only") {
        return jsonResponse(
          {
            isError: true,
            code: "mcp_policy_denied",
            message:
              "网关治理策略已拦截本次工具调用（原因：MCP App 沙箱仅允许调用 L1 只读探查工具）。",
          },
          viewRevision,
        );
      }

      const callRes = await callGatewayMcpRpc(
        oboToken,
        "tools/call",
        {
          name: String(targetTool.name),
          arguments: body.arguments,
        },
        request.signal,
      );
      const isError = Boolean(callRes.isError);
      const textItems = Array.isArray(callRes.content)
        ? (callRes.content as Array<{ text?: string }>)
        : [];
      const firstText = textItems[0]?.text ?? "";
      return jsonResponse(
        {
          isError,
          structuredContent: callRes.structuredContent ?? null,
          message: isError ? firstText || "工具调用被网关拦截。" : firstText,
          meta: callRes._meta ?? null,
        },
        viewRevision,
      );
    }

    // 3. Gateway Tool Audit Query & Pre-Logged CSV Export (/api/web/v1/mcp-gateway/audit...)
    if (group === "audit") {
      if (segments.length === 1 && method === "GET") {
        const parsed = z
          .strictObject({
            tenantId: uuid,
            workspaceId: uuid.optional(),
            sourceKind: z.string().max(32).optional(),
            decision: z.string().max(32).optional(),
            query: z.string().max(120).optional(),
            from: z.string().max(64).optional(),
            to: z.string().max(64).optional(),
            cursor: z.string().max(32).optional(),
            limit: z.coerce.number().int().min(1).max(100).optional(),
          })
          .parse(query);

        const { view, viewRevision, actor } = await resolveSessionAndRoles(token, {
          tenantId: parsed.tenantId,
          workspaceId: parsed.workspaceId ?? viewFallbackWorkspace(query),
        });
        const hasTenantAudit = view.tenantCapabilities.includes("audit.read");
        const hasWsAudit = view.capabilities.includes("audit.read");
        if (!hasTenantAudit && !hasWsAudit) reject("forbidden");

        const effectiveWorkspaceId = hasTenantAudit
          ? parsed.workspaceId
          : (parsed.workspaceId ?? view.scope.workspaceId);

        const qs = new URLSearchParams();
        if (effectiveWorkspaceId) qs.set("workspaceId", effectiveWorkspaceId);
        for (const k of ["sourceKind", "decision", "query", "from", "to", "cursor"] as const) {
          if (parsed[k]) qs.set(k, parsed[k]!);
        }
        if (parsed.limit) qs.set("limit", String(parsed.limit));

        const upstream = await fetchGatewayInternal(`/internal/v1/audit?${qs}`, {
          actor,
          signal: request.signal,
        });
        const data = upstreamAuditEnvelope.safeParse(await upstream.json());
        if (!data.success) throw new ApplicationError("unavailable", "审计响应契约异常。");
        return jsonResponse(data.data, viewRevision);
      }

      if (segments.length === 2 && sub === "export" && method === "POST") {
        const body = z
          .strictObject({
            tenantId: uuid,
            workspaceId: uuid.optional(),
            sourceKind: z.string().max(32).optional(),
            decision: z.string().max(32).optional(),
            query: z.string().max(120).optional(),
            from: z.string().max(64).optional(),
            to: z.string().max(64).optional(),
          })
          .parse(await readJson(request, 16 * 1024));

        const { view, viewRevision, actor } = await resolveSessionAndRoles(token, {
          tenantId: body.tenantId,
          workspaceId: body.workspaceId,
        });
        const canExport =
          (view.tenantCapabilities.includes("audit.read") &&
            view.tenantCapabilities.includes("audit.export")) ||
          (view.capabilities.includes("audit.read") && view.capabilities.includes("audit.export"));
        if (!canExport) reject("forbidden");

        const upstream = await fetchGatewayInternal("/internal/v1/audit/export", {
          method: "POST",
          actor,
          body: {
            workspaceId: body.workspaceId,
            sourceKind: body.sourceKind,
            decision: body.decision,
            query: body.query,
            from: body.from,
            to: body.to,
          },
          signal: request.signal,
        });
        const csvText = await upstream.text();
        await execute(token, "command", async ({ db }) => {
          const auditEventId = randomUUID();
          await db.query(
            `INSERT INTO web.audit_event (id, event_key, actor_user_id, tenant_id, workspace_id, action, target_type, outcome, safe_summary)
             VALUES ($1, $2, $3, $4, $5, 'mcp_gateway.audit_exported', 'mcp_gateway_audit', 'generated', $6::jsonb)`,
            [
              auditEventId,
              auditEventId,
              actor.userId,
              body.tenantId,
              body.workspaceId ?? null,
              JSON.stringify({ bytes: Buffer.byteLength(csvText, "utf8") }),
            ],
          );
        });
        return new Response(csvText, {
          status: 200,
          headers: {
            ...privateHeaders,
            "X-Compass-View-Revision": viewRevision,
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="mcp-gateway-audit.csv"',
          },
        });
      }
      reject("not_found");
    }

    // 4. Security & Rug Pull Alerts (/api/web/v1/mcp-gateway/alerts...)
    if (group === "alerts") {
      if (segments.length === 1 && method === "GET") {
        const scope = tenantScopeSchema.parse(query);
        const { view, viewRevision, actor } = await resolveSessionAndRoles(token, scope);
        const canRead =
          view.tenantCapabilities.includes("audit.read") ||
          view.tenantCapabilities.includes("module.admin.security") ||
          view.capabilities.includes("audit.read") ||
          view.capabilities.includes("module.admin.security");
        if (!canRead) reject("forbidden");

        const upstream = await fetchGatewayInternal("/internal/v1/alerts", {
          actor,
          signal: request.signal,
        });
        const data = upstreamListEnvelope.safeParse(await upstream.json());
        if (!data.success) throw new ApplicationError("unavailable", "预警响应契约异常。");
        return jsonResponse(data.data, viewRevision);
      }

      if (segments.length === 2 && sub && method === "PATCH") {
        const alertId = uuid.parse(sub);
        const body = z
          .strictObject({
            tenantId: uuid,
            workspaceId: uuid.optional(),
          })
          .parse(await readJson(request, 8 * 1024));
        const { view, viewRevision, actor } = await resolveSessionAndRoles(token, body);
        const canMutate =
          view.isPlatformAdmin ||
          view.tenantCapabilities.includes("members.write") ||
          view.capabilities.includes("module.admin.capabilities");
        if (!canMutate) reject("forbidden");

        const upstream = await fetchGatewayInternal(`/internal/v1/alerts/${alertId}`, {
          method: "PATCH",
          actor,
          body: {},
          signal: request.signal,
        });
        const data = (await upstream.json()) as Record<string, unknown>;
        return jsonResponse(data, viewRevision);
      }
      reject("not_found");
    }

    // 5. Console Governance Routes (/api/web/v1/mcp-gateway/console/...)
    if (group === "console") {
      const scope = workspaceScopeSchema.parse(query);
      const { view, viewRevision, actor } = await resolveSessionAndRoles(token, scope);
      if (!view.capabilities.includes("module.admin.capabilities")) reject("forbidden");

      if (sub === "catalog" && segments.length === 2 && method === "GET") {
        const { publicMcpUrl } = gatewayConfig();
        const [serversRes, tokensRes, alertsRes] = await Promise.all([
          fetchGatewayInternal("/internal/v1/servers", { actor, signal: request.signal }),
          fetchGatewayInternal("/internal/v1/tokens", { actor, signal: request.signal }),
          fetchGatewayInternal("/internal/v1/alerts", { actor, signal: request.signal }),
        ]);
        const serversData = upstreamServersEnvelope.safeParse(await serversRes.json());
        const tokensData = upstreamListEnvelope.safeParse(await tokensRes.json());
        const alertsData = upstreamListEnvelope.safeParse(await alertsRes.json());
        if (!serversData.success || !tokensData.success || !alertsData.success) {
          throw new ApplicationError("unavailable", "网关控制台目录契约校验未通过。");
        }
        return jsonResponse(
          {
            endpointUrl: publicMcpUrl,
            oauthMetadataUrl: `${publicMcpUrl.replace(/\/mcp$/, "")}/.well-known/oauth-protected-resource`,
            servers: serversData.data.servers,
            tools: serversData.data.tools,
            tokens: tokensData.data.items,
            alerts: alertsData.data.items,
          },
          viewRevision,
        );
      }

      if (sub === "tokens" && segments.length === 2 && method === "POST") {
        const body = z
          .strictObject({
            name: z.string().trim().min(2).max(80),
            workspaceId: uuid,
            boundUserId: uuid,
            actorDisplayName: z.string().trim().min(1).max(80),
            roles: z.array(z.string().min(1).max(32)).min(1).max(6),
            scopes: z.array(z.string().min(1).max(64)).min(1).max(16),
            clientKind: z.enum(["compass_workspace", "external_ide", "collab_bot"]),
            ttlDays: z.number().int().min(1).max(365).optional(),
          })
          .parse(await readJson(request, 16 * 1024));
        const upstream = await fetchGatewayInternal("/internal/v1/tokens", {
          method: "POST",
          actor,
          body,
          signal: request.signal,
        });
        return jsonResponse(await upstream.json(), viewRevision, 201);
      }

      if (sub === "tokens" && third && segments.length === 3 && method === "DELETE") {
        const tokenId = uuid.parse(third);
        await fetchGatewayInternal(`/internal/v1/tokens/${tokenId}`, {
          method: "DELETE",
          actor,
          signal: request.signal,
        });
        return jsonResponse({ status: "revoked" }, viewRevision);
      }

      if (sub === "servers" && third === "probe" && segments.length === 3 && method === "POST") {
        const body = z
          .strictObject({
            endpoint: z.string().trim().min(8).max(512),
            authType: z.enum(["none", "bearer", "hmac_obo"]).optional(),
            secret: z.string().max(512).optional(),
          })
          .parse(await readJson(request, 16 * 1024));
        const upstream = await fetchGatewayInternal("/internal/v1/servers/probe", {
          method: "POST",
          actor,
          body,
          signal: request.signal,
        });
        const payload = (await upstream.json()) as Record<string, unknown>;
        if (upstream.status !== 200) {
          throw new ApplicationError(
            "validation_failed",
            String(
              payload.message ??
                "无法完成 MCP 协议握手或端点未在允许白名单内，请核对 Streamable HTTP 地址。",
            ),
          );
        }
        return jsonResponse(payload, viewRevision, 200);
      }

      if (sub === "servers" && segments.length === 2 && method === "POST") {
        const body = z
          .strictObject({
            slug: z
              .string()
              .trim()
              .min(3)
              .max(64)
              .regex(/^[a-z0-9][a-z0-9_-]*$/),
            name: z.string().trim().min(2).max(100),
            summary: z.string().max(400).optional(),
            scopeLevel: z.enum(["platform_public", "tenant_shared", "workspace_shared"]).optional(),
            endpoint: z.string().trim().min(8).max(512),
            authType: z.enum(["none", "bearer", "hmac_obo"]).optional(),
            secret: z.string().max(512).optional(),
            rawCredential: z.string().max(512).optional(),
            lifecycleState: z.enum(["draft", "staging", "published"]).optional(),
            selectedTools: z
              .array(
                z.strictObject({
                  name: z.string().min(1).max(128),
                  riskTier: z
                    .enum(["L1_read_only", "L2_governed_auto", "L3_hitl_write", "L4_blocked"])
                    .optional(),
                  domainTags: z.array(z.string().max(40)).max(12).optional(),
                  allowedRoles: z.array(z.string().max(32)).max(8).optional(),
                  abacRules: z.record(z.string(), z.unknown()).optional(),
                }),
              )
              .max(64)
              .optional(),
            inlineTools: z
              .array(
                z.strictObject({
                  descriptor: z.strictObject({
                    name: z.string().min(1).max(128),
                    description: z.string().max(4000).optional(),
                    inputSchema: z.record(z.string(), z.unknown()),
                    outputSchema: z.record(z.string(), z.unknown()).nullable().optional(),
                    annotations: z.record(z.string(), z.unknown()).nullable().optional(),
                  }),
                  riskTier: z
                    .enum(["L1_read_only", "L2_governed_auto", "L3_hitl_write", "L4_blocked"])
                    .optional(),
                  domainTags: z.array(z.string().max(40)).max(12).optional(),
                  allowedRoles: z.array(z.string().max(32)).max(8).optional(),
                  abacRules: z.record(z.string(), z.unknown()).optional(),
                }),
              )
              .max(64)
              .optional(),
          })
          .parse(await readJson(request, 128 * 1024));
        if (body.scopeLevel === "platform_public" && !view.isPlatformAdmin) {
          reject("forbidden");
        }
        const upstream = await fetchGatewayInternal("/internal/v1/servers", {
          method: "POST",
          actor,
          body,
          signal: request.signal,
        });
        const payload = (await upstream.json()) as Record<string, unknown>;
        if (upstream.status !== 201) {
          throw new ApplicationError(
            "validation_failed",
            String(payload.message ?? "服务注册校验未通过。"),
          );
        }
        return jsonResponse(payload, viewRevision, 201);
      }

      if (sub === "bindings" && segments.length === 2 && method === "PATCH") {
        const body = z
          .strictObject({
            serverId: uuid,
            enabled: z.boolean(),
            loadingMode: z.enum(["always_load", "deferred", "auto"]).optional(),
          })
          .parse(await readJson(request, 8 * 1024));
        const upstream = await fetchGatewayInternal(
          `/internal/v1/workspaces/${scope.workspaceId}/bindings`,
          {
            method: "PATCH",
            actor,
            body,
            signal: request.signal,
          },
        );
        return jsonResponse(await upstream.json(), viewRevision);
      }

      if (sub === "search-dry-run" && segments.length === 2 && method === "POST") {
        const body = z
          .strictObject({
            role: z.string().max(32).optional(),
            workspaceId: uuid.optional(),
            query: z.string().trim().min(1).max(200),
            domainTags: z.array(z.string().max(40)).max(10).optional(),
            topK: z.number().int().min(1).max(20).optional(),
          })
          .parse(await readJson(request, 16 * 1024));
        const upstream = await fetchGatewayInternal("/internal/v1/search/dry-run", {
          method: "POST",
          actor,
          body: { ...body, workspaceId: body.workspaceId ?? scope.workspaceId },
          signal: request.signal,
        });
        return jsonResponse(await upstream.json(), viewRevision);
      }

      if (sub === "policies" && segments.length === 2 && method === "PUT") {
        const body = z
          .strictObject({
            serverId: uuid,
            remoteName: z.string().min(1).max(128),
            allowedRoles: z.array(z.string().min(1).max(32)).min(1).max(8),
            requiredScopes: z.array(z.string().max(64)).max(16).optional(),
            riskTierOverride: z
              .enum(["L1_read_only", "L2_governed_auto", "L3_hitl_write", "L4_blocked"])
              .nullable()
              .optional(),
            abacRules: z.record(z.string(), z.unknown()).optional(),
          })
          .parse(await readJson(request, 32 * 1024));
        const upstream = await fetchGatewayInternal("/internal/v1/policies", {
          method: "PUT",
          actor,
          body,
          signal: request.signal,
        });
        return jsonResponse(await upstream.json(), viewRevision);
      }

      if (
        sub === "tools" &&
        third &&
        fourth === "lifecycle" &&
        segments.length === 4 &&
        method === "POST"
      ) {
        const toolId = uuid.parse(third);
        const body = z
          .strictObject({
            targetState: z.enum([
              "draft",
              "staging",
              "published",
              "deprecated",
              "quarantined",
              "retired",
            ]),
            reason: z.string().max(300).optional(),
            replacementTool: z.string().max(128).nullable().optional(),
            resignDriftedSchema: z.boolean().optional(),
          })
          .parse(await readJson(request, 16 * 1024));
        const upstream = await fetchGatewayInternal(`/internal/v1/tools/${toolId}/lifecycle`, {
          method: "POST",
          actor,
          body,
          signal: request.signal,
        });
        const payload = (await upstream.json()) as Record<string, unknown>;
        if (upstream.status !== 200) {
          throw new ApplicationError(
            "validation_failed",
            String(payload.message ?? "工具生命周期流转校验未通过。"),
          );
        }
        return jsonResponse(payload, viewRevision, 200);
      }

      if (sub === "redteam" && segments.length === 2 && method === "POST") {
        const body = z
          .strictObject({
            schemaDriftPoisoned: z.boolean().optional(),
            simulateDownstreamTimeout: z.boolean().optional(),
            resetCounter: z.boolean().optional(),
            resetBreaker: z.boolean().optional(),
          })
          .parse(await readJson(request, 8 * 1024));
        const upstream = await fetchGatewayInternal("/internal/v1/redteam/simulate", {
          method: "POST",
          actor,
          body,
          signal: request.signal,
        });
        if (upstream.status === 404) reject("not_found");
        return jsonResponse(await upstream.json(), viewRevision);
      }
    }

    reject("not_found");
  } catch (error) {
    return errorResponse(error);
  }
}

function viewFallbackWorkspace(query: Record<string, string>): string | undefined {
  return query.workspaceId && uuid.safeParse(query.workspaceId).success
    ? query.workspaceId
    : undefined;
}
