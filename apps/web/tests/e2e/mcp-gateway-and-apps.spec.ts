import { expect, test, type Page, type Route } from "@playwright/test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { components } from "../../src/generated/api";
import { DEFAULT_TEMPLATES } from "../../src/server/modules/access/domain/permissions";
import { DurableAnalysisFixture, fixtureProviderId } from "./durable-analysis.fixture";

type S = components["schemas"];
const tenantId = "99500000-0000-4000-8000-000000000010";
const hqWorkspaceId = "99500000-0000-4000-8000-000000000020";
const eastWorkspaceId = "99500000-0000-4000-8000-000000000021";
const analystEastBindingId = "99500000-0000-4000-8000-000000000041";
const origin = `http://127.0.0.1:${process.env.WEB_TEST_PORT ?? 8110}`;

async function setAnalystModelsInvoke(enabled: boolean) {
  const dbUrl = new URL(process.env.WEB_TEST_DATABASE_URL!);
  const adminUrl = new URL(
    process.env.WEB_TEST_ADMIN_URL ??
      "postgresql://compass:compass_local_only@127.0.0.1:55432/compass",
  );
  adminUrl.pathname = dbUrl.pathname;
  const client = new pg.Client({ connectionString: adminUrl.toString() });
  await client.connect();
  try {
    await client.query("SET ROLE compass_web_owner");
    const perms = enabled
      ? [...DEFAULT_TEMPLATES.analyst, "models.invoke"]
      : [...DEFAULT_TEMPLATES.analyst];
    await client.query(
      "UPDATE web.workspace_member SET permission_keys=$2,version=version+1 WHERE id=$1",
      [analystEastBindingId, perms],
    );
    await client.query("UPDATE web.tenant SET authz_version=authz_version+1 WHERE id=$1", [
      tenantId,
    ]);
  } finally {
    await client.end();
  }
}

async function login(
  page: Page,
  user: "admin" | "analyst" | "auditor",
  workspaceId = eastWorkspaceId,
  pageId = "analysis-new",
) {
  const response = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin },
    data: {
      loginName: `teaching.${user}`,
      password: process.env.WEB_TEST_PASSWORD,
    },
  });
  expect(response.status()).toBe(200);
  const session = await page.request.get("/api/web/v1/session", {
    params: { tenantId, workspaceId, pageId },
  });
  expect(session.status()).toBe(200);
  const revision = session.headers()["x-compass-view-revision"];
  expect(revision).toBeTruthy();
  return revision;
}

function reply(route: Route, revision: string, json: unknown, status = 200) {
  return route.fulfill({
    status,
    json,
    headers: { "X-Compass-View-Revision": revision, "Cache-Control": "no-store" },
  });
}

async function assertNoHorizontalOverflow(page: Page) {
  const ok = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  );
  expect(ok).toBe(true);
}

test.describe("Lesson 31: Enterprise MCP Gateway Console, Security Audit & Dual Chat MCP Apps", () => {
  test("Console 5 tabs: CP-01 token, CP-02 SSRF & 5-step registration, dry-run search, Rug Pull CP-05 diff review, and auditor/admin audit CSV", async ({
    page,
  }) => {
    await login(page, "admin", eastWorkspaceId, "capabilities-mcp");
    await page.goto(`/t/${tenantId}/w/${eastWorkspaceId}/admin/capabilities/mcp`);
    await expect(page.getByRole("heading", { name: "MCP 工具网关", level: 2 })).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // 1. Tab 1: Issue Controlled Token -> assert CP-01 -> Revoke modal focuses Cancel by default
    await page.getByRole("button", { name: "签发受控令牌" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "立即签发令牌" }).click();
    await expect(dialog).toContainText(
      "请立即复制并妥善保存此网关访问令牌。关闭窗口后系统仅保留掩码前缀，不再显示完整密钥。",
    );
    await dialog.getByRole("button", { name: "我已妥善保存，关闭窗口" }).click();
    await expect(dialog).toBeHidden();

    // Open revoke confirmation modal -> verify Cancel is focused by default (UI style guide)
    await page.getByRole("button", { name: "吊销" }).first().click();
    const revokeModal = page.getByRole("dialog");
    await expect(revokeModal.getByRole("button", { name: "取消" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(revokeModal).toBeHidden();

    // 2. Tab 2: Verify 3 builtin MCP Servers & 5-Step Registration Wizard with SSRF CP-02
    await page.getByRole("button", { name: /上游服务与工作区绑定/ }).click();
    await expect(page.getByText("compass-dynamic-dashboard-mcp")).toBeVisible();
    await expect(page.getByText("data-profiling-bi-mcp")).toBeVisible();
    await expect(page.getByText("omni-marketing-ops-mcp")).toBeVisible();

    await page.getByRole("button", { name: "五步向导注册新服务" }).click();
    const wizard = page.getByRole("dialog");
    // Step 1: Enter illegal cloud metadata SSRF endpoint 169.254.169.254
    const endpointInput = wizard.getByLabel("上游 Streamable HTTP 端点 URL");
    await endpointInput.fill("http://169.254.169.254/latest/meta-data");
    await wizard.getByRole("button", { name: "下一步" }).click();
    // Step 2 -> Step 3
    await wizard.getByRole("button", { name: "下一步" }).click();
    await wizard.getByRole("button", { name: "探测并校验端点" }).click();
    await expect(wizard.getByRole("alert")).toContainText(
      "无法完成 MCP 协议握手或端点未在允许白名单内",
    );

    // Go back to Step 1 and enter valid whitelisted local fixture upstream
    await wizard.getByRole("button", { name: "上一步" }).click();
    await wizard.getByRole("button", { name: "上一步" }).click();
    const customSlug = `e2e-custom-${Date.now().toString(36).slice(-5)}-mcp`;
    await wizard.getByLabel(/服务唯一标识/).fill(customSlug);
    const gatewayPublic = process.env.MCP_GATEWAY_URL ?? "http://127.0.0.1:8105";
    await endpointInput.fill(`${gatewayPublic}/internal/upstreams/custom-demo/mcp`);
    await wizard.getByRole("button", { name: "下一步" }).click();
    // Step 2: Secret input (write-only)
    await wizard.getByLabel(/上游服务密钥/).fill("sk_e2e_never_echo_965");
    await wizard.getByRole("button", { name: "下一步" }).click();
    // Step 3: Probe succeeds -> tools listed
    await wizard.getByRole("button", { name: "探测并校验端点" }).click();
    await expect(wizard.getByText("reconcile_settlement_batch")).toBeVisible();
    await wizard.getByRole("button", { name: "下一步" }).click();
    // Step 4 -> Step 5 -> Finish registration
    await wizard.getByRole("button", { name: "下一步" }).click();
    await wizard.getByRole("button", { name: "锁定指纹并完成注册" }).click();
    await expect(wizard).toBeHidden();
    await expect(page.getByText(customSlug)).toBeVisible();
    expect(await page.content()).not.toContain("sk_e2e_never_echo_965");

    // 3. Tab 3: Dynamic Tool Search Dry-Run (analyst sees L1 hits & L3 filtered out by RBAC)
    await page.getByRole("button", { name: "动态工具检索试跑台" }).click();
    await page.getByRole("button", { name: "执行检索试跑" }).click();
    await expect(page.getByRole("heading", { name: /召回命中的已授权工具/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: /前置治理过滤剔除项/ })).toBeVisible();
    await expect(page.getByText(/RBAC · 当前角色或 Scope 无权限/).first()).toBeVisible();

    // 4. Tab 5: Simulate Rug Pull Schema Drift -> CP-05 alert -> Security Alerts page -> Diff Review & Restore
    await page.getByRole("button", { name: "质量评估与六态生命周期" }).click();
    await page.getByRole("button", { name: "模拟远端 Rug Pull 契约篡改" }).click();
    await expect(page.getByText(/安全熔断：网关纳管服务/).first()).toBeVisible();

    // Visit admin/security/alerts as admin -> verify CP-05 alert & diff viewer
    await page.goto(`/t/${tenantId}/admin/security/alerts`);
    await expect(page.getByRole("heading", { name: "健康与安全预警", level: 2 })).toBeVisible();
    await expect(page.getByText(/安全熔断：网关纳管服务/).first()).toBeVisible();
    await page.getByRole("button", { name: "查看契约指纹对比" }).first().click();
    await expect(page.getByText("准入锁定契约 (Approved Snapshot)")).toBeVisible();

    // Jump back to gateway lifecycle review & restore locked contract
    await page.goto(`/t/${tenantId}/w/${eastWorkspaceId}/admin/capabilities/mcp?tab=lifecycle`);
    await page.getByRole("button", { name: "复审漂移契约" }).first().click();
    const diffDrawer = page.getByRole("dialog");
    await expect(diffDrawer).toContainText("Rug Pull 契约指纹失配复审");
    await diffDrawer.getByRole("button", { name: "回退远端篡改并恢复原契约" }).click();
    await expect(diffDrawer).toBeHidden();

    // Narrow 390px layout check on Console
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 1440, height: 1000 });

    // 5. Audit Ledger & CSV Export (admin) + Read-Only Verification (auditor)
    await page.goto(`/t/${tenantId}/admin/security/audit?tab=mcp`);
    await expect(
      page.getByRole("heading", { name: "MCP 网关工具调用审计", level: 2 }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "查看证据链" }).first()).toBeVisible();

    // Open Evidence Chain drawer
    await page.getByRole("button", { name: "查看证据链" }).first().click();
    const auditDrawer = page.getByRole("dialog");
    await expect(auditDrawer).toContainText("脱敏入参快照");
    await page.keyboard.press("Escape");

    // Empty filter state -> CP-03
    await page.getByPlaceholder("trace_id / 工具名 / 调用人").fill("nonexistent_trace_xyz_99999");
    await page.getByRole("button", { name: "筛选" }).click();
    await expect(page.getByText("当前筛选条件下暂无匹配的网关工具调用审计记录。")).toBeVisible();
    await page.getByRole("button", { name: "重置" }).click();

    // Export CSV as admin
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出网关审计 CSV" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain(".csv");

    // Login as auditor -> verify read-only access on security-alerts & security-audit
    await login(page, "auditor", hqWorkspaceId, "security-alerts");
    await page.goto(`/t/${tenantId}/admin/security/alerts`);
    await expect(page.getByText(/当前账号为只读审计视角/)).toBeVisible();
    await expect(page.getByRole("button", { name: "标记已处理" })).toHaveCount(0);
  });

  test("Analyst Chat session renders BOTH sandboxed MCP Apps, enforces null-origin & ABAC CP-06, drills down live, and syncs to composer", async ({
    page,
  }) => {
    await setAnalystModelsInvoke(true);
    try {
      const revision = await login(page, "analyst", eastWorkspaceId, "analysis-new");
      const supported = { state: "supported", reason: "Lesson 31 E2E" };
      await page.route("**/api/web/v1/models/available?**", (route) =>
        reply(route, revision, {
          items: [
            {
              id: fixtureProviderId,
              alias: "第31课分析模型",
              api_model: "lesson31-fixture",
              kind: "llm",
              capabilities: {
                sync: supported,
                stream: supported,
                tools: supported,
                thinking: supported,
                json_output: supported,
                schema_output: supported,
                reasoning_efforts: [],
              },
            },
          ],
        }),
      );
      await page.route("**/api/web/v1/analysis/prompt-starters?**", (route) =>
        reply(route, revision, {
          generation: 1,
          analysis: [],
          models: [],
          default_choice: null,
          tool_description: null,
          workflow_parts: [],
        } satisfies S["PromptStarterCards"]),
      );
      await page.route("**/api/web/v1/plugins/catalog?**", (route) =>
        reply(route, revision, { workflows: [], skills: [] }),
      );
      await page.route("**/api/web/v1/mcp/connections?**", (route) =>
        reply(route, revision, { items: [] }),
      );

      const fixture = new DurableAnalysisFixture(page, revision);
      await fixture.install();

      await page.goto(`/t/${tenantId}/w/${eastWorkspaceId}/analysis`);
      fixture.holdNext();

      const composerInput = page.locator("textarea").first();
      await composerInput.fill("请展示华东大区毛利率异常下钻探索视图与动态经营看板");
      await composerInput.press("Enter");

      await expect.poll(() => fixture.runs.size).toBe(1);
      const stepNodeId = randomUUID();
      const explorerNodeId = randomUUID();
      const dashboardNodeId = randomUUID();
      const nowMs = Date.now();

      fixture.publishExecution({
        id: stepNodeId,
        revision: 1,
        kind: "model",
        status: "running",
        title: "分析请求",
        startedAtMs: nowMs,
        dependsOn: [],
        display: { policy: "summary", language: "text" },
      });
      fixture.publishExecution({
        id: explorerNodeId,
        parentId: stepNodeId,
        revision: 1,
        kind: "tool",
        status: "completed",
        title: "render_metric_explorer_app",
        startedAtMs: nowMs + 10,
        endedAtMs: nowMs + 45,
        dependsOn: [],
        display: { policy: "summary", language: "text" },
        mcpApp: {
          resourceUri: "ui://data-explorer/metric-drilldown",
          serverSlug: "data-profiling-bi-mcp",
          title: "数据探查与异常诊断 MCP Server",
          initialArgs: { region: "east", channel: "all", window: "30d" },
          traceId: "tr_e2e_explorer_965",
        },
      });
      fixture.publishExecution({
        id: dashboardNodeId,
        parentId: stepNodeId,
        revision: 1,
        kind: "tool",
        status: "completed",
        title: "render_dashboard_app",
        startedAtMs: nowMs + 50,
        endedAtMs: nowMs + 85,
        dependsOn: [],
        display: { policy: "summary", language: "text" },
        mcpApp: {
          resourceUri: "ui://compass-dashboard/viewer",
          serverSlug: "compass-dynamic-dashboard-mcp",
          title: "通用动态看板 MCP Server",
          initialArgs: { dashboard_id: "east_overview" },
          traceId: "tr_e2e_dashboard_965",
        },
      });
      fixture.release();

      // 1. Both sandboxed MCP App cards mount in analyst's Chat turn
      const explorerCard = page.locator('[data-mcp-app-uri="ui://data-explorer/metric-drilldown"]');
      const dashboardCard = page.locator('[data-mcp-app-uri="ui://compass-dashboard/viewer"]');
      await expect(explorerCard).toBeVisible();
      await expect(dashboardCard).toBeVisible();

      const explorerIframeEl = explorerCard.locator("iframe.mcp-app-iframe");
      await expect(explorerIframeEl).toHaveAttribute("sandbox", "allow-scripts");

      const explorerFrame = explorerCard.frameLocator("iframe.mcp-app-iframe");
      const dashboardFrame = dashboardCard.frameLocator("iframe.mcp-app-iframe");

      // Verify initial live data loaded through Host Bridge -> BFF -> Gateway -> Upstream
      await expect(explorerFrame.locator("#k-margin")).toBeVisible();
      await expect(dashboardFrame.locator("#kpi-grid .kpi").first()).toBeVisible();

      // Assert opaque null-origin sandbox blocks cookie access inside iframe!
      const cookieBlocked = await explorerFrame.locator("body").evaluate(() => {
        try {
          void document.cookie;
          return false;
        } catch {
          return true;
        }
      });
      expect(cookieBlocked).toBe(true);

      // 2. Drill down into Live Commerce channel inside explorer iframe
      await explorerFrame.locator("#f-channel").selectOption("live");
      await expect(explorerFrame.locator("#viz-subtitle")).toContainText("直播");

      // 3. Attempt unauthorized North region -> Gateway ABAC intercepts with CP-06 -> Recover to East
      await explorerFrame.locator("#f-region").selectOption("north");
      await expect(explorerFrame.locator("#denied-banner")).toBeVisible();
      await expect(explorerFrame.locator("#denied-text")).toContainText(
        "网关治理策略已拦截本次工具调用",
      );
      await explorerFrame.locator("#btn-reset-east").click();
      await expect(explorerFrame.locator("#denied-banner")).toBeHidden();

      // 4. Click "同步到对话" -> Host Bridge ui/syncContext populates Chat composer textarea
      await explorerCard.getByRole("button", { name: "同步到对话" }).click();
      await expect(explorerCard.locator(".mcp-app-sync-status")).toContainText(
        "已将当前探索结论填入对话输入框",
      );
      await expect(composerInput).toHaveValue(/基于视图下钻结论：/);

      // 5. Verify 390px narrow screen has zero horizontal overflow
      await page.setViewportSize({ width: 390, height: 844 });
      await assertNoHorizontalOverflow(page);
    } finally {
      await setAnalystModelsInvoke(false);
    }
  });
});
