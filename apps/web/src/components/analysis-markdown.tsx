import { memo, useMemo, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { extractMathExpressions, matchMathSentinel, MathFormula } from "./analysis-math";

const markdownComponents: Components = {
  table: ({ children }) => (
    <div className="analysis-markdown-table" tabIndex={0} role="region" aria-label="数据表格">
      <table>{children}</table>
    </div>
  ),
  pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
};

export const AnalysisMarkdown = memo(function AnalysisMarkdown({
  source,
  revealing = false,
  embedded = false,
  citationLinks,
}: {
  source: string;
  revealing?: boolean;
  embedded?: boolean;
  citationLinks?: ReadonlyMap<string, ReactNode>;
}) {
  const { markdown, entries } = useMemo(() => extractMathExpressions(source), [source]);
  const components = useMemo<Components>(() => {
    const base: Components =
      entries.length > 0
        ? {
            ...markdownComponents,
            code: ({ children, className }) => {
              if (!className && typeof children === "string") {
                const index = matchMathSentinel(children);
                if (index !== null && entries[index]) {
                  const entry = entries[index];
                  return <MathFormula tex={entry.tex} display={entry.display} />;
                }
              }
              return <code className={className}>{children}</code>;
            },
          }
        : markdownComponents;
    if (!citationLinks) return base;
    return {
      ...base,
      a: ({ href, children, ...props }) =>
        citationLinks.has(href ?? "") ? (
          citationLinks.get(href ?? "")
        ) : (
          <a href={href} {...props}>
            {children}
          </a>
        ),
    };
  }, [citationLinks, entries]);

  return (
    <div className="analysis-markdown" data-revealing={revealing}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={components}
        disallowedElements={embedded ? ["img", "a"] : undefined}
        unwrapDisallowed
        skipHtml
        urlTransform={(url) => defaultUrlTransform(url) || undefined}
      >
        {markdown}
      </Markdown>
    </div>
  );
});
