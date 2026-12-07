import assert from "node:assert/strict";
import { access, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const feature = dirname(dirname(fileURLToPath(import.meta.url)));

async function verify() {
  const serveUrl = process.argv[2]
    ? new URL(process.argv[2])
    : pathToFileURL(join(feature, "index.html"));
  const { chromium } = createRequire(join(feature, "../../apps/web/package.json"))(
    "@playwright/test",
  );
  const browser = await chromium.launch({
    channel: process.env.COMPASS_REPORT_BROWSER || undefined,
  });
  const output = join(feature, "../../work/chapter05/reader-check");
  await mkdir(output, { recursive: true });
  const visited = new Set();
  try {
    for (const width of [1366, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      for (const path of ["index.html", "design/TECH_DESIGN.html"]) {
        const url = new URL(path, serveUrl);
        const nav = await page.goto(url.href);
        if (nav && url.protocol !== "file:") assert.equal(nav.status(), 200);
        await page.locator("h1").waitFor();
        const measured = await page.evaluate(() => ({
          viewport: innerWidth,
          width: document.documentElement.scrollWidth,
          missingImages: [...document.images].filter((i) => !i.complete || !i.naturalWidth).length,
          links: [...document.querySelectorAll("a[href]")].map((a) => a.href),
        }));
        assert.ok(
          measured.width <= measured.viewport + 1,
          `Horizontal overflow at ${width}px on ${path}`,
        );
        assert.equal(measured.missingImages, 0);
        const navControl = page.locator(".lesson-toc > summary");
        await navControl.focus();
        await page.keyboard.press("Enter");
        assert.ok(await page.locator(".lesson-toc").evaluate((d) => d.open));
        await page.keyboard.press("Escape");
        assert.ok(await navControl.evaluate((node) => document.activeElement === node));
        await page.keyboard.press("/");
        await page.getByRole("searchbox").fill("回执");
        assert.ok((await page.locator("dialog a").count()) > 0);
        await page.keyboard.press("Escape");
        await page.locator("dialog").waitFor({ state: "hidden" });
        if (path === "index.html") {
          assert.equal(await page.locator("details.asset").count(), 9);
          await page.locator("#acceptance summary").focus();
          await page.keyboard.press("Enter");
          await page.locator("#acceptance[open] article").waitFor();
          assert.match(await page.locator("#acceptance article").innerText(), /30\/30/);
          await page.locator("#acceptance summary").press("Enter");
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({ path: join(output, `report-${width}.png`) });
        }
        for (const raw of measured.links) {
          const link = new URL(raw);
          if (link.origin !== url.origin || (url.protocol === "file:" && link.protocol !== "file:"))
            continue;
          if (link.pathname === url.pathname && link.hash) {
            assert.ok(
              await page.evaluate((id) => !!document.getElementById(id), link.hash.slice(1)),
              raw,
            );
          }
          link.hash = "";
          if (visited.has(link.href)) continue;
          if (link.protocol === "file:") await access(fileURLToPath(link));
          else {
            const response = await page.request.get(link.href, { timeout: 20000 });
            assert.equal(response.status(), 200, link.href);
          }
          visited.add(link.href);
        }
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(
    `Verified desktop and 390px layouts, keyboard navigation, nine SDD assets and ${visited.size} file URLs.`,
  );
}

await verify();
