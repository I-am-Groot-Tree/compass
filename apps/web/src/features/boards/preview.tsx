"use client";
import { useRef, useState } from "react";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { AppLink } from "@/components/shell/app-link";
import { Modal } from "@/components/ui/dialog";
import { UiButton } from "@/components/ui/button";
import { AssetFeedback, BoardCard } from "./cards";
import {
  asRecord,
  asString,
  boardPath,
  boardSpec,
  categories,
  failureMessage,
  useResource,
  type Board,
  type BoardList,
  type QueryResult,
  type Scope,
} from "./client";

export function RunBoards({ scope, runId }: { scope: Scope; runId: string }) {
  const api = useDocumentSession();
  const allowed = api.payload.session.capabilities.includes("module.boards");
  const drafts = useResource<BoardList>(
    allowed ? boardPath(scope, "dashboards", { source_run_id: runId, status: "draft" }) : undefined,
  );
  const published = useResource<BoardList>(
    allowed
      ? boardPath(scope, "dashboards", { source_run_id: runId, status: "published" })
      : undefined,
  );
  if (drafts.error) return <AssetFeedback {...drafts} />;
  if (published.error) return <AssetFeedback {...published} />;
  const items = [
    ...new Set(
      [...(drafts.data?.items ?? []), ...(published.data?.items ?? [])].map((item) => item.id),
    ),
  ];
  return items.map((id) => <DraftCard key={id} id={id} scope={scope} />);
}
function DraftCard({ id, scope }: { id: string; scope: Scope }) {
  const detail = useResource<Board>(boardPath(scope, "dashboards/" + id));
  if (!detail.data) return <AssetFeedback {...detail} />;
  return <Preview board={detail.data} scope={scope} />;
}
function Preview({ board, scope }: { board: Board; scope: Scope }) {
  const api = useDocumentSession();
  const query = useResource<QueryResult>(boardPath(scope, "dashboards/" + board.id + "/query"), {});
  const capabilities = api.payload.session.capabilities;
  const [dialog, setDialog] = useState(false);
  const [published, setPublished] = useState<Board>();
  const opener = useRef<HTMLButtonElement>(null);
  const cards = boardSpec(board.spec_json).cards;
  const chart = cards.find((card) => card.kind === "dual_axis_combo" || card.kind === "trend_line");
  const visible = [
    ...cards.filter((card) => card.kind === "kpi_card").slice(0, 4),
    ...(chart ? [chart] : []),
  ];
  if (!visible.length && cards[0]) visible.push(cards[0]);
  const saved = published ?? (board.status === "published" ? board : undefined);
  const link =
    saved && api.payload.session.navigation.find((entry) => entry.id === "boards-all")?.href;
  return (
    <section className="asset-preview" aria-label="看板预览" data-dashboard-id={board.id}>
      <header className="asset-title">
        <h3>{saved?.title ?? board.title}</h3>
        <span>{saved ? "已发布" : "已核验"}</span>
      </header>
      {query.data ? (
        <div className="asset-grid">
          {visible.map((card) => (
            <BoardCard key={card.id} card={card} data={query.data?.datasets[card.dataset]} />
          ))}
        </div>
      ) : (
        <AssetFeedback {...query} />
      )}
      {asString(board.summary_json.excerpt) && <p>{asString(board.summary_json.excerpt)}</p>}
      {!!board.validation_warnings?.length && (
        <details>
          <summary>发布提示（{board.validation_warnings.length}）</summary>
          <ul>
            {board.validation_warnings.map((warning, index) => {
              const value = asRecord(warning);
              return (
                <li key={index}>
                  {asString(warning) ||
                    asString(value.message) ||
                    asString(value.fix) ||
                    asString(value.rule_code) ||
                    "请查看原分析中的校验建议。"}
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {saved && link ? (
        <AppLink className="ui-link-button" href={link + "?boardId=" + saved.id}>
          前往看板查看
        </AppLink>
      ) : (
        capabilities.includes("module.analysis") &&
        !saved && (
          <UiButton ref={opener} onClick={() => setDialog(true)}>
            发布看板
          </UiButton>
        )
      )}
      {dialog && (
        <PublishDialog
          board={board}
          scope={scope}
          onClose={() => setDialog(false)}
          onSuccess={(result) => {
            setPublished(result);
            setDialog(false);
          }}
          returnFocus={() => opener.current}
        />
      )}
    </section>
  );
}
function PublishDialog({
  board,
  scope,
  onClose,
  onSuccess,
  returnFocus,
}: {
  board: Board;
  scope: Scope;
  onClose: () => void;
  onSuccess: (item: Board) => void;
  returnFocus: () => HTMLElement | null;
}) {
  const api = useDocumentSession();
  const [title, setTitle] = useState(board.title);
  const [category, setCategory] = useState<string>(board.category);
  const [includeReport, setIncludeReport] = useState(
    !!board.report_id && api.payload.session.capabilities.includes("module.reports"),
  );
  const [daily, setDaily] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const canReport =
    !!board.report_id && api.payload.session.capabilities.includes("module.reports");
  async function publish() {
    if (!title.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      onSuccess(
        await api.request<Board>(
          boardPath(scope, "dashboards/publish"),
          "POST",
          {
            draft_id: board.id,
            title: title.trim(),
            category,
            include_report: includeReport,
            daily_refresh: daily,
          },
          { retainOnNotFound: true, retainOnForbidden: true },
        ),
      );
    } catch (e) {
      setError(failureMessage(e));
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      title="发布看板"
      onClose={onClose}
      busy={busy}
      initialFocus={nameInput}
      returnFocus={returnFocus}
      footer={
        <>
          <UiButton variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </UiButton>
          <UiButton
            type="submit"
            form={"board-publish-" + board.id}
            disabled={!title.trim()}
            busy={busy}
          >
            {busy ? "正在发布…" : "确认发布"}
          </UiButton>
        </>
      }
    >
      <form
        className="asset-form"
        id={"board-publish-" + board.id}
        onSubmit={(e) => {
          e.preventDefault();
          void publish();
        }}
      >
        <label className="asset-field">
          看板名称
          <input
            ref={nameInput}
            className="ui-input"
            value={title}
            maxLength={160}
            required
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="asset-field">
          分组
          <select
            className="ui-input"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {Object.entries(categories).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {canReport && (
          <label>
            <input
              type="checkbox"
              checked={includeReport}
              onChange={(e) => setIncludeReport(e.target.checked)}
            />{" "}
            同步保存复盘报告
          </label>
        )}
        {api.payload.session.capabilities.includes("module.automations") && (
          <label>
            <input type="checkbox" checked={daily} onChange={(e) => setDaily(e.target.checked)} />{" "}
            每天 06:00（北京时间）更新前一天的数据
          </label>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
    </Modal>
  );
}
