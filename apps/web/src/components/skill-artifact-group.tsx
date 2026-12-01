"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Eye, FileCode2, FileSpreadsheet, FileText } from "lucide-react";
import type { components } from "@/generated/api";
import { parseModelContract } from "@/contracts/model-contract";
import { AnalysisMarkdown } from "./analysis-markdown";
import { UiButton } from "./ui/button";
import { UiCodeBlock } from "./ui/code-block";
import { Modal } from "./ui/dialog";

type ArtifactView = components["schemas"]["RunArtifact"] | components["schemas"]["PublicArtifact"];
type Dashboard = components["schemas"]["DashboardDocumentV1"];

function parseCsvRows(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.replace(/\r$/, ""));
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.replace(/\r$/, ""));
    if (row.some((v) => v.length > 0)) rows.push(row);
  }
  return rows;
}

function artifactMeta(artifact: ArtifactView) {
  const media = artifact.mediaType;
  if (media.startsWith("text/markdown")) {
    return {
      icon: FileText,
      format: "Markdown",
      defaultTitle: "归因诊断报告",
    };
  }
  if (media.startsWith("text/csv")) {
    return {
      icon: FileSpreadsheet,
      format: "CSV",
      defaultTitle: "贡献度拆解矩阵",
    };
  }
  return {
    icon: FileCode2,
    format: "JSON",
    defaultTitle: "结构化核验摘要",
  };
}

export function SkillArtifactCard({
  artifact,
  runId,
  scope,
}: {
  artifact: ArtifactView;
  runId: string;
  scope: { tenantId: string; workspaceId: string };
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState("");
  const opener = useRef<HTMLButtonElement>(null);

  const meta = artifactMeta(artifact);
  const Icon = meta.icon;
  const displayTitle = artifact.title?.trim() || meta.defaultTitle;
  const sizeKb = Math.max(1, Math.ceil(artifact.byteSize / 1024));
  const baseQuery = new URLSearchParams(scope).toString();
  const downloadHref = `/api/web/v1/analysis/runs/${runId}/artifacts/${artifact.id}?${baseQuery}`;
  const previewHref = `/api/web/v1/analysis/runs/${runId}/artifacts/${artifact.id}?${new URLSearchParams(
    { ...scope, disposition: "inline" },
  )}`;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      setContent(null);
      setError("");
      try {
        const res = await fetch(previewHref, {
          cache: "no-store",
          signal: controller.signal,
          credentials: "same-origin",
        });
        if (!res.ok) {
          throw new Error(
            res.status === 403
              ? "当前账号无法读取这份技能产物。请联系工作区管理员确认产物关联指标、数据连接或文档的读取权限。"
              : "读取技能产物失败，请重试。",
          );
        }
        const bytes = await res.arrayBuffer();
        if (artifact.sha256 && globalThis.crypto?.subtle) {
          const digestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
          const checksum = Array.from(digestBytes, (b) => b.toString(16).padStart(2, "0")).join("");
          if (checksum !== artifact.sha256) {
            throw new Error("产物内容校验不一致，请刷新会话后重试。");
          }
        }
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (!controller.signal.aborted) setContent(decoded);
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "读取技能产物失败，请重试。");
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [artifact.sha256, open, previewHref]);

  const parsedCsv = useMemo(() => {
    if (!content || !artifact.mediaType.startsWith("text/csv")) return null;
    return parseCsvRows(content);
  }, [artifact.mediaType, content]);

  const parsedJson = useMemo(() => {
    if (!content || !artifact.mediaType.startsWith("application/json")) return null;
    try {
      const value: unknown = JSON.parse(content);
      const dashboard =
        value !== null &&
        typeof value === "object" &&
        "widgets" in value &&
        (() => {
          try {
            return parseModelContract<Dashboard>("DashboardDocumentV1", value);
          } catch {
            return null;
          }
        })();
      return {
        formatted: JSON.stringify(value, null, 2),
        dashboard,
      };
    } catch {
      return { formatted: content, dashboard: null };
    }
  }, [artifact.mediaType, content]);

  const csvHeader = parsedCsv?.[0] ?? [];
  const csvBody = useMemo(() => {
    if (!parsedCsv || parsedCsv.length <= 1) return [];
    const q = filter.trim().toLowerCase();
    return parsedCsv
      .slice(1)
      .filter((row) => !q || row.some((cell) => cell.toLowerCase().includes(q)));
  }, [filter, parsedCsv]);

  return (
    <div className="analysis-file-card skill-artifact-card">
      <span className="analysis-file-icon" aria-hidden="true">
        <Icon size={19} />
      </span>
      <span className="analysis-file-name">
        <strong>{displayTitle}</strong>
        <small>
          {meta.format} · {artifact.name} · {sizeKb} KiB
          {artifact.skillTitle ? ` · ${artifact.skillTitle}` : ""}
        </small>
      </span>
      <div className="skill-artifact-actions">
        <button
          ref={opener}
          type="button"
          className="analysis-file-download"
          aria-label={`预览产物：${displayTitle}`}
          onClick={() => {
            setFilter("");
            setContent(null);
            setError("");
            setOpen(true);
          }}
        >
          <Eye size={16} aria-hidden="true" />
          预览
        </button>
        <a
          className="analysis-file-download"
          href={downloadHref}
          download={artifact.name}
          aria-label={`下载产物：${artifact.name}`}
        >
          <Download size={16} aria-hidden="true" />
          下载
        </a>
      </div>

      {open && (
        <Modal
          title={displayTitle}
          description={`${meta.format} · ${artifact.name} · ${sizeKb} KiB`}
          wide
          open
          onClose={() => setOpen(false)}
          returnFocus={() => opener.current}
          footer={
            <>
              <a className="secondary" href={downloadHref} download={artifact.name}>
                下载原文件
              </a>
              <UiButton onClick={() => setOpen(false)}>关闭</UiButton>
            </>
          }
        >
          {error ? (
            <p role="alert">{error}</p>
          ) : content === null ? (
            <p role="status">正在校验产物完整性并读取内容…</p>
          ) : artifact.mediaType.startsWith("text/markdown") ? (
            <AnalysisMarkdown source={content} embedded />
          ) : parsedCsv ? (
            <div className="skill-artifact-csv">
              <div className="ui-field">
                <label htmlFor={`csv-filter-${artifact.id}`}>筛选拆解行</label>
                <input
                  id={`csv-filter-${artifact.id}`}
                  className="ui-input"
                  type="search"
                  placeholder="输入渠道、品类或数值关键词筛选"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </div>
              <p className="muted" role="status">
                共 {Math.max(0, parsedCsv.length - 1)} 行，当前展示 {csvBody.length} 行
              </p>
              {csvHeader.length > 0 ? (
                <div
                  className="analysis-markdown-table"
                  tabIndex={0}
                  role="region"
                  aria-label={displayTitle}
                >
                  <table>
                    <thead>
                      <tr>
                        {csvHeader.map((col, idx) => (
                          <th key={idx} scope="col">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {csvBody.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {csvHeader.map((_, cIdx) => (
                            <td key={cIdx}>{row[cIdx] || "—"}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p>当前 CSV 文件暂无可展示的数据行。</p>
              )}
            </div>
          ) : parsedJson?.dashboard ? (
            <div className="analysis-markdown">
              <h2>{parsedJson.dashboard.title}</h2>
              <p>
                {parsedJson.dashboard.scope} · 快照创建于 {parsedJson.dashboard.asOf}
              </p>
              <UiCodeBlock title={artifact.name} language="json" code={parsedJson.formatted} />
            </div>
          ) : (
            <UiCodeBlock
              title={artifact.name}
              language="json"
              code={parsedJson?.formatted ?? content}
            />
          )}
        </Modal>
      )}
    </div>
  );
}
