import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AnalysisMarkdown } from "../src/components/analysis-markdown";
import { extractMathExpressions, parseLatexToMathAst } from "../src/components/analysis-math";

it("renders display formulas in bracket, backslash-bracket, and double-dollar syntax as MathML", () => {
  const source = [
    "例如： [ M=\\sum_i w_i m_i ]",
    "",
    "采用对称分解，可将变动无残差拆为：",
    "",
    "[ \\text{结构效应}=\\sum_i(w_{i,8}-w_{i,7})\\frac{m_{i,7}+m_{i,8}}2 ]",
    "",
    "\\[ \\text{率值效应}=\\sum_i\\frac{w_{i,7}+w_{i,8}}2(m_{i,8}-m_{i,7}) \\]",
    "",
    "$$\\Delta M = \\text{结构效应} + \\text{率值效应}$$",
  ].join("\n");

  const html = renderToStaticMarkup(createElement(AnalysisMarkdown, { source }));
  expect(html).toContain('class="analysis-math-block"');
  expect(html).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">');
  expect(html).toContain('<munder><mo largeop="true">∑</mo><mi>i</mi></munder>');
  expect(html).toContain("<mtext>结构效应</mtext>");
  expect(html).toContain("<mtext>率值效应</mtext>");
  expect(html).toContain("<mfrac>");
  expect(html).toContain("<mn>2</mn>");
  expect(html).toContain('<mi mathvariant="normal">Δ</mi>');
  expect(html).not.toContain("\\sum_i");
  expect(html).not.toContain("\\frac");
});

it("renders inline formulas while preserving currency amounts, code blocks, and markdown links", () => {
  const source = [
    "权重 \\(w_i\\) 与毛利率 $m_i$ 满足 $M = \\sum_i w_i m_i$。",
    "客单价从 $100 涨到 $200，区间为 $100-$200。",
    "普通说明 [注：含8月调整] 与代码 `\\[ x = 1 \\]` 保持原样。",
    "",
    "```tex",
    "\\[ M = \\sum_i w_i m_i \\]",
    "```",
  ].join("\n");

  const extracted = extractMathExpressions(source);
  expect(extracted.entries).toHaveLength(3);
  expect(extracted.entries.every((entry) => !entry.display)).toBe(true);

  const html = renderToStaticMarkup(createElement(AnalysisMarkdown, { source }));
  expect(html).toContain('class="analysis-math-inline"');
  expect(html).toContain("$100 涨到 $200");
  expect(html).toContain("$100-$200");
  expect(html).toContain("[注：含8月调整]");
  expect(html).toContain("<code>\\[ x = 1 \\]</code>");
  expect(html).toContain('<pre tabindex="0"><code class="language-tex">');
});

it("keeps citation links intact alongside formulas and renders superscript citation buttons", () => {
  const key = "#compass-citation-c1-12";
  const citationLinks = new Map([
    [
      key,
      createElement(
        "sup",
        { className: "analysis-citation-sup" },
        createElement(
          "button",
          { type: "button", className: "analysis-citation", "aria-label": "查看引用 1" },
          "[1]",
        ),
      ),
    ],
  ]);

  const html = renderToStaticMarkup(
    createElement(AnalysisMarkdown, {
      source: `结构效应为 $\\Delta_s$[1](${key})。`,
      citationLinks,
    }),
  );
  expect(html).toContain('class="analysis-math-inline"');
  expect(html).toContain(
    '<sup class="analysis-citation-sup"><button type="button" class="analysis-citation" aria-label="查看引用 1">[1]</button></sup>',
  );
});

it("handles incomplete streaming LaTeX expressions without throwing", () => {
  expect(() => parseLatexToMathAst("\\frac{a + b", true)).not.toThrow();
  expect(() => parseLatexToMathAst("\\sum_{i=1", true)).not.toThrow();
  expect(() => parseLatexToMathAst("\\left( x + y", false)).not.toThrow();
  expect(() => parseLatexToMathAst("\\begin{cases} a & b \\\\ c", true)).not.toThrow();
});
