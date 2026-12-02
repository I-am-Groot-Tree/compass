import type { ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Report } from "../boards/client";

export const kindNames = {
  dashboard: "看板",
  report: "分析报告",
  chart: "图表",
  data: "数据结果",
} satisfies Record<Report["kind"], string>;

export const metricReference =
  /\[\[ref:([^\s:\[\]|]{1,128}):([^:\[\]|\n]{1,128})\|([^\]\n]{1,120})\]\]/g;

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function PublishedDate({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{dateFormat.format(new Date(value))}</time> : <>—</>;
}

export function reportBodyText(markdown: string, title: string) {
  const heading = /^(?:[ \t]*\r?\n)* {0,3}#[ \t]+([^\r\n]+)(?:\r?\n|$)/.exec(markdown);
  return heading && heading[1].trim() === title.trim()
    ? markdown.slice(heading[0].length)
    : markdown;
}

function excerptBlock({ children }: { children?: ReactNode }) {
  return <>{children} </>;
}

const excerptComponents = {
  p: excerptBlock,
  li: excerptBlock,
  th: excerptBlock,
  td: excerptBlock,
  h1: excerptBlock,
  h2: excerptBlock,
  h3: excerptBlock,
  h4: excerptBlock,
  h5: excerptBlock,
  h6: excerptBlock,
};
const excerptElements = [...Object.keys(excerptComponents), "strong", "em", "del", "code"];

export function ReportExcerpt({ text }: { text: string }) {
  // Published excerpts may end midway through a metric reference or Markdown table.
  const preview = text.replace(metricReference, "$3").replace(/\[\[ref:[^\n]*$/, "…");
  const body = preview.replace(/^ {0,3}# [^\n]*\n+/, "").trim();
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      allowedElements={excerptElements}
      components={excerptComponents}
      unwrapDisallowed
      skipHtml
    >
      {body || preview}
    </Markdown>
  );
}
