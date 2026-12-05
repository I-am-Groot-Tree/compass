"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { PagePayload } from "@/contracts/page";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { Modal } from "@/components/ui/dialog";
import { UiCodeBlock } from "@/components/ui/code-block";

export type GatewayAuditItem = {
  id: string;
  callId: string;
  traceId: string;
  runId: string | null;
  sessionId: string | null;
  sourceKind: string;
  tenantId: string;
  workspaceId: string | null;
  actorUserId: string | null;
  actorLabel: string;
  actorRoles: string[];
  serverSlug: string;
  toolName: string;
  schemaHash: string | null;
  redactedArgs: Record<string, unknown>;
  decision: string;
  policyReason: string | null;
  approvalId: string | null;
  approverUserId: string | null;
  idempotencyKey: string | null;
  downstreamStatus: number | null;
  gatewayMs: number;
  totalMs: number;
  occurredAt: string;
};

const DECISION_LABELS: Record<string, string> = {
  allowed: "放行 (allowed)",
  hitl_approved: "审批通过放行",
  hitl_pending: "挂起待审批 (L3)",
  denied_rbac: "RBAC 拦截",
  denied_abac: "ABAC 越界拦截",
  denied_hitl: "HITL 防篡改/防重放拦截",
  denied_lifecycle: "生命周期/断路器拦截",
  denied_auth: "鉴权阻断 (401)",
  quarantined_drift: "Rug Pull 契约熔断",
  audit_exported: "审计 CSV 导出",
};

const SOURCE_LABELS: Record<string, string> = {
  compass_run: "Compass Run",
  mcp_app: "MCP App 沙箱",
  external_harness: "外部 Agent / IDE",
  admin_console: "管理控制台",
};

export function GatewayAuditPanel({ payload }: { payload: PagePayload }) {
  const api = useDocumentSession();
  const { session, pageData } = payload;
  const tenantId = session.tenant?.id ?? session.scope.tenantId;
  const defaultWsId = session.scope.workspaceId;

  const [sourceKind, setSourceKind] = useState("");
  const [decision, setDecision] = useState("");
  const [queryText, setQueryText] = useState("");
  const [items, setItems] = useState<GatewayAuditItem[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<GatewayAuditItem | null>(null);

  const requestAuditPage = useCallback(
    async (cursor?: string) => {
      if (!tenantId) return { items: [] as GatewayAuditItem[], total: 0, nextCursor: null };
      const qs = new URLSearchParams({ tenantId });
      if (!session.tenantCapabilities.includes("audit.read") && defaultWsId) {
        qs.set("workspaceId", defaultWsId);
      }
      if (sourceKind) qs.set("sourceKind", sourceKind);
      if (decision) qs.set("decision", decision);
      if (queryText.trim()) qs.set("query", queryText.trim());
      if (cursor) qs.set("cursor", cursor);
      return api.request<{
        items: GatewayAuditItem[];
        total: number;
        nextCursor: string | null;
      }>(`mcp-gateway/audit?${qs}`, "GET");
    },
    [api, decision, defaultWsId, queryText, session.tenantCapabilities, sourceKind, tenantId],
  );

  const fetchAudit = useCallback(
    async (cursor?: string) => {
      if (!tenantId) return;
      setLoading(true);
      setError("");
      try {
        const res = await requestAuditPage(cursor);
        setItems(res.items);
        setTotal(res.total);
        setNextCursor(res.nextCursor);
      } catch (err) {
        setError(err instanceof Error ? err.message : "读取网关工具审计日志失败。");
      } finally {
        setLoading(false);
      }
    },
    [requestAuditPage, tenantId],
  );

  useEffect(() => {
    let active = true;
    requestAuditPage()
      .then((res) => {
        if (!active) return;
        setItems(res.items);
        setTotal(res.total);
        setNextCursor(res.nextCursor);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "读取网关工具审计日志失败。");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [requestAuditPage]);

  function onFilterSubmit(event: FormEvent) {
    event.preventDefault();
    void fetchAudit();
  }

  async function handleExportCsv() {
    if (!tenantId || exporting) return;
    setExporting(true);
    setError("");
    try {
      const blob = await api.request<Blob>("mcp-gateway/audit/export", "POST", {
        tenantId,
        ...(!session.tenantCapabilities.includes("audit.read") && defaultWsId
          ? { workspaceId: defaultWsId }
          : {}),
        ...(sourceKind ? { sourceKind } : {}),
        ...(decision ? { decision } : {}),
        ...(queryText.trim() ? { query: queryText.trim() } : {}),
      });
      api.download(blob, "mcp-gateway-audit.csv");
      await fetchAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出网关审计 CSV 失败。");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="mcp-gateway-audit">
      <div className="mcp-section-bar">
        <p className="muted">
          网关 append-only 不可篡改工具调用台账（含跨 Agent 外部连接、Compass Run 与 MCP App
          沙箱交互，敏感参数自动掩码）。
        </p>
        {pageData.canExportAudit && (
          <button
            type="button"
            className="secondary"
            disabled={exporting}
            onClick={() => void handleExportCsv()}
          >
            {exporting ? "正在导出…" : "导出网关审计 CSV"}
          </button>
        )}
      </div>

      <form onSubmit={onFilterSubmit} className="audit-filters" aria-label="网关工具审计筛选">
        <label>
          调用来源
          <select value={sourceKind} onChange={(e) => setSourceKind(e.target.value)}>
            <option value="">全部来源</option>
            <option value="compass_run">Compass Run</option>
            <option value="mcp_app">MCP App 沙箱</option>
            <option value="external_harness">外部 Agent / IDE</option>
            <option value="admin_console">管理控制台</option>
          </select>
        </label>
        <label>
          策略裁决
          <select value={decision} onChange={(e) => setDecision(e.target.value)}>
            <option value="">全部裁决</option>
            <option value="allowed">放行 (allowed)</option>
            <option value="hitl_approved">审批通过放行</option>
            <option value="hitl_pending">挂起待审批 (L3)</option>
            <option value="denied_rbac">RBAC 拦截</option>
            <option value="denied_abac">ABAC 越界拦截</option>
            <option value="denied_hitl">HITL 防篡改/重放拦截</option>
            <option value="denied_lifecycle">生命周期/断路器拦截</option>
            <option value="denied_auth">鉴权阻断 (401)</option>
            <option value="quarantined_drift">Rug Pull 契约熔断</option>
            <option value="audit_exported">审计导出记录</option>
          </select>
        </label>
        <label>
          检索关键词
          <input
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="trace_id / 工具名 / 调用人"
            maxLength={120}
          />
        </label>
        <button type="submit" className="secondary" disabled={loading}>
          筛选
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setSourceKind("");
            setDecision("");
            setQueryText("");
          }}
        >
          重置
        </button>
      </form>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>时间</th>
              <th>Trace ID</th>
              <th>来源 / 主体</th>
              <th>服务 / 工具</th>
              <th>策略裁决</th>
              <th>网关耗时</th>
              <th>证据链</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>{new Date(item.occurredAt).toLocaleString("zh-CN")}</td>
                <td className="mono">{item.traceId}</td>
                <td>
                  <div>{item.actorLabel}</div>
                  <small className="muted">
                    {SOURCE_LABELS[item.sourceKind] ?? item.sourceKind} ·{" "}
                    {item.actorRoles.join(", ") || "—"}
                  </small>
                </td>
                <td>
                  <div className="mono">{item.toolName}</div>
                  <small className="muted">{item.serverSlug}</small>
                </td>
                <td>
                  <span
                    className={`status ${
                      item.decision.startsWith("denied") || item.decision.startsWith("quarantined")
                        ? "status-error"
                        : item.decision === "hitl_pending"
                          ? "status-muted"
                          : ""
                    }`}
                  >
                    {DECISION_LABELS[item.decision] ?? item.decision}
                  </span>
                </td>
                <td className="mono">{item.gatewayMs} ms</td>
                <td>
                  <button type="button" className="secondary" onClick={() => setSelected(item)}>
                    查看证据链
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!loading && items.length === 0 && (
        <p className="empty" role="status">
          当前筛选条件下暂无匹配的网关工具调用审计记录。
        </p>
      )}

      <div className="pagination">
        <span>共 {total} 条网关审计记录</span>
        {nextCursor && (
          <button
            type="button"
            className="secondary"
            disabled={loading}
            onClick={() => void fetchAudit(nextCursor)}
          >
            下一页
          </button>
        )}
      </div>

      {selected && (
        <Modal
          open={Boolean(selected)}
          onClose={() => setSelected(null)}
          placement="right"
          wide
          title={`全链路审计证据回溯 · ${selected.traceId}`}
          description={`${selected.serverSlug} / ${selected.toolName}`}
        >
          <dl className="details">
            <dt>发生时间</dt>
            <dd>{new Date(selected.occurredAt).toLocaleString("zh-CN")}</dd>
            <dt>调用流水号 (call_id)</dt>
            <dd className="mono">{selected.callId}</dd>
            <dt>关联 Run / Session</dt>
            <dd className="mono">
              {selected.runId ?? "外部直连无 Run"} / {selected.sessionId ?? "—"}
            </dd>
            <dt>调用主体与角色</dt>
            <dd>
              {selected.actorLabel} ({selected.actorRoles.join(", ") || "—"}) ·{" "}
              {SOURCE_LABELS[selected.sourceKind] ?? selected.sourceKind}
            </dd>
            <dt>锁定 Schema Hash</dt>
            <dd className="mono">{selected.schemaHash ?? "—"}</dd>
            <dt>治理裁决与说明</dt>
            <dd>
              {DECISION_LABELS[selected.decision] ?? selected.decision}
              {selected.policyReason ? ` — ${selected.policyReason}` : ""}
            </dd>
            <dt>L3 审批单 / 批准人</dt>
            <dd className="mono">
              {selected.approvalId ?? "未触发"} / {selected.approverUserId ?? "—"}
            </dd>
            <dt>幂等键 / 下游状态</dt>
            <dd className="mono">
              {selected.idempotencyKey ?? "—"} / HTTP {selected.downstreamStatus ?? "未下发"}
            </dd>
            <dt>网关治理耗时 / 总耗时</dt>
            <dd className="mono">
              {selected.gatewayMs} ms / {selected.totalMs} ms
            </dd>
          </dl>
          <div style={{ marginTop: "16px" }}>
            <UiCodeBlock
              title="脱敏入参快照 (redacted_args_json)"
              language="json"
              code={JSON.stringify(selected.redactedArgs ?? {}, null, 2)}
            />
          </div>
        </Modal>
      )}
    </div>
  );
}
