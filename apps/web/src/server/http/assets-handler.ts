import "server-only";
import { z } from "zod";
import { isModelContract } from "../../contracts/model-contract";
import { uuid } from "../../contracts/web";
import { boundedJson, fetchAgent } from "../agent-transport";
import { execute } from "../composition";
import type { AssetPurpose } from "../modules/models/application/asset-authorization";
import { ApplicationError, reject } from "../platform/errors";
import { jsonResponse, readJson } from "./responses";
import { requireCsrf, requireSameOrigin } from "./security";

type AssetRoute = {
  purpose: AssetPurpose | "plugin_use";
  response: string;
  input?: string;
  keys?: string[];
};

function route(parts: string[], method: string): AssetRoute {
  const [resource, id, op, action] = parts;
  if (resource === "dashboards") {
    if (parts.length === 1 && method === "GET")
      return {
        purpose: "dashboard_read",
        response: "DashboardList",
        keys: ["category", "status", "source_run_id"],
      };
    if (parts.length === 2 && id === "publish" && method === "POST")
      return { purpose: "dashboard_write", response: "DashboardDetail", input: "DashboardPublish" };
    uuid.parse(id);
    if (parts.length === 2 && method === "GET")
      return { purpose: "dashboard_read", response: "DashboardDetail" };
    if (parts.length === 3 && method === "POST" && op === "query")
      return {
        purpose: "dashboard_read",
        response: "DashboardQueryResult",
        input: "DashboardQuery",
      };
    if (parts.length === 3 && method === "POST" && op === "refresh")
      return {
        purpose: "dashboard_write",
        response: "DashboardRefreshResult",
        input: "DashboardRefresh",
      };
  }
  if (resource === "reports" && method === "GET") {
    if (parts.length === 1)
      return {
        purpose: "report_read",
        response: "ReportList",
        keys: ["view", "category", "q", "offset", "limit"],
      };
    if (parts.length === 2) {
      uuid.parse(id);
      return { purpose: "report_read", response: "ReportDetail", keys: ["kind", "item_key"] };
    }
  }
  if (resource === "skills" && /^[a-z][a-z0-9_-]{0,63}$/.test(id ?? "")) {
    if (parts.length === 3 && method === "GET" && op === "scripts")
      return { purpose: "plugin_use", response: "SkillScriptPage" };
    if (parts.length === 3 && op === "learned" && method === "GET")
      return { purpose: "plugin_use", response: "SkillLearnedPage" };
    if (parts.length === 3 && op === "learned" && method === "PUT")
      return {
        purpose: "plugin_learned_admin",
        response: "SkillLearnedView",
        input: "SkillLearnedEdit",
      };
    if (parts.length === 4 && op === "learned" && action === "rollback" && method === "POST")
      return {
        purpose: "plugin_learned_admin",
        response: "SkillLearnedView",
        input: "SkillLearnedRollback",
      };
  }
  return reject("not_found");
}

export async function handleAssetRequest(
  request: Request,
  token: string,
  path: string[],
  query: Record<string, string>,
) {
  const matched = route(path, request.method);
  const { tenantId, workspaceId, ...params } = query;
  const target = z.object({ tenantId: uuid, workspaceId: uuid }).parse({ tenantId, workspaceId });
  if (Object.keys(params).some((key) => !matched.keys?.includes(key))) reject("validation_failed");
  let input: unknown;
  if (matched.input) {
    requireSameOrigin(request);
    requireCsrf(request, token);
    input = await readJson(request);
    if (!isModelContract(matched.input, input)) reject("validation_failed");
  }
  const auth = await execute(token, "query", async ({ models }) => {
    const authorize = (purpose: AssetRoute["purpose"] | "schedule_manage") =>
      models.authorize(token, { ...target, kind: "tenant", purpose });
    if (matched.input === "DashboardPublish") {
      const publish = input as { include_report?: boolean; daily_refresh?: boolean };
      if (publish.include_report !== false) await authorize("report_read");
      if (publish.daily_refresh) await authorize("schedule_manage");
    }
    return authorize(matched.purpose);
  });
  const serviceToken = process.env.COMPASS_AGENT_SERVICE_TOKEN;
  const unavailable = () => new ApplicationError("unavailable", "经营资产服务暂时不可用，请重试。");
  if (!serviceToken) throw unavailable();
  const search = new URLSearchParams(params).toString();
  const upstream = await fetchAgent(
    {
      path: `/internal/v1/${path.join("/")}${search ? "?" + search : ""}`,
      method: request.method,
      input,
      context: auth.value,
    },
    serviceToken,
    AbortSignal.any([
      request.signal,
      AbortSignal.timeout(path.at(-1) === "refresh" ? 120000 : 20000),
    ]),
  );
  if (!upstream.ok) {
    await upstream.body?.cancel();
    if (upstream.status === 403) reject("forbidden", "当前账号已失去访问此资产所需的权限。");
    if (upstream.status === 404) reject("not_found", "这份资产不存在或已过期。");
    if (upstream.status === 409) reject("conflict", "资产版本或状态已变化，请重新读取。");
    if (upstream.status === 422) reject("validation_failed", "请检查查询条件、日期或提交的内容。");
    throw unavailable();
  }
  if (!upstream.headers.get("content-type")?.includes("application/json")) {
    await upstream.body?.cancel();
    throw unavailable();
  }
  const result = await boundedJson(upstream, unavailable);
  if (!isModelContract(matched.response, result)) throw unavailable();
  return jsonResponse(result, auth.viewRevision);
}
