import { expect, test, type Page } from "@playwright/test";

// Run against the three generated assets and the teaching tenant's isolated data from TEST_PLAN.md.
const boards = {
  overview: process.env.WEB_LIVE_OVERVIEW_ID,
  channels: process.env.WEB_LIVE_CHANNELS_ID,
  inventory: process.env.WEB_LIVE_INVENTORY_ID,
};
test.skip(!Object.values(boards).every(Boolean), "需要三个真实模型生成并发布的看板");
test.describe.configure({ timeout: 120000 });
const ready = expect.configure({ timeout: 45000 });

async function openBoard(page: Page, category: keyof typeof boards) {
  const origin = `http://127.0.0.1:${process.env.WEB_TEST_PORT ?? 8110}`;
  const login = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin },
    data: { loginName: "teaching.platform", password: process.env.WEB_TEST_PASSWORD },
  });
  expect(login.status()).toBe(200);
  await page.goto(`/t/yuanshan/w/zongbu/boards?boardId=${boards[category]}`, {
    waitUntil: "domcontentloaded",
  });
  await ready(page.getByLabel("统计周期")).toBeVisible();
}

test("基础 · 滚动七日总额与日均", async ({ page }) => {
  await openBoard(page, "overview");
  await ready(page.getByText("7,520 元", { exact: true })).toBeVisible();
  await expect(page.getByText("1,074.285714 元", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "地区", exact: true }).selectOption("华东");
  await expect(page.getByText("3,270 元", { exact: true })).toBeVisible();
  await expect(page.getByText("467.142857 元", { exact: true })).toBeVisible();
});

test("中等 · 渠道销售与加权毛利率", async ({ page }) => {
  await openBoard(page, "channels");
  await page.getByLabel("统计周期").selectOption("30");
  await expect(page.getByText("2026-11-02 至 2026-12-01")).toBeVisible();
  await ready(page.getByText("30,520 元", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "地区", exact: true }).selectOption("华东");
  await page.getByRole("combobox", { name: "渠道", exact: true }).selectOption("线上");
  await expect(page.getByText("9,420 元", { exact: true })).toBeVisible();
  await expect(page.getByText("2,036 元", { exact: true })).toBeVisible();
  await expect(page.getByText("21.613588 %", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "查看复盘报告" }).click();
  await expect(
    page
      .getByRole("dialog")
      .getByText(/渠道表现复盘/)
      .first(),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("30000 元");
});

test("复杂 · 时序销售与最新库存截面", async ({ page }) => {
  const query = page.waitForResponse(
    (r) =>
      r.url().includes("/dashboards/" + boards.inventory + "/query") &&
      r.request().method() === "POST",
  );
  await openBoard(page, "inventory");
  const payload = await (await query).json();
  expect(Object.values(payload.datasets)).toContainEqual(
    expect.objectContaining({
      kind: "timeseries_cube",
      totals: expect.objectContaining({ orders: 906, gmv: 90520 }),
    }),
  );
  await ready(page.getByText("90,520", { exact: true })).toBeVisible();
  const table = page.getByRole("table").first();
  for (const [sku, stock] of [
    ["A", "31"],
    ["B", "8"],
    ["C", "5"],
    ["D", "23"],
  ]) {
    await expect(
      table
        .getByRole("row")
        .filter({ has: page.getByRole("cell", { name: sku, exact: true }) })
        .getByRole("cell", { name: stock, exact: true }),
    ).toBeVisible();
  }
  await page.getByRole("combobox", { name: "地区", exact: true }).selectOption("华东");
  await expect(page.getByText("36,470", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "品类", exact: true }).selectOption("家居");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table.getByRole("cell", { name: "31", exact: true })).toBeVisible();
  await expect(table.getByRole("cell", { name: "2026-12-01", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
});
