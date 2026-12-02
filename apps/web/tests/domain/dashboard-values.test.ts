import { describe, expect, it } from "vitest";
import {
  kpiValue,
  metricText,
  parseCard,
  rankedRows,
  type Dataset,
} from "@/features/boards/client";

const dataset: Dataset = {
  kind: "timeseries_cube",
  rows: [{ stat_date: "2026-11-24", orders: 10 }],
  totals: { gmv: 7000, orders: "9007199254740995" },
  daily_averages: { gmv: 1000 },
  restricted: false,
  truncated: true,
};

describe("dashboard KPI values", () => {
  it("uses the selected period and daily aggregate supplied by the query", () => {
    expect(kpiValue(dataset, "gmv", parseCard({ reduce: "avg" }).reduce)).toBe(1000);
    expect(kpiValue(dataset, "gmv", parseCard({}).reduce)).toBe(7000);
    const metric = parseCard({ reduce: "sum", metrics: [{ key: "gmv", reduce: "avg" }] })
      .metrics[0];
    expect(kpiValue(dataset, metric.key, metric.reduce)).toBe(1000);
    const exact = kpiValue(dataset, "orders", "sum");
    expect(metricText(exact, "单")).toBe("9007199254740995 单");
    expect(metricText(0.21333333333333335, "%")).toBe("21.333333 %");
    expect(kpiValue(dataset, "orders", "avg")).toBeUndefined();
  });

  it("ranks exact order counts in the declared direction", () => {
    const card = parseCard({ sort_by: "orders" });
    const rows = [
      { orders: "9007199254740992" },
      { orders: 12 },
      { orders: "9007199254740993" },
      { orders: null },
    ];
    expect(rankedRows(rows, card).map((r) => r.orders)).toEqual([
      "9007199254740993",
      "9007199254740992",
      12,
      null,
    ]);
    expect(rankedRows(rows, { ...card, ascending: true })[0]).toEqual({ orders: 12 });
  });

  it("reads a single snapshot value and leaves unaggregated multi-row snapshots blank", () => {
    const snapshot: Dataset = {
      ...dataset,
      kind: "snapshot_table",
      rows: [{ stock: 0 }],
      totals: {},
    };
    expect(kpiValue(snapshot, "stock", "sum")).toBe(0);
    expect(
      kpiValue({ ...snapshot, rows: [{ stock: 18 }, { stock: 8 }] }, "stock", "sum"),
    ).toBeUndefined();
  });
});
