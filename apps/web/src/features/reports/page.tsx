"use client";
import { useState } from "react";
import type { PagePayload } from "@/contracts/page";
import { UiPageHeading } from "@/components/ui/page-heading";
import { UiButton } from "@/components/ui/button";
import { AssetFeedback } from "../boards/cards";
import { boardPath, useResource, categories, type Scope, type ReportList } from "../boards/client";
import { ReportReader } from "./reader";
import { kindNames, PublishedDate, ReportExcerpt } from "./format";
import styles from "./reports.module.css";

const views: Record<string, string> = {
  "reports-all": "all",
  "reports-documents": "reports",
  "reports-charts": "charts",
  "reports-data": "data",
};
export function ReportsPage({ payload, scope }: { payload: PagePayload; scope: Scope }) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [selected, setSelected] = useState<ReportList["items"][number] | null>(null);
  const [page, setPage] = useState(0);
  const resources = useResource<ReportList>(
    boardPath(scope, "reports", {
      view: views[payload.page.id],
      ...(search.trim() ? { q: search.trim() } : {}),
      ...(category ? { category } : {}),
      limit: "26",
      offset: String(page * 25),
    }),
  );
  const items = resources.data?.items;
  return (
    <section className={`asset-page ${styles.page}`}>
      <UiPageHeading title={payload.page.title} />
      <div className={`asset-filters ${styles.filters}`}>
        <label className="asset-field">
          搜索产物
          <input
            className="ui-input"
            type="search"
            placeholder="输入名称或摘要"
            value={search}
            maxLength={100}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
          />
        </label>
        <label className="asset-field">
          主题
          <select
            className="ui-input"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(0);
            }}
          >
            <option value="">全部主题</option>
            {Object.entries(categories).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!items ? (
        <AssetFeedback {...resources} />
      ) : !items.length ? (
        <div className="asset-empty" role="status">
          {search || category ? "没有符合筛选条件的产物。" : "当前工作区还没有可查看的产物。"}
        </div>
      ) : (
        <div className={styles.catalog}>
          <table className={styles.table} aria-label="产物列表">
            <colgroup>
              <col />
              <col className={styles.kindColumn} />
              <col className={styles.categoryColumn} />
              <col className={styles.dateColumn} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">名称</th>
                <th scope="col">类型</th>
                <th scope="col">主题</th>
                <th scope="col">发布时间</th>
              </tr>
            </thead>
            <tbody>
              {items.slice(0, 25).map((item) => (
                <tr
                  key={[item.kind, item.id, item.item_key].join(":")}
                  data-selected={
                    selected?.id === item.id &&
                    selected.kind === item.kind &&
                    selected.item_key === item.item_key
                  }
                >
                  <td>
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      className={styles.titleButton}
                      onClick={() => setSelected(item)}
                    >
                      {item.title}
                    </button>
                    {item.excerpt && (
                      <div className={styles.excerpt}>
                        <ReportExcerpt text={item.excerpt} />
                      </div>
                    )}
                    <div className={styles.mobileMeta}>
                      <span>{kindNames[item.kind]}</span>
                      <span className={styles.tag}>{categories[item.category]}</span>
                      <span>
                        <span className="sr-only">发布时间 </span>
                        <PublishedDate value={item.published_at} />
                      </span>
                    </div>
                  </td>
                  <td>{kindNames[item.kind]}</td>
                  <td>
                    <span className={styles.tag}>{categories[item.category]}</span>
                  </td>
                  <td>
                    <PublishedDate value={item.published_at} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(page > 0 || (items?.length ?? 0) > 25) && (
        <div className="asset-actions">
          <UiButton variant="quiet" disabled={!page} onClick={() => setPage((p) => p - 1)}>
            上一页
          </UiButton>
          <span>第 {page + 1} 页</span>
          <UiButton
            variant="quiet"
            disabled={!items || items.length <= 25}
            onClick={() => setPage((p) => p + 1)}
          >
            下一页
          </UiButton>
        </div>
      )}
      {selected && (
        <ReportReader
          scope={scope}
          id={selected.kind === "report" ? selected.id : selected.dashboard_id}
          itemKey={selected.item_key ?? undefined}
          kind={selected.kind}
          onClose={() => setSelected(null)}
        />
      )}
    </section>
  );
}
