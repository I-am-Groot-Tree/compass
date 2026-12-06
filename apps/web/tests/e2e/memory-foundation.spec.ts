import { expect, test, type Page } from "@playwright/test";
import { parseModelContract } from "../../src/contracts/model-contract";
import type { components } from "../../src/generated/api";

const tenantId = "99500000-0000-4000-8000-000000000010";
const workspaceId = "99500000-0000-4000-8000-000000000020";
const workspace = `/t/${tenantId}/w/${workspaceId}`;
const analysis = `${workspace}/analysis`;
const origin = `http://127.0.0.1:${process.env.WEB_TEST_PORT ?? 8110}`;

test.beforeEach(async ({ context }) => {
  const login = await context.request.post("/api/web/v1/auth/login", {
    headers: { origin },
    data: {
      loginName: "teaching.admin",
      password: process.env.WEB_TEST_PASSWORD ?? "teaching-995-only-password",
    },
  });
  expect(login.status()).toBe(200);
});

test("记忆导航的三页在桌面和窄屏均可访问", async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [path, title, lesson] of [
      ["/settings/memory", "我的记忆", 33],
      [`${workspace}/admin/memory/candidates`, "记忆候选", 33],
      [`${workspace}/admin/memory/memories`, "记忆治理", 35],
    ] as const) {
      await page.goto(path);
      const placeholder = page.locator(".module-placeholder");
      await expect(placeholder.getByRole("heading", { name: title })).toBeVisible();
      await expect(placeholder).toContainText(`第 ${lesson} 课`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${workspace}/admin/memory/memories`);
  const candidates = page.getByRole("link", { name: "记忆候选", exact: true });
  await candidates.focus();
  await candidates.press("Enter");
  await expect(page.locator(".module-placeholder h2")).toHaveText("记忆候选");
  const links = page.getByRole("navigation", { name: "管理页签" }).getByRole("link");
  await expect(links).toHaveCount(2);
});

async function ask(page: Page, question: string) {
  await page.getByRole("textbox", { name: "分析问题" }).fill(question);
  const accepted = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/analysis/sessions/submit"),
  );
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  const response = await accepted;
  expect(response.status()).toBe(202);
  const { runId, sessionId } = parseModelContract<components["schemas"]["SessionAccepted"]>(
    "SessionAccepted",
    await response.json(),
  );
  const turn = page.locator(`[data-run-id="${runId}"]`);
  const result = turn.getByRole("region", { name: "最终回答" });
  await expect(result.or(turn.getByText("执行失败", { exact: true })).first()).toBeVisible({
    timeout: 180000,
  });
  await expect(result).toBeVisible();
  await expect(page.getByRole("button", { name: "停止任务", exact: true })).toHaveCount(0, {
    timeout: 180000,
  });
  await page.reload();
  await expect(result).toBeVisible();
  const completed = { runId, sessionId, answer: await result.innerText() };
  await test
    .info()
    .attach(runId, { body: JSON.stringify(completed), contentType: "application/json" });
  return completed;
}

test("普通 Chat 在新会话应用偏好与阶段例外，显式遗忘后退出召回", async ({ page }, testInfo) => {
  test.skip(
    process.env.COMPASS_MEMORY_LIVE_E2E !== "true",
    "需要独立的教学工作区、真实模型及新发布的 Memory 提示词",
  );
  test.setTimeout(600000);
  await page.goto(analysis);
  const model = page.getByLabel("选择 Chat 主模型");
  await expect(model).toBeEnabled();
  await model.selectOption(process.env.COMPASS_MEMORY_E2E_PROVIDER ?? "auto");
  const preload = async (userId = "99500000-0000-4000-8000-000000000002") => {
    const res = await fetch(new URL("/internal/v1/memory/preload", process.env.MEMORY_API_URL), {
      headers: {
        "X-Compass-Internal-Token": process.env.COMPASS_MEMORY_INTERNAL_TOKEN ?? "",
        "X-Compass-Tenant-Id": tenantId,
        "X-Compass-Workspace-Id": workspaceId,
        "X-Compass-User-Id": userId,
      },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      user_preferences: { id: string; content: string; scope_level: string }[];
      active_business_context: {
        id: string;
        content: string;
        scope_level: string;
        valid_from: string;
        valid_to: string;
      }[];
    };
  };
  const before = await preload();
  expect(before.active_business_context.some((item) => /华南仓/.test(item.content))).toBe(false);
  const started = performance.now();
  const save = await ask(
    page,
    "记住我是华东区负责人，汇报先给动作清单；另外 Q4 华南仓搬迁属于已知业务例外，有效期 60 天。",
  );
  const stored = await preload();
  const savedPreferences = stored.user_preferences.filter(
    (item) => !before.user_preferences.some((old) => old.id === item.id),
  );
  expect(savedPreferences.map((item) => item.content).join(" ")).toMatch(/华东/);
  const exception = stored.active_business_context.find((item) => /华南仓/.test(item.content));
  expect(exception).toBeDefined();
  expect(exception!.scope_level).toBe("user");
  expect(savedPreferences.every((item) => item.scope_level === "user")).toBe(true);
  const colleague = await preload("99500000-0000-4000-8000-000000000003");
  const visibleToColleague = new Set(
    [...colleague.user_preferences, ...colleague.active_business_context].map((item) => item.id),
  );
  for (const item of [...savedPreferences, exception!])
    expect(visibleToColleague.has(item.id)).toBe(false);
  expect(
    (Date.parse(exception!.valid_to) - Date.parse(exception!.valid_from)) / 86400000,
  ).toBeCloseTo(60);
  await page.goto(analysis);
  const use = await ask(page, "看看这个月经营情况");
  expect(use.sessionId).not.toBe(save.sessionId);
  expect(use.answer).toMatch(/华东/);
  expect(use.answer.slice(0, 220)).toMatch(/行动|动作|建议|优先/);
  const forget = await ask(page, "忘掉华南仓搬迁那条。");
  const secondsThroughForget = (performance.now() - started) / 1000;
  expect(forget.sessionId).toBe(use.sessionId);
  const forgotten = await preload();
  expect(forgotten.active_business_context.map((item) => item.id)).not.toContain(exception!.id);
  expect(forgotten.user_preferences).toEqual(stored.user_preferences);
  await page.goto(analysis);
  const after = await ask(page, "按我的汇报偏好，概括当前还有效的阶段例外。");
  const classroomSeconds = (performance.now() - started) / 1000;
  expect(after.sessionId).not.toBe(use.sessionId);
  expect(after.answer).not.toMatch(/华南仓.{0,12}搬迁|搬迁.{0,12}华南仓/);
  await testInfo.attach("memory-runs", {
    body: JSON.stringify(
      { classroomSeconds, secondsThroughForget, save, use, forget, after },
      null,
      2,
    ),
    contentType: "application/json",
  });
  expect(classroomSeconds).toBeLessThanOrEqual(180);
});

test("普通 Chat 的工作区共享经本人批准后同事可读，拒绝后不写入", async ({
  browser,
  page: colleagueChat,
}, testInfo) => {
  test.skip(process.env.COMPASS_MEMORY_LIVE_E2E !== "true", "需要真实模型和隔离的教学工作区");
  test.setTimeout(480000);
  const author = "99500000-0000-4000-8000-000000000003";
  const colleague = "99500000-0000-4000-8000-000000000002";
  const batch = crypto.randomUUID().slice(0, 8).toUpperCase();
  const rejectedBatch = `QA${batch}`;
  const approvedBatch = `QB${batch}`;
  function headers(user: string) {
    return {
      "Content-Type": "application/json",
      "X-Compass-Internal-Token": process.env.COMPASS_MEMORY_INTERNAL_TOKEN ?? "",
      "X-Compass-Tenant-Id": tenantId,
      "X-Compass-Workspace-Id": workspaceId,
      "X-Compass-User-Id": user,
    };
  }
  async function items(user: string, batchCode: string) {
    const response = await fetch(
      new URL("/internal/v1/memory/search", process.env.MEMORY_API_URL),
      {
        method: "POST",
        headers: headers(user),
        body: JSON.stringify({ query: batchCode, created_by_me: user === author, limit: 10 }),
      },
    );
    expect(response.status).toBe(200);
    const data: { items: { id: string; content: string; scope_level: string }[] } =
      await response.json();
    return data.items.filter((item) => item.content.includes(batchCode));
  }
  const assignment = "99500000-0000-4000-8000-000000000040";
  const permissionsPath = `/api/web/v1/tenants/${tenantId}/workspaces/${workspaceId}/members/${assignment}/permissions`;
  const admin = colleagueChat.request;
  async function permissions() {
    const response = await admin.get(permissionsPath);
    expect(response.status()).toBe(200);
    return (await response.json()) as {
      version: number;
      authzVersion: number;
      effectivePermissionKeys: string[];
      directPermissionKeys: string[];
    };
  }
  async function updateAccess(state: Awaited<ReturnType<typeof permissions>>, keys: string[]) {
    const session = await admin.get(
      `/api/web/v1/session?tenantId=${tenantId}&workspaceId=${workspaceId}&pageId=analysis-new`,
    );
    expect(session.status()).toBe(200);
    const response = await admin.put(permissionsPath, {
      headers: { origin, "X-CSRF-Token": (await session.json()).csrfToken },
      data: {
        permissionKeys: keys,
        expectedVersion: state.version,
        expectedAuthzVersion: state.authzVersion,
      },
    });
    expect(response.status()).toBe(200);
  }
  let grantedInvoke = false;
  const authorContext = await browser.newContext({ baseURL: origin });
  let sharedId: string | undefined;
  try {
    const state = await permissions();
    if (!state.effectivePermissionKeys.includes("models.invoke")) {
      await updateAccess(state, [...state.directPermissionKeys, "models.invoke"]);
      grantedInvoke = true;
    }
    const login = await authorContext.request.post("/api/web/v1/auth/login", {
      headers: { origin },
      data: {
        loginName: "teaching.analyst",
        password: process.env.WEB_TEST_PASSWORD ?? "teaching-995-only-password",
      },
    });
    expect(login.status()).toBe(200);
    const authorChat = await authorContext.newPage();
    async function decide(batchCode: string, decision: "批准执行" | "拒绝执行") {
      await authorChat.goto(analysis);
      const model = authorChat.getByLabel("选择 Chat 主模型");
      await expect(model).toBeEnabled();
      await model.selectOption(process.env.COMPASS_MEMORY_E2E_PROVIDER ?? "auto");
      await authorChat
        .getByRole("textbox", { name: "分析问题" })
        .fill(
          `请把这条记忆共享给当前工作区的同事：批次 ${batchCode} 的样品复核顺延两天，有效期 14 天。`,
        );
      const accepted = authorChat.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname.endsWith("/analysis/sessions/submit"),
      );
      await authorChat.getByRole("button", { name: "发送消息", exact: true }).click();
      const submission = await accepted;
      expect(submission.status()).toBe(202);
      const { runId } = parseModelContract<components["schemas"]["SessionAccepted"]>(
        "SessionAccepted",
        await submission.json(),
      );
      const panel = authorChat.getByLabel("执行确认", { exact: true });
      await expect(panel).toContainText(batchCode, { timeout: 120000 });
      await expect(panel).toContainText("当前工作区");
      expect(await items(author, batchCode)).toHaveLength(0);
      expect(await items(colleague, batchCode)).toHaveLength(0);
      const decisionResult = authorChat.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname.endsWith(`/runs/${runId}/decisions`),
      );
      await panel.getByRole("button", { name: decision, exact: true }).click();
      expect((await decisionResult).ok()).toBe(true);
      const turn = authorChat.locator(`[data-run-id="${runId}"]`);
      await expect(turn.getByRole("region", { name: "最终回答" })).toBeVisible({ timeout: 120000 });
      await expect(authorChat.getByRole("button", { name: "停止任务", exact: true })).toHaveCount(
        0,
        { timeout: 120000 },
      );
      return runId;
    }
    const rejection = await decide(rejectedBatch, "拒绝执行");
    expect(await items(author, rejectedBatch)).toHaveLength(0);
    expect(await items(colleague, rejectedBatch)).toHaveLength(0);

    const approval = await decide(approvedBatch, "批准执行");
    const stored = await items(author, approvedBatch);
    expect(stored).toHaveLength(1);
    expect(stored[0].scope_level).toBe("workspace");
    sharedId = stored[0].id;
    expect(await items(colleague, approvedBatch)).toEqual(stored);

    await colleagueChat.goto(analysis);
    const model = colleagueChat.getByLabel("选择 Chat 主模型");
    await expect(model).toBeEnabled();
    await model.selectOption(process.env.COMPASS_MEMORY_E2E_PROVIDER ?? "auto");
    const recall = await ask(
      colleagueChat,
      `请查一下同事共享的记忆，批次 ${approvedBatch} 的样品复核安排有什么变动？`,
    );
    expect(recall.answer).toMatch(
      /(?:延|推迟|延期).{0,10}[两二2][个天日]|[两二2][天日].{0,8}(?:延|推迟)/,
    );
    expect(await items(colleague, approvedBatch)).toEqual(stored);
    await testInfo.attach("workspace-sharing", {
      body: JSON.stringify({ sharedId, rejectedBatch, approvedBatch, rejection, approval, recall }),
      contentType: "application/json",
    });
  } finally {
    await authorContext.close();
    if (grantedInvoke) {
      const state = await permissions();
      const restored = state.directPermissionKeys.filter((key) => key !== "models.invoke");
      await updateAccess(state, restored);
      expect((await permissions()).directPermissionKeys).toEqual(restored);
    }
    if (sharedId) {
      const removed = await fetch(
        new URL(`/internal/v1/memory/items/${sharedId}`, process.env.MEMORY_API_URL),
        {
          method: "DELETE",
          headers: headers(author),
        },
      );
      expect(removed.status).toBe(200);
      expect(await removed.json()).toEqual({ deleted_ids: [sharedId], deleted_count: 1 });
      expect(await items(colleague, approvedBatch)).toHaveLength(0);
    }
  }
});
