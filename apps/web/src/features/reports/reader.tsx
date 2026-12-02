"use client";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { AnalysisMarkdown } from "@/components/analysis-markdown";
import { AppLink } from "@/components/shell/app-link";
import { UiButton } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { AssetFeedback, BoardCard, DataTable } from "../boards/cards";
import {
  boardPath,
  categories,
  parseCard,
  csvRows,
  useResource,
  failureMessage,
  type Scope,
  type Report,
} from "../boards/client";
import { kindNames, metricReference, PublishedDate, reportBodyText } from "./format";
import styles from "./reports.module.css";

export function ReportReader({
  scope,
  id,
  kind,
  itemKey,
  onClose,
}: {
  scope: Scope;
  id: string;
  kind: Report["kind"];
  itemKey?: string;
  onClose: () => void;
}) {
  const api = useDocumentSession();
  const path = boardPath(scope, "reports/" + id, {
    kind,
    ...(itemKey ? { item_key: itemKey } : {}),
  });
  const report = useResource<Report>(path);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const data = report.data;
  const analysis = api.payload.session.navigation.find(
    (entry) => entry.id === "analysis-new",
  )?.href;
  const board = api.payload.session.navigation.find((entry) => entry.id === "boards-all")?.href;
  async function download() {
    setError("");
    setExporting(true);
    try {
      // Re-read under the current user's grants at export time.
      const latest = await api.request<Report>(path);
      if (!latest.rows?.length) throw new Error("当前条件下没有可导出的数据。");
      api.download(
        new Blob(["\uFEFF", csvRows(latest.rows)], { type: "text/csv;charset=utf-8" }),
        latest.title.replace(/[\\/:*?"<>|]/g, "_") + ".csv",
      );
    } catch (e) {
      setError(failureMessage(e));
    } finally {
      setExporting(false);
    }
  }
  return (
    <Modal open placement="right" wide title={data?.title ?? "产物详情"} onClose={onClose}>
      <div className={styles.reader}>
        {!data ? (
          <AssetFeedback {...report} />
        ) : (
          <>
            <div className={styles.byline}>
              <span>{kindNames[data.kind]}</span>
              <span className={styles.tag}>{categories[data.category]}</span>
              {data.published_at && (
                <span>
                  发布于 <PublishedDate value={data.published_at} />
                </span>
              )}
            </div>
            <div className={`asset-actions ${styles.readerActions}`}>
              {board && (
                <AppLink className="ui-link-button" href={board + "?boardId=" + data.dashboard_id}>
                  打开关联看板
                </AppLink>
              )}
              {analysis && (
                <AppLink
                  className="ui-link-button"
                  href={analysis + "?session=" + data.source_session_id}
                >
                  溯源会话
                </AppLink>
              )}
              {kind === "data" && (
                <UiButton variant="secondary" busy={exporting} onClick={download}>
                  {exporting ? "正在导出…" : "导出 CSV"}
                </UiButton>
              )}
            </div>
            {error && (
              <p className="ui-notice" data-tone="error" role="alert">
                {error}
              </p>
            )}
            {data.markdown_body && <ReportBody report={data} scope={scope} />}
            {kind === "report" && !data.markdown_body && (
              <p className="muted">这份报告暂无正文。</p>
            )}
            {kind === "chart" && data.card ? (
              <ReportCard report={data} />
            ) : (
              kind === "data" && <DataTable rows={data.rows ?? []} />
            )}
            {kind === "dashboard" && data.excerpt && <p>{data.excerpt}</p>}
            {kind === "data" && data.truncated && <p className="muted">仅显示本次返回的数据。</p>}
          </>
        )}
      </div>
    </Modal>
  );
}

function ReportBody({ report, scope }: { report: Report; scope: Scope }) {
  const [cardId, setCardId] = useState("");
  const panelId = useId();
  const panel = useRef<HTMLElement>(null);
  const citationId = useRef("");
  useEffect(() => {
    if (cardId) panel.current?.focus();
    else if (citationId.current) document.getElementById(citationId.current)?.focus();
  }, [cardId]);
  const refs = useMemo(() => {
    const links = new Map<string, ReactNode>();
    const source = reportBodyText(report.markdown_body, report.title).replace(
      metricReference,
      (_match, id: string, key: string, value: string) => {
        const href = "#report-ref-" + links.size;
        links.set(
          href,
          <button
            id={panelId + "-citation-" + links.size}
            className={styles.citation}
            type="button"
            onClick={(event) => {
              citationId.current = event.currentTarget.id;
              if (cardId === id) panel.current?.focus();
              else setCardId(id);
            }}
            aria-label={value + "，查看 " + key + " 的来源图表"}
            aria-expanded={cardId === id}
            aria-controls={cardId === id ? panelId : undefined}
          >
            {value}
          </button>,
        );
        return "[指标](" + href + ")";
      },
    );
    return { source, links };
  }, [report.markdown_body, report.title, cardId, panelId]);
  const source = useResource<Report>(
    cardId
      ? boardPath(scope, "reports/" + report.dashboard_id, { kind: "chart", item_key: cardId })
      : undefined,
  );
  return (
    <>
      <AnalysisMarkdown source={refs.source} citationLinks={refs.links} />
      {cardId && (
        <section
          className={styles.source}
          aria-label="报告引用的来源图表"
          id={panelId}
          ref={panel}
          tabIndex={-1}
        >
          <UiButton variant="quiet" onClick={() => setCardId("")}>
            收起来源图表
          </UiButton>
          {!source.data ? (
            <AssetFeedback {...source} />
          ) : source.data.card ? (
            <ReportCard report={source.data} />
          ) : (
            <p className="muted">当前来源图表已不可用。</p>
          )}
        </section>
      )}
    </>
  );
}

function ReportCard({ report }: { report: Report }) {
  return (
    <BoardCard
      card={parseCard(report.card)}
      data={{
        kind: "snapshot_table",
        rows: report.rows ?? [],
        totals: report.totals ?? {},
        daily_averages: report.daily_averages ?? {},
        restricted: false,
        truncated: report.truncated ?? false,
      }}
    />
  );
}
