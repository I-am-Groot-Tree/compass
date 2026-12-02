import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ReportExcerpt, reportBodyText } from "@/features/reports/format";

it("omits only the matching opening Markdown title in the report drawer", () => {
  const rest = "\r\n## 结论\r\n\r\n    # 代码示例\r\n";
  expect(reportBodyText("\r\n  # 库存复盘\r\n" + rest, "库存复盘")).toBe(rest);
  for (const body of ["# 财务结论", "## 库存复盘", "正文\n\n# 库存复盘", "    # 库存复盘"]) {
    expect(reportBodyText(body, "库存复盘")).toBe(body);
  }
});

it("renders readable excerpts from stored Markdown and partial metric references", () => {
  const render = (text: string) => renderToStaticMarkup(createElement(ReportExcerpt, { text }));
  const excerpt = render("# 标题\n\n**销售额** [[ref:card1:gmv|200 元]]；[[ref:card2:g");
  expect(excerpt).toContain("<strong>销售额</strong>");
  expect(excerpt).toContain("200 元");
  expect(excerpt).not.toMatch(/标题|\[\[ref|card1|card2/);
  expect(render("# 仅有标题")).toContain("仅有标题");
  const table = render("| 渠道 | 销售额 |\n|---|---|\n|线上|20|");
  expect(table).toMatch(/渠道\s+销售额\s+线上\s+20/);
});
