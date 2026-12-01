import { createHash } from "node:crypto";
import { expect, test, type Page, type Route } from "@playwright/test";
import type { components } from "../../src/generated/api";
import { DurableAnalysisFixture, fixtureProviderId } from "./durable-analysis.fixture";

type S = components["schemas"];
const tenantId = "99500000-0000-4000-8000-000000000010";
const workspaceId = "99500000-0000-4000-8000-000000000020";
const origin = `http://127.0.0.1:${process.env.WEB_TEST_PORT ?? 8110}`;
const scope = { tenantId, workspaceId };
const analysisPath = `/t/${tenantId}/w/${workspaceId}/analysis`;
const contextOpsPath = `/t/${tenantId}/w/${workspaceId}/contextops`;
const id = (n: number) => `96700000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

async function login(page: Page, user: string, pageId: string) {
  const response = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin },
    data: {
      loginName: user.includes(".") ? user : `teaching.${user}`,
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

test("slash skill command menu, max-2 constraint, and badge keyboard flow at 1440px & 390px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const revision = await login(page, "admin", "analysis-new");
  const supported = { state: "supported", reason: "Lesson 29 UI fixture" };

  await page.route("**/api/web/v1/models/available?**", (route) =>
    reply(route, revision, {
      items: [
        {
          id: fixtureProviderId,
          alias: "第29课诊断模型",
          api_model: "lesson29-fixture",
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

  const skillsPayload: S["AvailableSkillList"] = {
    scopeProfile: "operations",
    items: [
      {
        id: "builtin:anomaly_attribution",
        slug: "anomaly_attribution",
        title: "经营异动多维归因诊断",
        slashCommand: "/attribution",
        summary: "按口径锁定、公式树分解与跨源文档验真执行异动归因。",
        recommendedTools: ["resolve_semantics", "query_metric", "python_analysis"],
      },
      {
        id: "builtin:cohort_retention",
        slug: "cohort_retention",
        title: "客群留存分层诊断",
        slashCommand: "/retention",
        summary: "按首购队列拆解复购与留存衰减。",
        recommendedTools: ["query_metric"],
      },
      {
        id: "builtin:inventory_health",
        slug: "inventory_health",
        title: "库存周转健康诊断",
        slashCommand: "/inventory",
        summary: "拆解动销率与滞销库龄结构。",
        recommendedTools: ["query_metric"],
      },
    ],
  };

  const fixture = new DurableAnalysisFixture(page, revision);
  await fixture.install();
  await page.route("**/api/web/v1/analysis/skills?**", (route) =>
    reply(route, revision, skillsPayload),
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

  await page.goto(analysisPath);
  const input = page.getByLabel("分析问题");
  await expect(page.getByLabel("选择 Chat 主模型")).toBeEnabled();
  await expect(input).toBeVisible();
  await noOverflow(page);

  // Type `/` -> listbox opens with skills + /goal
  await input.fill("/");
  const menu = page.getByRole("listbox", { name: "可用命令与分析技能" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("option")).toHaveCount(4);

  // Filter `/att` and press Enter to select builtin:anomaly_attribution
  await input.fill("/att");
  await expect(menu.getByRole("option")).toHaveCount(1);
  await input.press("Enter");
  await expect(input).toHaveValue("");
  const removeAttr = page.getByRole("button", { name: "移除已选技能：经营异动多维归因诊断" });
  await expect(removeAttr).toBeVisible();

  // Select 2nd skill via ArrowDown + Enter
  await input.fill("/");
  await expect(menu.getByRole("option")).toHaveCount(3); // remaining 2 skills + /goal
  await input.press("Enter");
  await expect(page.getByRole("button", { name: "移除已选技能：客群留存分层诊断" })).toBeVisible();

  // Attempt 3rd skill -> enforces max-2 limit with clear alert
  await input.fill("/inv");
  await input.press("Enter");
  await expect(page.locator(".analysis-error-toast")).toContainText(
    "单轮最多同时指定 2 个分析技能。",
  );

  // Remove 2nd skill badge via click & verify mobile 390px layout
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await page.getByRole("button", { name: "移除已选技能：客群留存分层诊断" }).click();

  // Submit question with selected `/attribution` skill
  await input.fill("2025年11月华东大区净毛利率环比下降3.2pp的原因是什么？");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect.poll(() => fixture.requests.length).toBe(1);
  expect(fixture.requests[0]?.constraints?.toolSelection?.skillIds).toEqual([
    "builtin:anomaly_attribution",
  ]);
});

test("skill execution timeline, multi-artifact preview/CSV filter/403 guard, and ContextOps Skill view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const revision = await login(page, "platform", "analysis-new");

  const sessionId = id(10);
  const runId = id(11);
  const stepId = id(12);
  const mdArtId = id(21);
  const csvArtId = id(22);
  const deniedArtId = id(23);

  const mdContent =
    "# 华东大区净毛利率异动诊断报告\n\n- 已证实主因：直播渠道低毛利爆品占比提升 18.4pp。\n";
  const csvContent = "channel,rate_effect_pp,mix_effect_pp\n直播电商,-0.3,-2.6\n门店自提,0.2,0.1\n";

  const reqId = id(13);
  const events: S["AgentPacket"]["event"][] = [
    {
      type: "run.upsert",
      payload: {
        ordinal: 1,
        status: "completed",
        version: 3,
        recoveryStatus: "ready",
        cleanupStatus: "confirmed",
        reasonCode: null,
      },
    },
    {
      type: "message.upsert",
      payload: {
        messageId: id(14),
        ordinal: 1,
        role: "user",
        status: "completed",
        revision: 1,
        content: { text: "排查华东大区净毛利率下降原因并生成归因报告", artifactIds: [] },
      },
    },
    {
      type: "message.upsert",
      payload: {
        messageId: id(15),
        ordinal: 2,
        role: "assistant",
        status: "completed",
        revision: 1,
        content: {
          text: "## 诊断结论\n\n华东大区净毛利率环比下降 **2.60pp**，核心系直播渠道结构移位所致。",
          artifactIds: [mdArtId, csvArtId, deniedArtId],
        },
      },
    },
    {
      type: "view.upsert",
      payload: {
        objectId: id(31),
        revision: 1,
        kind: "execution.node",
        value: {
          id: id(31),
          revision: 1,
          kind: "skill",
          status: "completed",
          title: "加载技能：经营异动多维归因诊断",
          summary: "加载 SOP 主指令并启用 6 个推荐工具",
          startedAtMs: 1_764_000_000_200,
          endedAtMs: 1_764_000_000_450,
          stepId,
          toolCallId: "call_skill_l2",
          skill: { name: "builtin:anomaly_attribution", version: "3", stage: "load" },
          display: { policy: "summary" },
        },
      },
    },
    {
      type: "view.upsert",
      payload: {
        objectId: id(32),
        revision: 1,
        kind: "execution.node",
        value: {
          id: id(32),
          revision: 1,
          kind: "skill",
          status: "completed",
          title: "读取技能参考：gross_margin_mix_tree.md",
          summary: "读取子参考 references/gross_margin_mix_tree.md",
          startedAtMs: 1_764_000_000_800,
          endedAtMs: 1_764_000_000_950,
          stepId,
          toolCallId: "call_skill_l3",
          skill: { name: "builtin:anomaly_attribution", version: "3", stage: "load" },
          display: { policy: "summary" },
        },
      },
    },
    {
      type: "view.upsert",
      payload: {
        objectId: mdArtId,
        revision: 1,
        kind: "artifact",
        value: {
          id: mdArtId,
          name: "attribution-report.md",
          mediaType: "text/markdown",
          byteSize: Buffer.byteLength(mdContent),
          sha256: sha256Hex(mdContent),
          stepId,
          toolCallId: "call_py_1",
          title: "华东大区净毛利率异动诊断报告",
          artifactRole: "attribution_report",
          skillId: "builtin:anomaly_attribution",
          skillTitle: "经营异动多维归因诊断",
        },
      },
    },
    {
      type: "view.upsert",
      payload: {
        objectId: csvArtId,
        revision: 1,
        kind: "artifact",
        value: {
          id: csvArtId,
          name: "contribution-breakdown.csv",
          mediaType: "text/csv",
          byteSize: Buffer.byteLength(csvContent),
          sha256: sha256Hex(csvContent),
          stepId,
          toolCallId: "call_py_1",
          title: "渠道毛利贡献拆解表",
          artifactRole: "contribution_matrix",
          skillId: "builtin:anomaly_attribution",
          skillTitle: "经营异动多维归因诊断",
        },
      },
    },
    {
      type: "view.upsert",
      payload: {
        objectId: deniedArtId,
        revision: 1,
        kind: "artifact",
        value: {
          id: deniedArtId,
          name: "restricted-summary.json",
          mediaType: "application/json",
          byteSize: 128,
          sha256: "a".repeat(64),
          stepId,
          toolCallId: "call_py_1",
          title: "受限成本核验摘要",
          artifactRole: "attribution_view",
          skillId: "builtin:anomaly_attribution",
          skillTitle: "经营异动多维归因诊断",
        },
      },
    },
  ];

  const sessionResponse: S["AgentResponse"] = {
    protocol: "compass.run",
    version: 2,
    sessionId,
    mode: "snapshot",
    packets: events.map((event, idx) => ({
      packetId: `snapshot:${runId}:${idx}`,
      runId,
      requestId: reqId,
      seq: null,
      occurredAt: "2026-11-29T05:00:00.000Z",
      event,
    })),
    cursors: [{ runId, seq: "8-0" }],
    page: { nextCursor: null },
  };

  await page.route("**/api/web/v1/models/available?**", (route) =>
    reply(route, revision, { items: [] }),
  );
  await page.route("**/api/web/v1/analysis/skills?**", (route) =>
    reply(route, revision, { scopeProfile: "operations", items: [] }),
  );
  await page.route(`**/api/web/v1/analysis/sessions?**`, (route) =>
    reply(route, revision, { items: [], nextCursor: null }),
  );
  await page.route(`**/api/web/v1/analysis/sessions/${sessionId}/messages?**`, (route) =>
    reply(route, revision, sessionResponse),
  );
  await page.route(`**/api/web/v1/analysis/runs/${runId}/semantic-results?**`, (route) =>
    reply(route, revision, { items: [] }),
  );
  await page.route(`**/api/web/v1/analysis/runs/${runId}/artifacts/${mdArtId}**`, (route) =>
    route.fulfill({
      status: 200,
      body: mdContent,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "X-Compass-View-Revision": revision,
      },
    }),
  );
  await page.route(`**/api/web/v1/analysis/runs/${runId}/artifacts/${csvArtId}**`, (route) =>
    route.fulfill({
      status: 200,
      body: csvContent,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "X-Compass-View-Revision": revision,
      },
    }),
  );
  await page.route(`**/api/web/v1/analysis/runs/${runId}/artifacts/${deniedArtId}**`, (route) =>
    reply(
      route,
      revision,
      { error: { code: "source_access_denied", message: "无数据源权限" } },
      403,
    ),
  );

  await page.goto(`${analysisPath}?session=${sessionId}`);
  await expect(page.getByText("华东大区净毛利率异动诊断报告")).toBeVisible();
  await noOverflow(page);

  // Expand execution timeline and check L2 & L3 skill entries
  await page.getByRole("button", { name: /已完成/ }).click();
  await expect(page.getByText(/加载技能：经营异动多维归因诊断/)).toBeVisible();
  await expect(page.getByText(/读取技能参考：gross_margin_mix_tree\.md/)).toBeVisible();

  // Preview Markdown report modal + Esc focus return
  const previewMdBtn = page.getByRole("button", {
    name: "预览产物：华东大区净毛利率异动诊断报告",
  });
  await previewMdBtn.click();
  const mdDialog = page.getByRole("dialog", { name: "华东大区净毛利率异动诊断报告" });
  await expect(mdDialog).toContainText("直播渠道低毛利爆品占比提升 18.4pp");
  await page.keyboard.press("Escape");
  await expect(previewMdBtn).toBeFocused();

  // Preview CSV contribution matrix + filter rows
  await page.getByRole("button", { name: "预览产物：渠道毛利贡献拆解表" }).click();
  const csvDialog = page.getByRole("dialog", { name: "渠道毛利贡献拆解表" });
  await expect(csvDialog).toContainText("共 2 行，当前展示 2 行");
  await csvDialog.getByLabel("筛选拆解行").fill("直播");
  await expect(csvDialog).toContainText("共 2 行，当前展示 1 行");
  await page.keyboard.press("Escape");

  // Preview 403 source-revoked artifact -> shows CP-05 permission alert
  await page.getByRole("button", { name: "预览产物：受限成本核验摘要" }).click();
  const deniedDialog = page.getByRole("dialog", { name: "受限成本核验摘要" });
  await expect(deniedDialog.getByRole("alert")).toContainText(
    "当前账号无法读取这份技能产物。请联系工作区管理员确认产物关联指标、数据连接或文档的读取权限。",
  );
  await page.keyboard.press("Escape");

  // ContextOps verification: Flow node SkillAssemblySection + top-level「Skill 观测」tab
  const flowData: S["ContextRunFlow"] = {
    run: {
      run_id: runId,
      session_id: sessionId,
      actor_id: id(99),
      session_title: "华东毛利率归因诊断",
      status: "completed",
      scene_id: "SC-03",
      scene_name: "异动归因",
      category_name: "经营分析",
      created_at: "2026-11-29T05:00:00Z",
      step_count: 1,
      duration_ms: 4200,
      total_tokens: 3400,
      token_upper_bound: 4000,
      omission_rate: 0,
      compaction_applied: false,
      security_blocked_count: 0,
      trace_id: null,
      historical: false,
    },
    budget_method: "utf8_upper_bound",
    langfuse_url: null,
    langfuse_reason: "本地验收",
    nodes: [
      {
        id: `context:${stepId}`,
        label: "上下文编译",
        ordinal: 1,
        phase: "context",
        track: "input",
        step_id: stepId,
        started_at: "2026-11-29T05:00:00Z",
        status: "completed",
        duration_ms: 35,
        tokens: 2800,
        error_code: null,
        policy_digest: null,
        prompt_generation: 3,
        redacted_count: 0,
        security_blocked_count: 0,
        semantic_version: null,
        snapshot_ref: null,
        toolAssembly: null,
        skillAssembly: {
          generation: 3,
          sync_source: "nas_verified",
          trigger_mode: "scene_hinted",
          eligible: ["builtin:anomaly_attribution"],
          excluded: [],
          activated: ["builtin:anomaly_attribution"],
          read_refs: ["anomaly_attribution:references/gross_margin_mix_tree.md"],
          unlocked_tools: ["resolve_semantics", "query_metric", "python_analysis"],
          completion_retried: true,
          l1_tokens: 56,
          l2_tokens: 920,
          l3_tokens: 640,
          total_skill_tokens: 1616,
        },
      },
    ],
  };

  const overview: S["ContextOverview"] = {
    administrator: true,
    window: "7d",
    run_count: 1,
    session_count: 1,
    failure_count: 0,
    anomaly_count: 0,
    avg_search_turns: 1,
    avg_turns: 1,
    cache_hit_rate: 0.72,
    compaction_rate: 0,
    compaction_saving_rate: 0,
    compressed_completion_rate: null,
    context_duration_share: 0.05,
    empty_result_count: 0,
    langfuse_status: "disabled",
    langfuse_url: null,
    max_turns: 1,
    measured_tokens: 3400,
    min_turns: 1,
    omission_rate: 0,
    projection_dropped: 0,
    projection_errors: 0,
    redacted_count: 0,
    security_blocked_count: 0,
    security_mode: "enforce",
    short_session_rate: 1,
    token_upper_bound: 4000,
    tool_search_call_count: 0,
    tool_search_hit_rate: null,
    tool_search_run_count: 0,
    tool_search_saving_rate: null,
    uncompressed_completion_rate: 1,
    duration: {
      name: "all",
      scene_id: null,
      count: 1,
      avg_ms: 4200,
      p50_ms: 4200,
      p95_ms: 4200,
    },
    policy_versions: [],
    security_distribution: [],
    source_breakdown: [],
    terminal_outcome_counts: [{ name: "completed", count: 1 }],
    trend: [],
    turn_completion_breakdown: [{ name: "completed", count: 1 }],
  };

  const skillsOverview: S["ContextSkillsOverview"] = {
    window: "7d",
    administrator: true,
    total_runs: 12,
    activated_runs: 10,
    avg_skill_token_share: 0.242,
    first_pass_rate: 0.9,
    total_artifacts: 16,
    trigger_breakdown: [
      { name: "slash_manual", count: 3 },
      { name: "scene_hinted", count: 5 },
      { name: "model_auto", count: 2 },
    ],
    funnel: [
      { name: "l1_exposed", count: 12 },
      { name: "l2_activated", count: 10 },
      { name: "l3_reference_read", count: 10 },
      { name: "first_pass_completed", count: 9 },
    ],
    skills: [
      {
        skill_id: "builtin:anomaly_attribution",
        title: "经营异动多维归因诊断",
        activated_runs: 10,
        l3_read_runs: 10,
        avg_duration_ms: 4200,
        avg_skill_tokens: 1616,
        avg_l1_tokens: 56,
        avg_l2_tokens: 920,
        avg_l3_tokens: 640,
        completion_retry_rate: 0.1,
        artifacts_count: 16,
      },
    ],
    flagged_runs: [flowData.run],
  };

  await page.route("**/api/web/v1/contextops/overview?**", (route) =>
    reply(route, revision, overview),
  );
  await page.route("**/api/web/v1/contextops/runs?**", (route) =>
    reply(route, revision, { items: [flowData.run], next_cursor: null }),
  );
  await page.route(`**/api/web/v1/contextops/runs/${runId}/flow?**`, (route) =>
    reply(route, revision, flowData),
  );
  await page.route("**/api/web/v1/contextops/skills?**", (route) =>
    reply(route, revision, skillsOverview),
  );
  await page.route("**/api/web/v1/contextops/badcases?**", (route) =>
    reply(route, revision, { items: [] }),
  );

  await page.goto(`${contextOpsPath}?run=${runId}`);
  const skillSection = page.getByRole("region", { name: "技能装配" });
  await expect(skillSection).toContainText("场景推荐激活");
  await expect(skillSection).toContainText("nas_verified");
  await expect(skillSection).toContainText("触发完成度补证");
  await expect(skillSection).toContainText("L1 56 tok · L2 920 tok · L3 640 tok");

  // Switch to「Skill 观测」tab and verify KPIs, funnel, table & jump back to Trajectory
  await page.getByRole("tab", { name: /Skill 观测/ }).click();
  await expect(page.getByText("三级渐进式加载漏斗")).toBeVisible();
  await expect(page.getByText("分技能效率与质量明细")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);

  await page.getByRole("button", { name: "查看轨迹" }).click();
  await expect(page.getByRole("region", { name: "技能装配" })).toBeVisible();
});
