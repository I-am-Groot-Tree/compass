"use client";
import { useState, type ComponentType } from "react";
import { use as registerCharts } from "echarts/core";
import { BarChart } from "echarts/charts";
import { LegendComponent } from "echarts/components";
import { EChart } from "@/features/contextops/charts";
import { UiButton } from "@/components/ui/button";
import {
  dimensionLabel,
  rankedRows,
  useResource,
  type QueryResult,
  kpiValue,
  metricText,
  type Card,
  type Dataset,
  type Row,
} from "./client";

registerCharts([BarChart, LegendComponent]);

export function AssetFeedback({ error, reload }: { error?: string; reload: () => void }) {
  return error ? (
    <div role="alert" className="ui-notice" data-tone="error">
      {error}
      <UiButton variant="secondary" onClick={reload}>
        重试
      </UiButton>
    </div>
  ) : (
    <p className="ui-notice" role="status">
      正在读取…
    </p>
  );
}
function textValue(value: unknown) {
  return value == null
    ? "—"
    : typeof value === "number"
      ? value.toLocaleString("zh-CN", { maximumFractionDigits: 6 })
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
}
export function DataTable({ rows }: { rows: Row[] }) {
  const [page, setPage] = useState(0);
  if (!rows.length) return <p className="muted">所选条件下暂无数据。</p>;
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const total = Math.ceil(rows.length / 25);
  const current = Math.min(page, total - 1);
  return (
    <>
      <div className="asset-table-scroll" role="region" aria-label="数据明细" tabIndex={0}>
        <table className="asset-table">
          <thead>
            <tr>
              {columns.map((key) => (
                <th scope="col" key={key}>
                  {key}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(current * 25, current * 25 + 25).map((row, i) => (
              <tr key={i}>
                {columns.map((key) => (
                  <td key={key}>{textValue(row[key])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {total > 1 && (
        <div className="asset-actions">
          <UiButton variant="quiet" disabled={current === 0} onClick={() => setPage(current - 1)}>
            上一页
          </UiButton>
          <span>
            {current + 1} / {total}
          </span>
          <UiButton
            variant="quiet"
            disabled={current + 1 >= total}
            onClick={() => setPage(current + 1)}
          >
            下一页
          </UiButton>
        </div>
      )}
    </>
  );
}
type CardData = { card: Card; data: Dataset };
function Kpi({ card, data }: CardData) {
  return (
    <div className="asset-kpis">
      {card.metrics.map((m) => (
        <div key={m.key}>
          {card.metrics.length > 1 && <span>{m.label}</span>}
          <strong>{metricText(kpiValue(data, m.key, m.reduce), m.unit)}</strong>
          <TrendChange card={card} data={data} metric={m} />
        </div>
      ))}
    </div>
  );
}
function displayNumber(value: unknown, unit: string) {
  return typeof value === "number" && unit === "%" ? value * 100 : value;
}
function TrendChange({
  card,
  data,
  metric,
}: {
  card: Card;
  data: Dataset;
  metric: Card["metrics"][number];
}) {
  const first = data.rows[0],
    last = data.rows.at(-1);
  const previous = first?.[metric.key],
    current = last?.[metric.key];
  if (
    data.kind !== "timeseries_cube" ||
    !metric.polarity ||
    !first?.stat_date ||
    first.stat_date === last?.stat_date ||
    typeof previous !== "number" ||
    typeof current !== "number"
  )
    return null;
  const delta = current - previous;
  const favorable =
    delta === 0 ? undefined : metric.polarity === "down_good" ? delta < 0 : delta > 0;
  return (
    <small
      className="asset-change"
      data-favorable={favorable}
      aria-label={card.title + "期末较期初变化"}
    >
      期末较期初 {delta > 0 ? "↑ " : delta < 0 ? "↓ " : ""}
      {textValue(displayNumber(Math.abs(delta), metric.unit))}
      {metric.unit === "%" ? " 个百分点" : metric.unit}
    </small>
  );
}
function chartValue(value: unknown) {
  // Geometry uses finite numbers. Text and exports retain the exact decimal counts.
  const number = typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : null;
}
function Chart({ card, data }: CardData) {
  const split = card.kind === "dual_axis_combo" && card.metrics.length > 1;
  const stacked = card.kind === "stacked_composition";
  function chartNumber(row: Row, key: string, unit: string) {
    const numeric = chartValue(row[key]);
    if (numeric === null) return null;
    if (!stacked) return displayNumber(numeric, unit);
    const total = card.metrics.reduce((sum, metric) => sum + (chartValue(row[metric.key]) ?? 0), 0);
    return total ? Math.round((numeric * 10000) / total) / 100 : null;
  }
  const xKey =
    card.xKey ||
    (data.rows[0]?.stat_date != null
      ? "stat_date"
      : Object.keys(data.rows[0] ?? {}).find((key) => !card.metrics.some((m) => m.key === key)));
  const last = data.rows.at(-1);
  return (
    <EChart
      height={245}
      label={
        card.title +
        "，最近一期 " +
        card.metrics.map((m) => m.label + " " + metricText(last?.[m.key], m.unit)).join("，")
      }
      option={{
        color: ["#245e4c", "#bc6a3a", "#4795a6", "#807fba", "#928141"],
        tooltip: { trigger: "axis", confine: true, renderMode: "richText" },
        legend: { type: "scroll", bottom: 0 },
        grid: { left: 10, right: 12, top: 38, bottom: 44, outerBoundsMode: "same" },
        xAxis: {
          type: "category",
          data: data.rows.map((row, i) => (xKey ? textValue(row[xKey]) : String(i + 1))),
        },
        yAxis: (split ? card.metrics.slice(0, 2) : card.metrics.slice(0, 1)).map((m) => ({
          type: "value",
          name: stacked ? "%" : m.unit,
          ...(stacked ? { min: 0, max: 100 } : {}),
          splitLine: { lineStyle: { color: "#edf1ec" } },
        })),
        series: card.metrics.map((m, index) => ({
          name: m.label,
          type: card.kind === "trend_line" || (split && index > 0) ? "line" : "bar",
          yAxisIndex: split && index > 0 ? 1 : 0,
          tooltip: {
            valueFormatter: (coordinate: unknown, dataIndex: number) =>
              stacked
                ? metricText(typeof coordinate === "number" ? coordinate / 100 : null, "%")
                : metricText(data.rows[dataIndex]?.[m.key], m.unit),
          },
          showSymbol: false,
          ...(stacked ? { stack: "composition" } : {}),
          data: data.rows.map((row) => chartNumber(row, m.key, m.unit)),
        })),
      }}
    />
  );
}
const CardRendererRegistry: Record<string, ComponentType<CardData>> = {
  kpi_card: Kpi,
  dual_axis_combo: Chart,
  trend_line: Chart,
  stacked_composition: Chart,
  ranking_table: ({ card, data }) => <DataTable rows={rankedRows(data.rows, card)} />,
};
type RankingQuery = {
  path: string;
  query: Row;
  dimensions: string[];
  chosen: string;
  onChange: (dimension: string) => void;
};

function CubeRanking({ card, ranking }: { card: Card; ranking: RankingQuery }) {
  const options = ranking.dimensions;
  const key = [ranking.chosen, card.groupBy].find((value) => options.includes(value)) ?? options[0];
  const result = useResource<QueryResult>(ranking.path, {
    ...ranking.query,
    group_by: key,
    grain: "total",
  });
  const dataset = result.data?.datasets[card.dataset];
  return (
    <>
      <label className="asset-field">
        排行维度
        <select
          className="ui-input"
          value={key}
          onChange={(event) => ranking.onChange(event.target.value)}
        >
          {options.map((name) => (
            <option key={name} value={name}>
              {dimensionLabel(name)}
            </option>
          ))}
        </select>
      </label>
      {!dataset ? (
        <AssetFeedback {...result} />
      ) : dataset.restricted ? (
        <p>当前账号无法读取此卡片的数据。</p>
      ) : (
        <DataTable rows={rankedRows(dataset.rows, card)} />
      )}
      {dataset?.truncated && <p className="muted">排名仅涵盖本次返回的数据。</p>}
    </>
  );
}

export function BoardCard({
  card,
  data,
  ranking,
}: {
  card: Card;
  data?: Dataset;
  ranking?: RankingQuery;
}) {
  const Renderer = CardRendererRegistry[card.kind];
  return (
    <article className="asset-card" style={{ gridColumn: `span ${card.span}` }}>
      <h3>{card.title}</h3>
      {!data || data.restricted ? (
        <p className="muted">当前账号无法读取此卡片的数据。</p>
      ) : !Renderer ? (
        <p>当前版本暂不支持此图表。</p>
      ) : !data.rows.length ? (
        <p className="muted">所选条件下暂无数据。</p>
      ) : (
        <>
          {card.kind === "ranking_table" &&
          data.kind === "timeseries_cube" &&
          ranking?.dimensions.length ? (
            <CubeRanking card={card} ranking={ranking} />
          ) : (
            <Renderer card={card} data={data} />
          )}
          {data.truncated && <p className="muted">仅显示本次返回的数据。</p>}
          <details>
            <summary>数据来源与批注</summary>
            <p>数据集 · {card.dataset}</p>
            {card.callout && <p>{card.callout}</p>}
          </details>
        </>
      )}
    </article>
  );
}
