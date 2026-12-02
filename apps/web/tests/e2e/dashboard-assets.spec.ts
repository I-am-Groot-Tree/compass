import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

test.describe.configure({ timeout: 150_000 });
const ready = expect.configure({ timeout: 45_000 });

const tenantId = "99500000-0000-4000-8000-000000000010";
const workspaceId = "99500000-0000-4000-8000-000000000020";
const id = "96600000-0000-4000-8000-000000000001";
const reportId = "96600000-0000-4000-8000-000000000002";
const root = "/t/yuanshan/w/zongbu";
const summary = {
  id,
  title: "渠道供销周报",
  category: "channels",
  status: "published",
  summary_json: {},
  refresh_health: "healthy",
  source_session_id: id,
  source_run_id: id,
  report_id: reportId,
  published_at: "2026-05-02T08:00:00+08:00",
  refreshed_at: null,
};
const unit = { key: "gmv", label: "销售额", unit: "元" };
const cards = ["kpi_card", "dual_axis_combo", "ranking_table"].map((type, index) => ({
  card_id: "sales" + index,
  type,
  title: ["销售总额", "销售和订单趋势", "渠道排行"][index],
  dataset_id: "sales",
  metrics: index === 1 ? [unit, { key: "orders", label: "订单", unit: "单" }] : [unit],
  span: index === 0 ? 4 : 8,
}));
const detail = {
  ...summary,
  spec_json: {
    spec_version: "1.0",
    date_range: { start: "2026-05-01", end: "2026-05-31" },
    filters: ["region"],
    default_window_days: 30,
    cards: [...cards, { ...cards[0], card_id: "average", title: "日均销售额", reduce: "avg" }],
  },
  validation_warnings: [],
};
async function login(page: Page, actor = "admin") {
  const origin = `http://127.0.0.1:${process.env.WEB_TEST_PORT ?? 8110}`;
  const login = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin },
    data: { loginName: "teaching." + actor, password: process.env.WEB_TEST_PASSWORD },
  });
  expect(login.status()).toBe(200);
  const session = await page.request.get("/api/web/v1/session", {
    params: { tenantId, workspaceId },
  });
  expect(session.status()).toBe(200);
  return session.headers()["x-compass-view-revision"];
}
function reply(route: Route, revision: string, json: unknown, status = 200) {
  return route.fulfill({
    status,
    json,
    headers: { "X-Compass-View-Revision": revision, "Cache-Control": "private, no-store" },
  });
}
async function mountBoards(page: Page, revision: string, boards = [summary]) {
  let refreshed = false;
  let restricted = false;
  const calls: { filters: Record<string, string>; date_range?: { start: string; end: string } }[] =
    [];
  await page.route("**/api/web/v1/dashboards**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/query")) {
      const request = route.request().postDataJSON();
      calls.push(request);
      const total = refreshed ? 625 : request.filters?.region === "华南" ? 175 : 600;
      return reply(route, revision, {
        datasets: {
          sales: {
            kind: "timeseries_cube",
            rows: restricted ? [] : [{ stat_date: "2026-05-02", gmv: total, orders: 5 }],
            totals: restricted ? {} : { gmv: total, orders: 5 },
            daily_averages: restricted ? {} : { gmv: total / 5 },
            restricted,
            truncated: false,
          },
        },
        filter_options: { region: ["华东", "华南"], channel: ["线上", "门店"] },
      });
    }
    if (path.endsWith("/refresh")) {
      refreshed = true;
      return reply(route, revision, {
        dashboard_id: id,
        health: "healthy",
        succeeded: ["sales"],
        failed: [],
      });
    }
    const board = boards.find((item) => path.endsWith("/" + item.id));
    if (board) return reply(route, revision, { ...detail, ...board });
    const category = url.searchParams.get("category");
    return reply(route, revision, {
      items: boards.filter((item) => !category || item.category === category),
    });
  });
  await page.route("**/api/web/v1/reports/**", (route) =>
    reply(route, revision, {
      id: reportId,
      title: "渠道复盘",
      kind: "report",
      dashboard_id: id,
      source_session_id: id,
      category: "channels",
      markdown_body: "渠道复盘的正文",
      excerpt: "",
      published_at: null,
    }),
  );
  return {
    calls,
    revoke: () => {
      restricted = true;
    },
  };
}

test("看板侧栏按实例列出所有分类，键盘切换和历史链接打开指定看板", async ({ page }) => {
  const revision = await login(page);
  const boards = Array.from({ length: 54 }, (_, index) => ({
    ...summary,
    id: "96600000-0000-4000-8001-" + String(index + 1).padStart(12, "0"),
    title: index === 53 ? "跨区域库存健康与周转分析" : "门店供销周报 " + (index + 1),
    category: index === 53 ? "custom" : "channels",
  }));
  await mountBoards(page, revision, boards);
  await page.goto(root + "/boards");
  const nav = page.getByRole("navigation", { name: "已发布看板" });
  const boardLink = (index: number) =>
    nav.getByRole("link", { name: boards[index].title, exact: true });
  await ready(nav.getByRole("link")).toHaveCount(boards.length);
  await expect(
    page.getByRole("main").getByRole("heading", { name: boards[0].title, exact: true }),
  ).toBeVisible();
  await expect(boardLink(0)).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "渠道表现", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("button", { name: "专题看板", exact: true })).toHaveCount(0);
  await expect(boardLink(1)).toContainText("渠道表现");
  await expect(boardLink(1)).toHaveAccessibleDescription("渠道表现");
  await expect(boardLink(53)).toContainText("专题看板");
  await expect(boardLink(53)).toHaveAccessibleDescription("专题看板");
  await boardLink(1).press("Enter");
  await expect(page).toHaveURL(root + "/boards?boardId=" + boards[1].id);
  await expect(
    page.getByRole("main").getByRole("heading", { name: boards[1].title, exact: true }),
  ).toBeVisible();
  await boardLink(53).click();
  await expect(boardLink(53)).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("main").getByRole("heading", { name: boards[53].title }),
  ).toBeVisible();
  await page.goBack();
  await expect(boardLink(1)).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("main").getByRole("heading", { name: boards[1].title, exact: true }),
  ).toBeVisible();
  await page.goto(root + "/boards/inventory?boardId=" + boards[53].id);
  await expect(page).toHaveURL(root + "/boards?boardId=" + boards[53].id);
  await expect(boardLink(53)).toHaveAttribute("aria-current", "page");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "展开导航" }).click();
  const drawer = page.getByRole("dialog", { name: "导航" });
  const destination = (url: URL) =>
    url.pathname === root + "/boards" && url.searchParams.get("boardId") === boards[23].id;
  const gate = Promise.withResolvers<void>();
  await page.route(destination, async (route) => {
    await gate.promise;
    await route.continue();
  });
  const pending = page.waitForRequest((request) => destination(new URL(request.url())));
  const enter = drawer.getByRole("link", { name: boards[23].title, exact: true }).press("Enter");
  try {
    await pending;
    await expect(drawer).toBeVisible();
  } finally {
    gate.resolve();
  }
  await enter;
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(root + "/boards?boardId=" + boards[23].id);
  await expect(
    page.getByRole("main").getByRole("heading", { name: boards[23].title, exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "展开导航" }).click();
  await drawer.getByRole("link", { name: boards[12].title, exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(root + "/boards?boardId=" + boards[12].id);
  await expect(
    page.getByRole("main").getByRole("heading", { name: boards[12].title, exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("经营看板在桌面与窄屏联动日期、地区、刷新及受限数据", async ({ page }) => {
  const revision = await login(page);
  const fixture = await mountBoards(page, revision);
  await page.goto(root + "/boards/channels", { waitUntil: "domcontentloaded" });
  await ready(page.getByText("600 元", { exact: true })).toBeVisible();
  await expect(page.getByText("120 元", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: /销售和订单趋势/ })).toBeVisible();
  await page.getByRole("combobox", { name: "地区", exact: true }).selectOption("华南");
  await expect(page.getByText("175 元", { exact: true })).toBeVisible();
  await expect(page.getByText("35 元", { exact: true })).toBeVisible();
  await page.getByLabel("排行维度").selectOption("channel");
  await expect
    .poll(() => fixture.calls.at(-1))
    .toMatchObject({ group_by: "channel", grain: "total" });
  await page.getByLabel("统计周期").selectOption("7");
  await expect
    .poll(() => fixture.calls.at(-1))
    .toMatchObject({
      date_range: { start: "2026-05-25", end: "2026-05-31" },
      filters: { region: "华南" },
    });
  await expect(page.getByLabel("排行维度")).toHaveValue("channel");
  await page.getByLabel("统计周期").selectOption("custom");
  await page.getByLabel("开始日期").fill("2026-06-01");
  await expect(page.getByRole("alert").filter({ hasText: "请填写有效的起止日期" })).toBeVisible();
  await page.getByLabel("开始日期").fill("2026-05-01");
  await page.getByRole("button", { name: "刷新今日" }).click();
  await expect(page.getByText("625 元", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "查看复盘报告" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("渠道复盘的正文");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "查看复盘报告" })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(391);
  fixture.revoke();
  await page.getByRole("combobox", { name: "地区", exact: true }).selectOption("华东");
  await expect(page.getByText("当前账号无法读取此卡片的数据。")).toHaveCount(4);
  await expect(page.getByText("625 元", { exact: true })).toHaveCount(0);
});

test("查看者从报告空间打开数据并按当前授权导出", async ({ page }) => {
  const revision = await login(page, "viewer");
  await mountBoards(page, revision);
  await page.goto(root + "/boards/channels", { waitUntil: "domcontentloaded" });
  await ready(page.getByText("600 元", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "刷新今日" })).toHaveCount(0);
  const item = {
    ...summary,
    kind: "data",
    title: "渠道排行明细",
    dashboard_id: id,
    item_key: "sales",
    excerpt: "",
  };
  let reads = 0;
  await page.route("**/api/web/v1/reports**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/" + id)) {
      reads++;
      return reply(route, revision, {
        ...item,
        rows: [{ channel: "线上", orders: "9007199254740995" }],
        truncated: false,
      });
    }
    return reply(route, revision, { items: url.searchParams.get("q") === "不存在" ? [] : [item] });
  });
  await page.goto(root + "/reports/data");
  await page.getByLabel("搜索产物").fill("不存在");
  await expect(page.getByText("没有符合筛选条件的产物。")).toBeVisible();
  await page.getByLabel("搜索产物").fill("渠道");
  await page.getByRole("button", { name: "渠道排行明细" }).click();
  await expect(
    page.getByRole("dialog").getByRole("cell", { name: "9007199254740995" }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 CSV" }).click();
  const csv = await download;
  expect(csv.suggestedFilename()).toBe("渠道排行明细.csv");
  expect(await readFile((await csv.path())!, "utf8")).toContain("9007199254740995");
  expect(reads).toBeGreaterThanOrEqual(2);
});

// Composite the actual browser colors so transparent cells inherit the backdrop of their row.
async function textContrast(element: Locator) {
  return element.evaluate((el) => {
    const context = document.createElement("canvas").getContext("2d")!;
    const ancestors: Element[] = [];
    for (let parent: Element | null = el; parent; parent = parent.parentElement)
      ancestors.unshift(parent);
    function paint(color: string) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    function luminance() {
      const [red, green, blue] = Array.from(context.getImageData(0, 0, 1, 1).data, (v) => {
        const channel = v / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return red * 0.2126 + green * 0.7152 + blue * 0.0722;
    }
    paint("white");
    for (const parent of ancestors) paint(getComputedStyle(parent).backgroundColor);
    const background = luminance();
    paint(getComputedStyle(el).color);
    const foreground = luminance();
    return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
  });
}

test("报告在默认、悬停和选中时均可阅读，窄屏长标题、引用和宽表格仍可操作", async ({ page }) => {
  const revision = await login(page);
  const title = "库存健康与跨区域渠道表现月度复盘及补货建议";
  const excerpt = "核对期末库存、渠道销量和各地区的周转情况。";
  const report = {
    ...summary,
    id: reportId,
    kind: "report",
    title,
    category: "inventory",
    dashboard_id: id,
    item_key: null,
    excerpt,
  };
  const columns = Array.from({ length: 12 }, (_, i) => "区域指标" + (i + 1));
  const markdown = [
    "## 库存周转摘要",
    "",
    "本期销售额为 [[ref:sales0:gmv|600 元]]。",
    "",
    "| " + columns.join(" | ") + " |",
    "| " + columns.map(() => "---").join(" | ") + " |",
    "| " + columns.map(() => "280.12").join(" | ") + " |",
  ].join("\n");
  await page.route("**/api/web/v1/reports**", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("kind") === "chart") {
      return reply(route, revision, {
        ...report,
        id,
        kind: "chart",
        card: cards[0],
        totals: { gmv: 600 },
        rows: [],
      });
    }
    if (url.pathname.endsWith("/" + reportId))
      return reply(route, revision, { ...report, markdown_body: markdown });
    return reply(route, revision, { items: [report] });
  });
  await page.goto(root + "/reports/reports");
  const opener = page.getByRole("button", { name: title, exact: true });
  const row = page.locator("tr").filter({ hasText: title });
  const texts = [
    row.getByText(title, { exact: true }),
    row.getByText(excerpt, { exact: true }),
    row.getByText("分析报告", { exact: true }).filter({ visible: true }),
    row.getByText("库存健康", { exact: true }).filter({ visible: true }),
    row.locator("time:visible"),
  ];
  async function expectReadable() {
    for (const label of texts) expect(await textContrast(label)).toBeGreaterThanOrEqual(4.5);
  }
  await ready(opener).toBeVisible();
  await expectReadable();
  await opener.hover();
  await expectReadable();
  await opener.focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog", { name: title });
  await expect(drawer.getByRole("heading", { name: "库存周转摘要" })).toBeVisible();
  await expect(row).toHaveAttribute("data-selected", "true");
  await expectReadable();
  const reference = drawer.getByRole("button", { name: /600 元.*gmv/ });
  expect(await textContrast(reference)).toBeGreaterThanOrEqual(4.5);
  await reference.focus();
  await page.keyboard.press("Enter");
  await expect(drawer.getByRole("region", { name: "报告引用的来源图表" })).toContainText(
    "销售总额",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const table = drawer.getByRole("region", { name: "数据表格" });
  await expect(table.getByRole("columnheader")).toHaveCount(columns.length);
  expect(await table.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await table.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => table.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  expect(await drawer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  const bounds = await opener.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("没有已发布看板时可进入分析空间生成看板", async ({ page }) => {
  const revision = await login(page);
  await page.route("**/api/web/v1/dashboards**", (route) => reply(route, revision, { items: [] }));
  await page.goto(root + "/boards/inventory");
  await page.getByRole("link", { name: "前往分析空间生成看板" }).click();
  await expect(page.getByRole("textbox", { name: "分析问题" })).toHaveValue(/看板/);
});

test("看板目录重试后仍按链接选择，失效的看板可返回最新实例", async ({ page }) => {
  const revision = await login(page);
  await mountBoards(page, revision);
  let unavailable = true;
  await page.route("**/api/web/v1/dashboards?**", (route) =>
    unavailable
      ? reply(route, revision, { error: { message: "看板目录暂时无法读取" } }, 503)
      : route.fallback(),
  );
  await page.goto(root + "/boards?boardId=" + reportId);
  const nav = page.getByRole("navigation", { name: "已发布看板" });
  await ready(nav.getByRole("alert")).toBeVisible();
  unavailable = false;
  await nav.getByRole("button", { name: "重试" }).click();
  await expect(page.getByRole("heading", { name: "此看板在当前工作空间不可用" })).toBeVisible();
  const activeLink = nav.locator('a[aria-current="page"]');
  await expect(activeLink).toHaveCount(0);
  await page.getByRole("link", { name: "查看最新看板" }).click();
  await expect(activeLink).toHaveAccessibleName(summary.title);
  await expect(page.getByRole("main").getByRole("heading", { name: summary.title })).toBeVisible();
});

test("会话草稿按 Warning 提示预览、取消、恢复错误并确认定时发布", async ({ page }) => {
  const revision = await login(page);
  const sessionId = reportId;
  const runId = id;
  const eventId = "96600000-0000-4000-8000-000000000003";
  const requestId = "96600000-0000-4000-8000-000000000004";
  const events = [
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
        messageId: "96600000-0000-4000-8000-000000000005",
        ordinal: 1,
        role: "user",
        status: "completed",
        revision: 1,
        content: { text: "生成渠道看板", artifactIds: [] },
      },
    },
    {
      type: "message.upsert",
      payload: {
        messageId: "96600000-0000-4000-8000-000000000006",
        ordinal: 2,
        role: "assistant",
        status: "completed",
        revision: 1,
        content: { text: "已生成渠道看板和复盘报告。", artifactIds: [] },
      },
    },
    {
      type: "view.upsert",
      payload: {
        objectId: eventId,
        revision: 1,
        kind: "execution.node",
        value: {
          id: eventId,
          revision: 1,
          kind: "skill",
          status: "completed",
          title: "加载技能：高管经营看板",
          startedAtMs: 1,
          endedAtMs: 2,
          skill: { name: "builtin:executive_dashboard_and_report", version: "1", stage: "load" },
          display: { policy: "summary" },
        },
      },
    },
  ];
  await page.route("**/api/web/v1/models/available?**", (r) => reply(r, revision, { items: [] }));
  await page.route("**/api/web/v1/analysis/sessions?**", (r) =>
    reply(r, revision, { items: [], nextCursor: null }),
  );
  await page.route("**/api/web/v1/analysis/sessions/*/messages?**", (r) =>
    reply(r, revision, {
      protocol: "compass.run",
      version: 2,
      sessionId,
      mode: "snapshot",
      packets: events.map((event, index) => ({
        packetId: "snapshot:" + runId + ":" + index,
        runId,
        requestId,
        seq: null,
        occurredAt: "2026-05-01T00:00:00Z",
        event,
      })),
      cursors: [{ runId, seq: "4-0" }],
      page: { nextCursor: null },
    }),
  );
  await mountBoards(page, revision);
  let tries = 0;
  const draft = {
    ...detail,
    status: "draft",
    validation_warnings: [{ fix: "建议分开显示金额与比率" }],
  };
  await page.route("**/api/web/v1/dashboards**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/publish")) {
      expect(route.request().postDataJSON()).toEqual({
        draft_id: id,
        title: "每周营收",
        category: "overview",
        include_report: true,
        daily_refresh: true,
      });
      if (++tries === 1)
        return reply(route, revision, { error: { message: "当前服务繁忙，请重试。" } }, 503);
      return reply(route, revision, {
        ...detail,
        title: "每周营收",
        status: "published",
        category: "overview",
      });
    }
    if (url.pathname.endsWith("/" + id)) return reply(route, revision, draft);
    if (url.pathname.endsWith("/dashboards"))
      return reply(route, revision, {
        items: url.searchParams.get("status") === "draft" ? [draft] : [],
      });
    return route.fallback();
  });
  await page.goto(root + "/analysis?session=" + sessionId, { waitUntil: "domcontentloaded" });
  const preview = page.getByRole("region", { name: "看板预览" });
  await ready(preview.getByText("600 元")).toBeVisible();
  await preview.getByText("发布提示", { exact: false }).click();
  await expect(preview.getByText("建议分开显示金额与比率")).toBeVisible();
  const publish = preview.getByRole("button", { name: "发布看板" });
  await publish.click();
  await expect(page.getByLabel("看板名称")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(publish).toBeFocused();
  await publish.click();
  await page.getByLabel("看板名称").fill("每周营收");
  await page.getByLabel("分组").selectOption("overview");
  await page.getByRole("checkbox", { name: /更新前一天的数据/ }).check();
  await page.getByRole("button", { name: "确认发布" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("请重试");
  await expect(page.getByLabel("看板名称")).toHaveValue("每周营收");
  await page.getByRole("button", { name: "确认发布" }).click();
  await expect(preview.getByRole("link", { name: "前往看板查看" })).toHaveAttribute(
    "href",
    root + "/boards?boardId=" + id,
  );
});
