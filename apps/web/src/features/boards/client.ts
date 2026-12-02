"use client";

import { useEffect, useState } from "react";
import { useDocumentSession } from "@/components/shell/session-boundary";
import type { AnalysisRunScope } from "@/client/analysis-run";
import type { components } from "@/generated/api";

export type Board = components["schemas"]["DashboardDetail"];
export type BoardList = components["schemas"]["DashboardList"];
export type QueryResult = components["schemas"]["DashboardQueryResult"];
export type Dataset = QueryResult["datasets"][string];
export type Report = components["schemas"]["ReportDetail"];
export type ReportList = components["schemas"]["ReportList"];
export type Scope = AnalysisRunScope;
export type Row = Record<string, unknown>;
export const categories: Record<string, string> = {
  overview: "经营总览",
  channels: "渠道表现",
  inventory: "库存健康",
  custom: "专题看板",
};
export const boardPath = (scope: Scope, route: string, params?: Record<string, string>) =>
  route + "?" + new URLSearchParams({ ...scope, ...params }).toString();
export const failureMessage = (error: unknown) =>
  error instanceof Error ? error.message : "读取失败，请重试。";

export function rangeEnding(end: string, days: number) {
  const start = new Date(end + "T12:00:00Z");
  start.setUTCDate(start.getUTCDate() - days + 1);
  return { start: start.toISOString().slice(0, 10), end };
}

export function asRecord(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}
export const asString = (v: unknown) => (typeof v === "string" ? v : "");
export function boardSpec(raw: unknown) {
  const spec = asRecord(raw);
  const range = asRecord(spec.date_range);
  return {
    filters: Array.isArray(spec.filters)
      ? spec.filters.filter((key): key is string => typeof key === "string")
      : [],
    defaultDays:
      typeof spec.default_window_days === "number" && spec.default_window_days > 0
        ? spec.default_window_days
        : null,
    cards: Array.isArray(spec.cards) ? spec.cards.map(parseCard) : [],
    range:
      typeof range.start === "string" &&
      typeof range.end === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(range.end) &&
      Number.isFinite(Date.parse(range.end))
        ? { start: range.start, end: range.end }
        : null,
  };
}
export function kpiValue(data: Dataset, key: string, reduce: string) {
  if (reduce === "avg") return data.daily_averages?.[key];
  if (Object.hasOwn(data.totals, key)) return data.totals[key];
  return data.rows.length === 1 ? data.rows[0][key] : undefined;
}
export function parseCard(raw: unknown) {
  const card = asRecord(raw);
  const metrics = (
    Array.isArray(card.metrics) && card.metrics.length
      ? card.metrics
      : Array.isArray(card.metric_keys)
        ? card.metric_keys
        : []
  )
    .map((value: unknown) => {
      const obj = asRecord(value);
      const key = asString(obj.key) || asString(value);
      return {
        key,
        label: asString(obj.label) || key,
        unit: asString(obj.unit),
        polarity: asString(obj.polarity),
        reduce:
          obj.reduce === "avg" || obj.reduce === "sum"
            ? obj.reduce
            : card.reduce === "avg"
              ? "avg"
              : "sum",
      };
    })
    .filter((m) => m.key);
  return {
    id: asString(card.card_id),
    kind: asString(card.type),
    reduce: card.reduce === "avg" ? "avg" : "sum",
    title: asString(card.title),
    dataset: asString(card.dataset_id),
    metrics,
    xKey: asString(card.x_key),
    groupBy: asString(card.group_by),
    sortBy: asString(card.sort_by),
    ascending: card.sort_direction === "asc",
    callout: asString(card.callout),
    span:
      typeof card.span === "number"
        ? Math.max(card.type === "kpi_card" ? 2 : 6, Math.min(12, Math.trunc(card.span)))
        : card.type === "kpi_card"
          ? 3
          : 6,
  };
}
export type Card = ReturnType<typeof parseCard>;

type Resource<T> = {
  session: ReturnType<typeof useDocumentSession>;
  key: string;
  data?: T;
  error?: string;
};
export function useResource<T>(path: string | undefined, body?: object) {
  const api = useDocumentSession();
  const [revision, setRevision] = useState(0);
  const serialized = body ? JSON.stringify(body) : undefined;
  const key = JSON.stringify([path, serialized, revision]);
  const [result, setResult] = useState<Resource<T>>();
  useEffect(() => {
    if (!path) return;
    let active: AbortController | undefined;
    function load() {
      if (!path || document.hidden) return;
      active?.abort();
      const request = new AbortController();
      active = request;
      void api
        .request<T>(
          path,
          serialized ? "POST" : "GET",
          serialized ? JSON.parse(serialized) : undefined,
          { signal: request.signal, retainOnNotFound: true, retainOnForbidden: true },
        )
        .then((data) => {
          if (!request.signal.aborted) setResult({ session: api, key, data });
        })
        .catch((e) => {
          if (!request.signal.aborted) setResult({ session: api, key, error: failureMessage(e) });
        });
    }
    load();
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      active?.abort();
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [api, key, path, serialized]);
  const current = result?.key === key && result.session === api ? result : undefined;
  return { data: current?.data, error: current?.error, reload: () => setRevision((r) => r + 1) };
}

export function csvRows(rows: Row[]) {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const field = (value: unknown) => {
    let text =
      value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    if (typeof value === "string" && /^\s*[=+@\-\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return [columns.map(field), ...rows.map((row) => columns.map((col) => field(row[col])))]
    .map((r) => r.join(","))
    .join("\r\n");
}

export function dimensionLabel(key: string) {
  return (
    (
      { region: "地区", channel: "渠道", category: "品类", city: "城市", store: "门店" } as Record<
        string,
        string
      >
    )[key] ?? key
  );
}

export function rankedRows(rows: Row[], card: Card) {
  const key = card.sortBy || card.metrics[0]?.key;
  if (!key) return rows;
  function number(value: unknown) {
    if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }
  return [...rows].sort((a, b) => {
    const left = number(a[key]),
      right = number(b[key]);
    if (left === null) return right === null ? 0 : 1;
    if (right === null) return -1;
    const order = left < right ? -1 : left > right ? 1 : 0;
    return card.ascending ? order : -order;
  });
}

// Chart coordinates require Number; tooltips and KPI labels use the original JSON value.
export function metricText(value: unknown, unit: string) {
  if (value == null) return "—";
  const displayed =
    typeof value === "number"
      ? (unit === "%" ? value * 100 : value).toLocaleString("zh-CN", { maximumFractionDigits: 6 })
      : String(value);
  return displayed + (unit ? " " + unit : "");
}
