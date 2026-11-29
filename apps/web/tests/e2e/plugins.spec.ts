import { expect, test, type Page, type Route } from "@playwright/test";
import { randomUUID } from "node:crypto";
import type { components } from "../../src/generated/api";

type S = components["schemas"];

const tenantId = "99500000-0000-4000-8000-000000000010";
const workspaceId = "99500000-0000-4000-8000-000000000020";
const origin = `http://127.0.0.1:${process.env.WEB_TEST_PORT ?? 8110}`;
const scope = { tenantId, workspaceId };
const pluginsPath = `/t/${tenantId}/w/${workspaceId}/plugins`;
const contextOpsPath = `/t/${tenantId}/w/${workspaceId}/contextops`;
const id = (n: number) => `96900000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test.use({ viewport: { width: 1280, height: 900 } });

async function login(page: Page, user: string, pageId: string) {
  const response = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin },
    data: {
      loginName: `teaching.${user}`,
      password: process.env.WEB_TEST_PASSWORD,
    },
  });
  expect(response.status()).toBe(200);
  const session = await page.request.get("/api/web/v1/session", {
    params: { ...scope, pageId },
  });
  expect(session.status()).toBe(200);
  const revision = session.headers()["x-compass-view-revision"];
  expect(revision).toBeTruthy();
  return revision;
}

function reply(route: Route, revision: string, json: unknown, status = 200) {
  if (status === 204) {
    return route.fulfill({
      status: 204,
      headers: { "X-Compass-View-Revision": revision, "Cache-Control": "no-store" },
    });
  }
  return route.fulfill({
    status,
    json,
    headers: { "X-Compass-View-Revision": revision, "Cache-Control": "no-store" },
  });
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
}

function computeStats(items: S["PluginConnectionView"][]): S["PluginToolSearchStatsView"] {
  const active = items.filter((c) => c.enabled && !c.catalogDisabled && c.checkStatus !== "failed");
  let eager = 0;
  let deferred = 0;
  for (const conn of active) {
    const count = (conn.tools ?? []).filter((t) => t.enabled).length || 1;
    if (conn.loadingMode === "always_load") eager += count;
    else deferred += count;
  }
  const total = eager + deferred;
  const full = total * 420;
  const init = eager * 420 + (deferred > 0 ? 260 + active.length * 20 : 0);
  const savedPct =
    deferred > 0 && full > init
      ? Math.max(0, Math.min(99, Math.round(((full - init) / full) * 100)))
      : 0;
  return {
    enabledConnectionCount: active.length,
    totalExternalTools: total,
    eagerTools: eager,
    deferredTools: deferred,
    toolSearchActive: deferred > 0,
    estimatedFullTokens: full,
    estimatedInitialTokens: init,
    estimatedSavedPercent: savedPct,
  };
}

function installPluginsFixture(page: Page, revision: string) {
  const now = new Date().toISOString();
  const catalogItems: S["PluginCatalogItemView"][] = [
    {
      id: id(1),
      slug: "retail_promo_mcp",
      assetType: "mcp_remote",
      source: "builtin_preset",
      visibility: "platform_public",
      ownerTenantId: null,
      name: "零售大促与竞品价格 MCP",
      summary: "查询公司大促活动排期、满减规则与核心单品竞品实时券后价。",
      endpoint: "http://127.0.0.1:8198/mcp",
      authType: "none",
      status: "published",
      discoveredTools: [
        {
          name: "get_promotion_schedule",
          description: "按日期区间与渠道查询双十一及寒潮大促排期与满减规则",
          inputSchema: { type: "object", properties: { start_date: { type: "string" } } },
        },
        {
          name: "get_competitor_prices",
          description: "查询指定 SKU 近 7 天竞品平台券后到手价差",
          inputSchema: { type: "object", properties: { sku_code: { type: "string" } } },
        },
      ],
      lastCheck: {
        passed: true,
        probeStatus: "passed",
        protocolVersion: "2025-11-25",
        elapsedMs: 18,
        findings: [{ code: "handshake_ok", severity: "info", message: "握手探测通过" }],
      },
      reviewComment: null,
      revision: 1,
      createdByUserId: null,
      reviewedByUserId: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: id(2),
      slug: "cloud_web_research",
      assetType: "mcp_remote",
      source: "builtin_preset",
      visibility: "platform_public",
      ownerTenantId: null,
      name: "标准云端行业检索 MCP",
      summary: "公开零售行业研报、政策公告与宏观消费资讯检索服务。",
      endpoint: "https://mcp.cloud-research.example.com/mcp",
      authType: "none",
      status: "published",
      discoveredTools: [
        {
          name: "search_industry_news",
          description: "按关键词检索公开零售行业资讯",
          inputSchema: { type: "object", properties: { query: { type: "string" } } },
        },
      ],
      lastCheck: null,
      reviewComment: null,
      revision: 1,
      createdByUserId: null,
      reviewedByUserId: null,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const connections: S["PluginConnectionView"][] = [];

  return page.route("**/api/web/v1/plugins/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const suffix = url.pathname.replace("/api/web/v1/plugins/", "");
    const method = req.method();

    if (suffix === "marketplace" && method === "GET") {
      const items: S["PluginMarketplaceItemView"][] = catalogItems
        .filter((c) => c.status === "published")
        .map((c) => {
          const conn = connections.find((x) => x.catalogItemId === c.id);
          return {
            id: c.id,
            slug: c.slug,
            assetType: "mcp_remote",
            source: c.source,
            visibility: c.visibility,
            ownerTenantId: c.ownerTenantId ?? null,
            name: c.name,
            summary: c.summary,
            endpoint: c.endpoint,
            authType: c.authType,
            discoveredTools: c.discoveredTools,
            revision: c.revision,
            updatedAt: c.updatedAt,
            connectedConnectionId: conn?.id ?? null,
            connectedEnabled: conn?.enabled ?? false,
            connectedLoadingMode: conn?.loadingMode ?? null,
          };
        });
      return reply(route, revision, { items } satisfies S["PluginMarketplaceResponse"]);
    }

    if (suffix === "connections" && method === "GET") {
      const enriched = connections.map((c) => {
        const cat = c.catalogItemId
          ? catalogItems.find((i) => i.id === c.catalogItemId)
          : undefined;
        return { ...c, catalogDisabled: Boolean(cat && cat.status === "disabled") };
      });
      return reply(route, revision, {
        items: enriched,
        toolSearchStats: computeStats(enriched),
      } satisfies S["PluginConnectionListResponse"]);
    }

    if (suffix === "connections/probe" && method === "POST") {
      const body = req.postDataJSON() as S["PluginConnectionProbeInput"];
      const ep = body.endpoint ?? "";
      if (ep.includes("169.254.169.254") || ep.includes("bad.invalid")) {
        return reply(route, revision, {
          check: {
            passed: false,
            probeStatus: "failed",
            protocolVersion: null,
            elapsedMs: 6,
            findings: [
              {
                code: "endpoint_denied",
                severity: "error",
                message: "命中云元数据地址安全死线，禁止连接",
              },
            ],
          },
          tools: [],
          lastSyncWarning: null,
        } satisfies S["PluginConnectionProbeResponse"]);
      }
      const discovered: S["PluginDiscoveredToolSummary"][] = [
        {
          name: "check_east_stock_gap",
          description: "按大区与仓库排查安全库存缺口与断货预警",
          inputSchema: { type: "object", properties: { region: { type: "string" } } },
        },
        {
          name: "estimate_replenish_qty",
          description: "基于近 30 天动销估算建议补货数量",
          inputSchema: { type: "object", properties: { sku_code: { type: "string" } } },
        },
      ];
      return reply(route, revision, {
        check: {
          passed: true,
          probeStatus: "passed",
          protocolVersion: "2025-11-25",
          elapsedMs: 24,
          findings: [
            { code: "handshake_ok", severity: "info", message: "Streamable HTTP 握手探测通过" },
          ],
        },
        tools: discovered,
        lastSyncWarning: null,
      } satisfies S["PluginConnectionProbeResponse"]);
    }

    if (suffix === "connections" && method === "POST") {
      const body = req.postDataJSON() as S["PluginConnectionSaveInput"];
      const cat = body.catalogItemId
        ? catalogItems.find((i) => i.id === body.catalogItemId)
        : undefined;
      const baseTools = cat
        ? cat.discoveredTools
        : [
            {
              name: "check_east_stock_gap",
              description: "按大区与仓库排查安全库存缺口与断货预警",
              inputSchema: { type: "object" },
            },
            {
              name: "estimate_replenish_qty",
              description: "基于近 30 天动销估算建议补货数量",
              inputSchema: { type: "object" },
            },
          ];
      const created: S["PluginConnectionView"] = {
        id: randomUUID(),
        revision: 1,
        catalogItemId: body.catalogItemId ?? null,
        catalogDisabled: false,
        source: cat ? "catalog" : "custom",
        name: body.name,
        endpoint: cat ? cat.endpoint : (body.endpoint ?? ""),
        authType: cat ? cat.authType : (body.authType ?? "none"),
        hasToken: Boolean(body.token),
        enabled: body.enabled ?? true,
        loadingMode: body.loadingMode ?? "deferred",
        checkStatus: "passed",
        lastCheck: {
          passed: true,
          probeStatus: "passed",
          protocolVersion: "2025-11-25",
          elapsedMs: 20,
          findings: [{ code: "handshake_ok", severity: "info", message: "握手探测通过" }],
        },
        lastSyncWarning: null,
        selectedTools: body.selectedTools ?? "all",
        tools: (baseTools ?? []).map((t) => ({
          name: t.name,
          description: t.description ?? "",
          effect: "read_only",
          approval: "none",
          enabled: true,
          inputSchema: t.inputSchema ?? { type: "object" },
        })),
      };
      connections.push(created);
      return reply(route, revision, created, 201);
    }

    if (suffix.startsWith("connections/") && method === "PATCH") {
      const connId = suffix.split("/")[1];
      const idx = connections.findIndex((c) => c.id === connId);
      const body = req.postDataJSON() as S["PluginConnectionPatchInput"];
      const cur = connections[idx];
      const updated: S["PluginConnectionView"] = {
        ...cur,
        revision: cur.revision + 1,
        name: body.name ?? cur.name,
        loadingMode: body.loadingMode ?? cur.loadingMode,
        enabled: body.enabled ?? cur.enabled,
        hasToken: body.token ? true : cur.hasToken,
      };
      connections[idx] = updated;
      return reply(route, revision, updated);
    }

    if (suffix.startsWith("connections/") && method === "DELETE") {
      const connId = suffix.split("/")[1];
      const idx = connections.findIndex((c) => c.id === connId);
      if (idx >= 0) connections.splice(idx, 1);
      return reply(route, revision, null, 204);
    }

    if (suffix === "catalog" && method === "GET") {
      return reply(route, revision, {
        items: catalogItems,
      } satisfies S["PluginCatalogListResponse"]);
    }

    if (suffix === "catalog" && method === "POST") {
      const body = req.postDataJSON() as S["PluginCatalogCreate"];
      const item: S["PluginCatalogItemView"] = {
        id: randomUUID(),
        slug: body.slug,
        assetType: "mcp_remote",
        source: "submitted",
        visibility: body.visibility ?? "tenant_private",
        ownerTenantId: tenantId,
        name: body.name,
        summary: body.summary,
        endpoint: body.endpoint,
        authType: body.authType ?? "bearer",
        status: "draft",
        discoveredTools: [
          {
            name: "check_east_stock_gap",
            description: "按大区与仓库排查安全库存缺口与断货预警",
            inputSchema: { type: "object" },
          },
        ],
        lastCheck: null,
        reviewComment: null,
        revision: 1,
        createdByUserId: null,
        reviewedByUserId: null,
        createdAt: now,
        updatedAt: now,
      };
      catalogItems.push(item);
      return reply(route, revision, item, 201);
    }

    if (suffix.endsWith("/check") && method === "POST") {
      const itemId = suffix.split("/")[1];
      const item = catalogItems.find((i) => i.id === itemId)!;
      item.lastCheck = {
        passed: true,
        probeStatus: "passed",
        protocolVersion: "2025-11-25",
        elapsedMs: 31,
        findings: [{ code: "handshake_ok", severity: "info", message: "握手探测通过" }],
      };
      item.revision += 1;
      return reply(route, revision, item);
    }

    if (suffix.endsWith("/submit") && method === "POST") {
      const itemId = suffix.split("/")[1];
      const item = catalogItems.find((i) => i.id === itemId)!;
      item.status = "pending_review";
      item.revision += 1;
      return reply(route, revision, item);
    }

    if (suffix.endsWith("/review") && method === "POST") {
      const itemId = suffix.split("/")[1];
      const body = req.postDataJSON() as S["PluginCatalogReviewInput"];
      const item = catalogItems.find((i) => i.id === itemId)!;
      item.status = body.decision === "reject" ? "draft" : "published";
      item.reviewComment = body.comment ?? null;
      item.revision += 1;
      return reply(route, revision, item);
    }

    if (suffix.endsWith("/disable") && method === "POST") {
      const itemId = suffix.split("/")[1];
      const body = req.postDataJSON() as S["PluginDisableInput"];
      const item = catalogItems.find((i) => i.id === itemId)!;
      item.status = "disabled";
      item.reviewComment = body.reason;
      item.revision += 1;
      return reply(route, revision, item);
    }

    return route.fallback();
  });
}

test("analyst RBAC hides review tab and passes 390px narrow-screen overflow check", async ({
  page,
}) => {
  const revision = await login(page, "analyst", "plugins-all");
  await installPluginsFixture(page, revision);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(pluginsPath);
  await expect(page.getByRole("heading", { name: "全部插件", level: 2 })).toBeVisible();
  await expect(page.getByRole("tab", { name: /插件市场/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /我的插件/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /上架审核/ })).toHaveCount(0);
  await noOverflow(page);

  await page.getByRole("tab", { name: /我的插件/ }).click();
  await expect(page.getByText(/你尚未接入任何插件/)).toBeVisible();
  await noOverflow(page);
});

test("marketplace connect, custom MCP quality gate, Tool Search simulator, promote & admin disable", async ({
  page,
}) => {
  const revision = await login(page, "platform", "plugins-all");
  await installPluginsFixture(page, revision);

  await page.goto(pluginsPath);
  await expect(page.getByRole("heading", { name: "全部插件", level: 2 })).toBeVisible();
  await noOverflow(page);

  // 1) Keyboard roving tab navigation (ArrowRight -> 我的插件 -> 上架审核 -> ArrowLeft)
  const marketTab = page.getByRole("tab", { name: /插件市场/ });
  await marketTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: /我的插件/ })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(marketTab).toBeFocused();

  // 2) Inspect tool schema drawer in Marketplace & connect preset MCP (default deferred)
  await page
    .locator("article.plugins-card")
    .filter({ hasText: "零售大促与竞品价格 MCP" })
    .getByRole("button", { name: "查看工具" })
    .click();
  await expect(page.getByRole("dialog")).toContainText("get_promotion_schedule inputSchema");
  await page.keyboard.press("Escape");

  await page
    .locator("article.plugins-card")
    .filter({ hasText: "零售大促与竞品价格 MCP" })
    .getByRole("button", { name: "接入" })
    .click();
  await expect(page.getByLabel("加载策略（Tool Search）")).toHaveValue("deferred");
  await page.getByRole("button", { name: "保存并开启" }).click();
  await expect(page.getByText(/已接入并开启「零售大促与竞品价格 MCP」/)).toBeVisible();

  // 3) Custom MCP connection: verify quality gate blocks metadata IP, then succeeds on internal MCP
  const customBtn = page.getByRole("button", { name: "+ 自定义 MCP 接入" });
  await customBtn.click();
  await page.getByLabel("连接名称").fill("华东仓储内网 MCP");
  await page.getByLabel("Streamable HTTP Endpoint").fill("http://169.254.169.254/mcp");
  await page.getByRole("button", { name: "测试连通并拉取工具" }).click();
  await expect(page.getByText(/未通过连接与自动化机审质检/)).toBeVisible();

  await page.getByLabel("Streamable HTTP Endpoint").fill("http://10.20.1.88:8198/mcp");
  await page.getByLabel("认证方式").selectOption("bearer");
  await page.getByLabel(/个人 Bearer Token/).fill("personal-secret-token");
  await page.getByRole("button", { name: "测试连通并拉取工具" }).click();
  await expect(page.getByText(/连通与机审质检通过，共发现 2 个可用工具/)).toBeVisible();
  await page.getByRole("button", { name: "保存并开启" }).click();
  await expect(page.getByText(/已接入并开启「华东仓储内网 MCP」/)).toBeVisible();

  // 4) Switch to 我的插件: verify CP-09 banner, CP-06 write-only token placeholder, & Tool Search simulator
  await page.getByRole("tab", { name: /我的插件/ }).click();
  await expect(
    page.getByText(/当前已开启 2 个插件（共 4 个外部工具），默认启用 Tool Search 按需动态发现/),
  ).toBeVisible();
  await noOverflow(page);

  // Edit connection -> verify CP-06 placeholder ("已加密保存，留空保持当前凭据不变")
  await page
    .locator("tr")
    .filter({ hasText: "华东仓储内网 MCP" })
    .getByRole("button", { name: "编辑" })
    .click();
  await expect(page.getByLabel(/个人 Bearer Token/)).toHaveAttribute(
    "placeholder",
    "已加密保存，留空保持当前凭据不变",
  );
  await page.keyboard.press("Escape");

  // Open Tool Search live simulator
  await page.getByRole("button", { name: "试测 Tool Search 检索" }).click();
  await expect(page.getByRole("dialog")).toContainText("get_promotion_schedule");
  await page.getByLabel("输入检索词或 select: 精确工具名").fill("不存在的量子工具");
  await page.getByRole("button", { name: "执行检索" }).click();
  await expect(page.getByRole("dialog")).toContainText("availableServers:");
  await page.keyboard.press("Escape");

  // 5) One-click promote custom connection to Marketplace -> Admin approves -> Admin one-click disables
  await page
    .locator("tr")
    .filter({ hasText: "华东仓储内网 MCP" })
    .getByRole("button", { name: "提交上架" })
    .click();
  await page.getByRole("button", { name: "运行自动化机审质检（静态 + 握手）" }).click();
  await expect(page.getByText(/连通与机审质检通过/)).toBeVisible();
  await page.getByRole("button", { name: "提交审核" }).click();
  await expect(page.getByText(/已提交至上架审核队列/)).toBeVisible();

  await page.getByRole("tab", { name: /上架审核/ }).click();
  await expect(page.getByRole("heading", { name: "华东仓储内网 MCP" })).toBeVisible();
  await page.getByRole("button", { name: "批准上架" }).click();
  await expect(page.getByText(/已批准上架「华东仓储内网 MCP」/)).toBeVisible();

  // Confirm modal defaults focus to Cancel ("取消") and enforces CP-10 disable flow
  await page
    .locator("article.plugins-review-card")
    .filter({ hasText: "零售大促与竞品价格 MCP" })
    .getByRole("button", { name: "一键下架" })
    .click();
  const cancelBtn = page.getByRole("button", { name: "取消" });
  await expect(cancelBtn).toBeFocused();
  await expect(
    page.getByText(/下架「零售大促与竞品价格 MCP」后，市场将停止展示且禁止新接入/),
  ).toBeVisible();
  await page.getByLabel("下架原因（必填）").fill("上游维护演练");
  await page.getByRole("button", { name: "确认下架" }).click();

  await page.getByRole("tab", { name: /我的插件/ }).click();
  await expect(page.getByText("市场已下架")).toBeVisible();
});

test("ContextOps overview and flow render Tool Search metrics and activated channel", async ({
  page,
}) => {
  const revision = await login(page, "admin", "contextops");
  const runId = id(99);
  const stepId = id(98);
  const now = new Date().toISOString();

  await page.route("**/api/web/v1/contextops/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/overview")) {
      const overview: S["ContextOverview"] = {
        administrator: false,
        window: "24h",
        session_count: 1,
        run_count: 1,
        avg_turns: 2,
        min_turns: 2,
        max_turns: 2,
        avg_search_turns: 1,
        turn_completion_breakdown: [{ name: "completed", count: 1 }],
        terminal_outcome_counts: [{ name: "answer", count: 1 }],
        omission_rate: 0,
        compaction_rate: 0,
        context_duration_share: 0.1,
        compressed_completion_rate: null,
        uncompressed_completion_rate: 1,
        duration: { name: "run", count: 1, p50_ms: 820, p95_ms: 820, avg_ms: 820, scene_id: null },
        token_upper_bound: 1800,
        measured_tokens: 1500,
        failure_count: 0,
        security_blocked_count: 0,
        redacted_count: 0,
        source_breakdown: [],
        security_distribution: [],
        projection_errors: 0,
        projection_dropped: 0,
        trend: [],
        compaction_saving_rate: 0,
        cache_hit_rate: 0.85,
        anomaly_count: 0,
        empty_result_count: 0,
        short_session_rate: 1,
        security_mode: "enforce",
        langfuse_status: "disabled",
        langfuse_url: null,
        policy_versions: [],
        tool_search_run_count: 1,
        tool_search_call_count: 1,
        tool_search_hit_rate: 1,
        tool_search_saving_rate: 0.84,
      };
      return reply(route, revision, overview);
    }
    if (pathname.endsWith("/runs")) {
      const runs: S["ContextRuns"] = {
        administrator: false,
        next_cursor: null,
        items: [
          {
            run_id: runId,
            session_id: id(97),
            actor_id: id(96),
            session_title: "双十一大促与竞品价差诊断",
            status: "completed",
            scene_id: "SC-01",
            scene_name: "指标查询",
            category_name: "经营分析",
            created_at: now,
            step_count: 2,
            duration_ms: 820,
            total_tokens: 1500,
            token_upper_bound: 1800,
            omission_rate: 0,
            compaction_applied: false,
            security_blocked_count: 0,
            trace_id: null,
            historical: false,
          },
        ],
      };
      return reply(route, revision, runs);
    }
    if (pathname.endsWith(`/runs/${runId}/flow`)) {
      const flow: S["ContextRunFlow"] = {
        budget_method: "utf8_upper_bound",
        langfuse_url: null,
        langfuse_reason: null,
        run: {
          run_id: runId,
          session_id: id(97),
          actor_id: id(96),
          session_title: "双十一大促与竞品价差诊断",
          status: "completed",
          scene_id: "SC-01",
          scene_name: "指标查询",
          category_name: "经营分析",
          created_at: now,
          step_count: 2,
          duration_ms: 820,
          total_tokens: 1500,
          token_upper_bound: 1800,
          omission_rate: 0,
          compaction_applied: false,
          security_blocked_count: 0,
          trace_id: null,
          historical: false,
        },
        nodes: [
          {
            id: `context:${stepId}`,
            step_id: stepId,
            label: "上下文编译 #2",
            track: "input",
            phase: "context",
            status: "completed",
            started_at: now,
            duration_ms: 14,
            ordinal: 1,
            tokens: 1500,
            error_code: null,
            policy_digest: null,
            prompt_generation: 1,
            semantic_version: null,
            snapshot_ref: null,
            security_blocked_count: 0,
            redacted_count: 0,
            funnel: [],
            source_breakdown: [],
            decisions: [],
            toolAssembly: {
              authorized_count: 38,
              exposed_count: 14,
              deferred_count: 24,
              excluded_count: 0,
              permission_filtered_count: 0,
              declaration_bytes: 6100,
              declaration_tokens: 1525,
              tool_search_active: true,
              tool_search_mode: "auto",
              deferred_universe_count: 26,
              activated_deferred_count: 2,
              full_declaration_tokens: 10800,
              saved_declaration_tokens: 9275,
              token_saving_ratio: 0.8588,
              prefix_digest: "deadbeefcafe1234",
              exposed: [
                {
                  name: "tool_search",
                  label: "tool_search",
                  channel: "always_on",
                  pack: "core_analysis",
                },
                {
                  name: "mcp_0001_get_promotion_schedule",
                  label: "零售大促MCP/get_promotion_schedule",
                  channel: "tool_search_activated",
                  pack: "mcp",
                },
              ],
              deferred: ["零售大促MCP/get_competitor_prices"],
              excluded: [],
            },
          },
        ],
      };
      return reply(route, revision, flow);
    }
    if (pathname.endsWith("/intents")) {
      return reply(route, revision, {
        distribution: [],
        sources: [],
        durations: [],
        recent: [],
        breakdown: [],
        excluded_historical_count: 0,
      } satisfies S["ContextIntents"]);
    }
    if (pathname.endsWith("/anomalies")) {
      return reply(route, revision, {
        failures: [],
        empty_retrieval_count: 0,
        truncation_count: 0,
        phase_durations: [],
        runs: [],
        reasons: [],
      } satisfies S["ContextAnomalies"]);
    }
    if (pathname.endsWith("/badcases")) {
      return reply(route, revision, { items: [] } satisfies S["ContextBadcases"]);
    }
    if (pathname.endsWith("/security-events")) {
      return reply(route, revision, {
        items: [],
        next_cursor: null,
      } satisfies S["ContextSecurityEvents"]);
    }
    return route.fallback();
  });

  await page.goto(contextOpsPath);
  await expect(page.getByText(/Tool Search/).first()).toBeVisible();
  await page
    .getByRole("button", { name: /上下文安全与编译/ })
    .first()
    .click();
  const assemblySection = page.getByRole("region", { name: "工具装配" });
  await expect(assemblySection).toContainText("Tool Search 按需加载");
  await expect(assemblySection).toContainText("#deadbeefcafe1234");
  await expect(assemblySection).toContainText("节省 9,275 tok");
  await expect(assemblySection).toContainText("Tool Search 激活");
  await noOverflow(page);
});
