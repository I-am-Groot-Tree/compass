import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ authorize: vi.fn(), fetch: vi.fn() }));
vi.mock("../../src/server/composition", () => ({
  execute: async (
    _token: string,
    _mode: string,
    work: (services: { models: { authorize: typeof mocks.authorize } }) => Promise<unknown>,
  ) => ({ value: await work({ models: { authorize: mocks.authorize } }), viewRevision: "42" }),
}));
import { handleWebRequest } from "../../src/server/http/handler";
import { csrfToken } from "../../src/server/http/security";
import { ApplicationError } from "../../src/server/platform/errors";
const id = "96600000-0000-4000-8000-000000000001";
const token = "a".repeat(43);
function request(path: string, method = "GET", input?: unknown) {
  return new Request(`https://site.test/api/web/v1/${path}?tenantId=${id}&workspaceId=${id}`, {
    method,
    headers: {
      cookie: "__Host-compass-session=" + token,
      origin: "https://site.test",
      "x-csrf-token": csrfToken(token),
      "content-type": "application/json",
    },
    ...(input ? { body: JSON.stringify(input) } : {}),
  });
}
beforeEach(() => {
  vi.stubEnv("WEB_PUBLIC_ORIGIN", "https://site.test");
  vi.stubEnv("COMPASS_AGENT_SERVICE_TOKEN", "test-only");
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.authorize.mockReset();
  mocks.fetch.mockReset();
  mocks.authorize.mockImplementation(async (_token, scope) => ({
    actor_user_id: id,
    scope: { kind: "tenant", tenant_id: id, workspace_id: id },
    purpose: scope.purpose,
  }));
});
describe("dashboard and report BFF", () => {
  it("validates upstream response while allowing filtered queries with read-only grants", async () => {
    mocks.fetch.mockImplementation(async () => Response.json({ datasets: {}, filter_options: {} }));
    const result = await handleWebRequest(
      request("dashboards/" + id + "/query", "POST", { filters: { region: "华北" } }),
    );
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(mocks.authorize).toHaveBeenCalledWith(
      token,
      expect.objectContaining({ purpose: "dashboard_read" }),
    );
    mocks.fetch.mockImplementationOnce(async () =>
      Response.json({ items: [{ secret: "internal" }] }),
    );
    const invalid = await handleWebRequest(request("dashboards"));
    expect(invalid.status).toBe(503);
    expect(await invalid.text()).not.toContain("internal");
  });
  it("enforces report and automation grants before publication and rejects an untrusted actor override", async () => {
    mocks.authorize.mockImplementation(async (_t, { purpose }) => {
      if (purpose === "schedule_manage") throw new ApplicationError("forbidden", "无权创建计划");
      return {};
    });
    const input = { draft_id: id, include_report: true, daily_refresh: true };
    const denied = await handleWebRequest(request("dashboards/publish", "POST", input));
    expect(denied.status).toBe(403);
    expect(mocks.authorize.mock.calls.map((c) => c[1].purpose)).toEqual([
      "report_read",
      "schedule_manage",
    ]);
    expect(
      (
        await handleWebRequest(
          request("dashboards/publish", "POST", { ...input, actor_user_id: id }),
        )
      ).status,
    ).toBe(422);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it("restricts rule history mutations to the administrator purpose and requires CSRF", async () => {
    mocks.authorize.mockRejectedValue(new ApplicationError("forbidden", "需要管理员权限"));
    const rollback = request("skills/sample/learned/rollback", "POST", { version_id: id });
    rollback.headers.delete("x-csrf-token");
    expect((await handleWebRequest(rollback)).status).toBe(403);
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(
      (
        await handleWebRequest(
          request("skills/sample/learned/rollback", "POST", { version_id: id }),
        )
      ).status,
    ).toBe(403);
    expect(mocks.authorize).toHaveBeenCalledWith(
      token,
      expect.objectContaining({ purpose: "plugin_learned_admin" }),
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
