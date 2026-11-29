import "server-only";
import { z } from "zod";
import { isModelContract } from "../../contracts/model-contract";
import { uuid } from "../../contracts/web";
import { requestModelAgent } from "../agent-api";
import { execute } from "../composition";
import { reject } from "../platform/errors";
import { errorResponse, readJson } from "./responses";
import { requireCsrf, requireSameOrigin, tokenFromCookie } from "./security";

const scope = z.strictObject({ tenantId: uuid, workspaceId: uuid });

type RouteMatch = {
  agentPath: string;
  purpose: "plugin_use" | "plugin_review" | "plugin_catalog_read";
  inputSchema?: string;
  responseSchema?: string;
  timeoutMs?: number;
};

function matchPluginRoute(parts: string[], method: string): RouteMatch {
  const [resource, id, action] = parts;
  if (parts.length === 1 && resource === "marketplace" && method === "GET") {
    return {
      agentPath: "/v1/plugins/marketplace",
      purpose: "plugin_use",
      responseSchema: "PluginMarketplaceResponse",
    };
  }
  if (resource === "connections") {
    if (parts.length === 1 && method === "GET") {
      return {
        agentPath: "/v1/plugins/connections",
        purpose: "plugin_use",
        responseSchema: "PluginConnectionListResponse",
      };
    }
    if (parts.length === 1 && method === "POST") {
      return {
        agentPath: "/v1/plugins/connections",
        purpose: "plugin_use",
        inputSchema: "PluginConnectionSaveInput",
        responseSchema: "PluginConnectionView",
        timeoutMs: 15_000,
      };
    }
    if (parts.length === 2 && id === "probe" && method === "POST") {
      return {
        agentPath: "/v1/plugins/connections/probe",
        purpose: "plugin_use",
        inputSchema: "PluginConnectionProbeInput",
        responseSchema: "PluginConnectionProbeResponse",
        timeoutMs: 15_000,
      };
    }
    if (parts.length === 2 && method === "PATCH") {
      return {
        agentPath: `/v1/plugins/connections/${uuid.parse(id)}`,
        purpose: "plugin_use",
        inputSchema: "PluginConnectionPatchInput",
        responseSchema: "PluginConnectionView",
        timeoutMs: 15_000,
      };
    }
    if (parts.length === 2 && method === "DELETE") {
      return {
        agentPath: `/v1/plugins/connections/${uuid.parse(id)}`,
        purpose: "plugin_use",
        inputSchema: "PluginConnectionDeleteInput",
      };
    }
  }
  if (resource === "catalog") {
    if (parts.length === 1 && method === "GET") {
      return {
        agentPath: "/v1/plugins/catalog",
        purpose: "plugin_catalog_read",
        responseSchema: "PluginCatalogListResponse",
      };
    }
    if (parts.length === 1 && method === "POST") {
      return {
        agentPath: "/v1/plugins/catalog",
        purpose: "plugin_use",
        inputSchema: "PluginCatalogCreate",
        responseSchema: "PluginCatalogItemView",
      };
    }
    if (parts.length === 2 && method === "PATCH") {
      return {
        agentPath: `/v1/plugins/catalog/${uuid.parse(id)}`,
        purpose: "plugin_use",
        inputSchema: "PluginCatalogUpdate",
        responseSchema: "PluginCatalogItemView",
      };
    }
    if (parts.length === 3 && action === "check" && method === "POST") {
      return {
        agentPath: `/v1/plugins/catalog/${uuid.parse(id)}/check`,
        purpose: "plugin_use",
        inputSchema: "PluginCheckInput",
        responseSchema: "PluginCatalogItemView",
        timeoutMs: 15_000,
      };
    }
    if (parts.length === 3 && action === "submit" && method === "POST") {
      return {
        agentPath: `/v1/plugins/catalog/${uuid.parse(id)}/submit`,
        purpose: "plugin_use",
        inputSchema: "PluginCatalogSubmitInput",
        responseSchema: "PluginCatalogItemView",
      };
    }
    if (parts.length === 3 && action === "review" && method === "POST") {
      return {
        agentPath: `/v1/plugins/catalog/${uuid.parse(id)}/review`,
        purpose: "plugin_review",
        inputSchema: "PluginCatalogReviewInput",
        responseSchema: "PluginCatalogItemView",
      };
    }
    if (parts.length === 3 && action === "disable" && method === "POST") {
      return {
        agentPath: `/v1/plugins/catalog/${uuid.parse(id)}/disable`,
        purpose: "plugin_review",
        inputSchema: "PluginDisableInput",
        responseSchema: "PluginCatalogItemView",
      };
    }
  }
  return reject("not_found");
}

export async function handlePluginsRequest(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const prefix = "/api/web/v1/plugins/";
    if (!url.pathname.startsWith(prefix)) reject("not_found");
    const parts = url.pathname.slice(prefix.length).split("/").filter(Boolean);
    const method = request.method;
    if (method !== "GET" && method !== "POST" && method !== "PATCH" && method !== "DELETE") {
      reject("not_found");
    }
    const matched = matchPluginRoute(parts, method);
    const token = tokenFromCookie(request.headers.get("cookie"));
    if (method !== "GET") {
      requireSameOrigin(request);
      requireCsrf(request, token);
    }
    const query: Record<string, string> = {};
    for (const [key, value] of url.searchParams) {
      if (Object.hasOwn(query, key)) reject("validation_failed");
      query[key] = value;
    }
    const target = scope.parse(query);
    const authorization = await execute(token, "query", async ({ models }) => {
      if (matched.purpose === "plugin_catalog_read") {
        try {
          return await models.authorize(token, {
            kind: "tenant",
            purpose: "plugin_review",
            ...target,
          });
        } catch (err) {
          if ((err as { code?: string }).code !== "forbidden") throw err;
          return models.authorize(token, { kind: "tenant", purpose: "plugin_use", ...target });
        }
      }
      return models.authorize(token, { kind: "tenant", purpose: matched.purpose, ...target });
    });
    const input = method === "GET" ? undefined : await readJson(request, 64 * 1024);
    if (matched.inputSchema && !isModelContract(matched.inputSchema, input))
      reject("validation_failed");
    if (method !== "GET" && !matched.inputSchema) z.strictObject({}).parse(input);
    return await requestModelAgent({
      path: matched.agentPath,
      method,
      input,
      schema: matched.responseSchema,
      context: authorization.value,
      revision: authorization.viewRevision,
      signal: request.signal,
      timeoutMs: matched.timeoutMs ?? 12_000,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
