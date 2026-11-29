import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ authorize: vi.fn(), upstream: vi.fn() }));
vi.mock("../../src/server/composition", () => ({
  execute: async (
    _token: string,
    _mode: string,
    work: (services: { models: { authorize: typeof mocks.authorize } }) => Promise<unknown>,
  ) => ({ value: await work({ models: { authorize: mocks.authorize } }), viewRevision: "1" }),
}));
vi.mock("../../src/server/agent-api", () => ({ requestModelAgent: mocks.upstream }));

import { handleWebRequest } from "../../src/server/http/handler";
import { ApplicationError } from "../../src/server/platform/errors";
import { csrfToken } from "../../src/server/http/security";

const tenant = "10000000-0000-4000-8000-000000000001";
const workspace = "20000000-0000-4000-8000-000000000002";
const itemId = "30000000-0000-4000-8000-000000000003";
const token = "b".repeat(43);
const qs = `tenantId=${tenant}&workspaceId=${workspace}`;

function pluginRequest(
  suffix: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(`https://compass.example/api/web/v1/plugins/${suffix}?${qs}`, {
    method,
    headers: {
      cookie: `__Host-compass-session=${token}`,
      origin: "https://compass.example",
      ...(method === "GET"
        ? {}
        : {
            "content-type": "application/json",
            "x-csrf-token": csrfToken(token),
          }),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

beforeEach(() => {
  vi.stubEnv("WEB_PUBLIC_ORIGIN", "https://compass.example");
  vi.clearAllMocks();
  mocks.authorize.mockImplementation(async (_tok, scope) => ({
    actor_user_id: "user-a",
    scope: { kind: "tenant", tenant_id: tenant, workspace_id: workspace },
    purpose: scope.purpose,
  }));
  mocks.upstream.mockResolvedValue(Response.json({ items: [] }));
});

describe("plugins marketplace & personal MCP BFF", () => {
  it("authorizes marketplace and personal connection reads with plugin_use", async () => {
    const res = await handleWebRequest(pluginRequest("marketplace", "GET"));
    expect(res.status).toBe(200);
    expect(mocks.authorize).toHaveBeenCalledWith(token, {
      kind: "tenant",
      purpose: "plugin_use",
      tenantId: tenant,
      workspaceId: workspace,
    });
    expect(mocks.upstream).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/v1/plugins/marketplace",
        schema: "PluginMarketplaceResponse",
      }),
    );
  });

  it("validates PluginConnectionSaveInput and blocks CSRF / cross-origin / forged actor fields", async () => {
    const validSave = {
      name: "内网大促 MCP",
      endpoint: "http://127.0.0.1:8198/mcp",
      authType: "bearer",
      token: "secret-1",
      enabled: true,
      loadingMode: "deferred",
      selectedTools: "all",
      toolPolicies: [],
    };
    const badHeaderCases: Record<string, string>[] = [
      { origin: "https://evil.example" },
      { "x-csrf-token": "" },
    ];
    for (const badHeaders of badHeaderCases) {
      expect(
        (await handleWebRequest(pluginRequest("connections", "POST", validSave, badHeaders)))
          .status,
      ).toBe(403);
    }
    expect(
      (
        await handleWebRequest(
          pluginRequest("connections", "POST", { ...validSave, actor_user_id: "forged" }),
        )
      ).status,
    ).toBe(422);
    expect(mocks.upstream).not.toHaveBeenCalled();

    mocks.upstream.mockResolvedValueOnce(Response.json({ id: itemId }, { status: 201 }));
    const ok = await handleWebRequest(pluginRequest("connections", "POST", validSave));
    expect(ok.status).toBe(201);
    expect(mocks.upstream).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/v1/plugins/connections",
        method: "POST",
        schema: "PluginConnectionView",
      }),
    );
  });

  it("enforces plugin_review on catalog approve/disable and falls back on catalog GET for members", async () => {
    // Member without admin role falls back to plugin_use on GET /catalog
    mocks.authorize
      .mockRejectedValueOnce(new ApplicationError("forbidden", "需要管理员权限"))
      .mockResolvedValueOnce({
        actor_user_id: "member-a",
        scope: { kind: "tenant", tenant_id: tenant, workspace_id: workspace },
        purpose: "plugin_use",
      });
    const listRes = await handleWebRequest(pluginRequest("catalog", "GET"));
    expect(listRes.status).toBe(200);
    expect(mocks.upstream).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/v1/plugins/catalog",
        context: expect.objectContaining({ purpose: "plugin_use" }),
      }),
    );

    // Same member calling POST /catalog/:id/disable gets 403 and never reaches Agent
    mocks.upstream.mockClear();
    mocks.authorize.mockRejectedValueOnce(new ApplicationError("forbidden", "需要管理员权限"));
    const disableRes = await handleWebRequest(
      pluginRequest(`catalog/${itemId}/disable`, "POST", { revision: 1, reason: "越权尝试" }),
    );
    expect(disableRes.status).toBe(403);
    expect(mocks.upstream).not.toHaveBeenCalled();
  });
});
