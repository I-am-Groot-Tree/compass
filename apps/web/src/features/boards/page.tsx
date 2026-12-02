"use client";
import { useState } from "react";
import type { PagePayload } from "@/contracts/page";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { AppLink } from "@/components/shell/app-link";
import { UiPageHeading } from "@/components/ui/page-heading";
import { UiButton } from "@/components/ui/button";
import { BoardCard, AssetFeedback } from "./cards";
import {
  boardPath,
  dimensionLabel,
  boardSpec,
  categories,
  rangeEnding,
  failureMessage,
  useResource,
  type Scope,
  type Board,
  type QueryResult,
} from "./client";
import { useCurrentBoardDirectory } from "./directory";
import styles from "./sidebar.module.css";
import { ReportReader } from "../reports/reader";

export function BoardsPage({ payload, scope }: { payload: PagePayload; scope: Scope }) {
  const directory = useCurrentBoardDirectory();
  const { data, href, requested, selected } = directory;
  const analysis = payload.session.navigation.find((entry) => entry.id === "analysis-new")?.href;
  return (
    <section className="asset-page">
      {!data ? (
        <AssetFeedback {...directory} />
      ) : selected && data.items.some((item) => item.id === selected) ? (
        <BoardView key={selected} id={selected} scope={scope} payload={payload} />
      ) : (
        <div className="asset-empty">
          <UiPageHeading title={requested ? "此看板在当前工作空间不可用" : "还没有已发布的看板"} />
          <div className="asset-actions">
            {data.items.length > 0 && href && (
              <AppLink className="ui-link-button" href={href}>
                查看最新看板
              </AppLink>
            )}
            {analysis && (
              <AppLink className="ui-link-button" href={analysis + "?boardTopic=custom"}>
                前往分析空间生成看板
              </AppLink>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
function BoardView({ id, scope, payload }: { id: string; scope: Scope; payload: PagePayload }) {
  const detail = useResource<Board>(boardPath(scope, "dashboards/" + id));
  return detail.data ? (
    <BoardBody board={detail.data} scope={scope} payload={payload} />
  ) : (
    <AssetFeedback {...detail} />
  );
}
function BoardBody({
  board,
  scope,
  payload,
}: {
  board: Board;
  scope: Scope;
  payload: PagePayload;
}) {
  const api = useDocumentSession();
  const spec = boardSpec(board.spec_json);
  const [period, setPeriod] = useState("default");
  const [updatedRange, setUpdatedRange] = useState<typeof spec.range>(null);
  const end =
    updatedRange?.end ??
    spec.range?.end ??
    new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  const defaultRange = updatedRange ?? spec.range ?? rangeEnding(end, 30);
  const [custom, setCustom] = useState(defaultRange);
  const [rankings, setRankings] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [refreshInfo, setRefreshInfo] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  const window =
    period === "default"
      ? undefined
      : period === "custom"
        ? custom
        : rangeEnding(end, Number(period));
  const invalid = window && (!window.start || !window.end || window.start > window.end);
  const path = boardPath(scope, "dashboards/" + board.id + "/query");
  const query = {
    ...(window ? { date_range: window } : {}),
    filters,
  };
  const result = useResource<QueryResult>(invalid ? undefined : path, query);
  const canWrite = payload.session.capabilities.includes("module.analysis");
  const reports = payload.session.capabilities.includes("module.reports");
  const source = payload.session.navigation.find((n) => n.id === "analysis-new")?.href;
  async function refresh() {
    setRefreshing(true);
    setRefreshInfo("");
    try {
      const value = await api.request<{ health: string; failure_reasons?: Record<string, string> }>(
        boardPath(scope, "dashboards/" + board.id + "/refresh"),
        "POST",
        {},
        { timeoutMs: 125000, retainOnNotFound: true },
      );
      const status =
        value.health === "healthy"
          ? "今日数据已更新。"
          : value.health === "partial_failed"
            ? "部分数据集更新失败，已保留上次可用数据。"
            : "更新失败，已保留上次可用数据。";
      setRefreshInfo(
        [status, ...new Set(Object.values(value.failure_reasons ?? {}))].slice(0, 3).join(" "),
      );
      if (value.health !== "refresh_failed") {
        const updated = await api.request<Board>(boardPath(scope, "dashboards/" + board.id));
        setUpdatedRange(boardSpec(updated.spec_json).range);
      }
      result.reload();
    } catch (e) {
      setRefreshInfo(failureMessage(e));
    } finally {
      setRefreshing(false);
    }
  }
  return (
    <>
      <div className={styles.boardHeader}>
        <span className={styles.category}>{categories[board.category]}</span>
        <UiPageHeading title={board.title}>
          <div className="asset-actions">
            {canWrite && (
              <UiButton variant="secondary" busy={refreshing} onClick={refresh}>
                {refreshing ? "正在更新…" : "刷新今日"}
              </UiButton>
            )}
            {reports && board.report_id && (
              <UiButton variant="secondary" onClick={() => setReportOpen(true)}>
                查看复盘报告
              </UiButton>
            )}
            {source && (
              <AppLink
                className="ui-link-button"
                href={source + "?session=" + board.source_session_id}
              >
                溯源会话
              </AppLink>
            )}
          </div>
        </UiPageHeading>
      </div>
      {refreshInfo && <p role="status">{refreshInfo}</p>}
      {!refreshInfo && board.refresh_health !== "healthy" && (
        <p role="status">最近刷新未全部完成，页面保留上次可用数据。</p>
      )}
      <div className="asset-filters">
        <label className="asset-field">
          统计周期
          <select className="ui-input" value={period} onChange={(e) => setPeriod(e.target.value)}>
            <option value="default">
              {spec.defaultDays ? `默认 · 近 ${spec.defaultDays} 天` : "看板默认周期"}
            </option>
            <option value="7">近 7 天</option>
            <option value="30">近 30 天</option>
            <option value="90">近 90 天</option>
            <option value="custom">自定义</option>
          </select>
        </label>
        {period === "custom" && (
          <>
            <label className="asset-field">
              开始日期
              <input
                type="date"
                className="ui-input"
                value={custom.start}
                onChange={(e) => setCustom({ ...custom, start: e.target.value })}
              />
            </label>
            <label className="asset-field">
              结束日期
              <input
                type="date"
                className="ui-input"
                value={custom.end}
                onChange={(e) => setCustom({ ...custom, end: e.target.value })}
              />
            </label>
          </>
        )}
        {Object.entries({
          ...Object.fromEntries(
            [...spec.filters, ...Object.keys(filters)].map((k) => [k, [] as string[]]),
          ),
          ...result.data?.filter_options,
        }).map(([key, options]) => (
          <label className="asset-field" key={key}>
            {dimensionLabel(key)}
            <select
              className="ui-input"
              value={filters[key] ?? ""}
              onChange={(e) =>
                setFilters((prev) => {
                  const next = { ...prev };
                  if (e.target.value) next[key] = e.target.value;
                  else delete next[key];
                  return next;
                })
              }
            >
              <option value="">全部</option>
              {[...new Set([...(filters[key] ? [filters[key]] : []), ...options])].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        ))}
        {Object.keys(filters).length > 0 && (
          <UiButton variant="quiet" onClick={() => setFilters({})}>
            清除筛选
          </UiButton>
        )}
      </div>
      {!invalid && (window || spec.range) && (
        <p className="asset-caption">
          {(window ?? defaultRange).start} 至 {(window ?? defaultRange).end}
        </p>
      )}
      {invalid ? (
        <p role="alert">请填写有效的起止日期。</p>
      ) : result.data ? (
        <div className="asset-grid">
          {spec.cards.map((card) => (
            <BoardCard
              key={card.id}
              card={card}
              data={result.data?.datasets[card.dataset]}
              ranking={{
                path,
                query,
                dimensions: Object.keys(result.data?.filter_options ?? {}),
                chosen: rankings[card.id] ?? "",
                onChange: (dimension) =>
                  setRankings((current) => ({ ...current, [card.id]: dimension })),
              }}
            />
          ))}
        </div>
      ) : (
        <AssetFeedback {...result} />
      )}
      {reportOpen && board.report_id && (
        <ReportReader
          id={board.report_id}
          kind="report"
          scope={scope}
          onClose={() => setReportOpen(false)}
        />
      )}
    </>
  );
}
