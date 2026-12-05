"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert } from "lucide-react";
import type { PagePayload } from "@/contracts/page";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { AppLink } from "@/components/shell/app-link";
import { UiPageHeading } from "@/components/ui/page-heading";
import { UiCodeBlock } from "@/components/ui/code-block";

export type GatewayAlertItem = {
  id: string;
  serverId: string | null;
  toolId: string | null;
  serverSlug: string;
  toolName: string;
  alertKind: "rug_pull_drift" | "quality_degraded" | "policy_spike";
  severity: "critical" | "warning";
  message: string;
  diffPayload: {
    lockedHash?: string;
    driftedHash?: string;
    lockedSnapshot?: Record<string, unknown>;
    driftedSnapshot?: Record<string, unknown>;
  };
  status: "open" | "resolved";
  resolvedAt: string | null;
  createdAt: string;
};

export function SecurityAlertsPage({ payload }: { payload: PagePayload }) {
  const api = useDocumentSession();
  const { session } = payload;
  const tenantId = session.tenant?.id ?? session.scope.tenantId;
  const workspaceId = session.scope.workspaceId ?? session.workspace?.id;
  const [items, setItems] = useState<GatewayAlertItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const canMutate =
    session.isPlatformAdmin ||
    session.tenantCapabilities.includes("members.write") ||
    session.capabilities.includes("module.admin.capabilities");

  const gatewayNavHref = session.navigation.find((n) => n.id === "capabilities-mcp")?.href;

  const fetchAlertsData = useCallback(async () => {
    if (!tenantId) return [];
    const qs = new URLSearchParams({ tenantId });
    if (workspaceId) qs.set("workspaceId", workspaceId);
    const res = await api.request<{ items: GatewayAlertItem[] }>(`mcp-gateway/alerts?${qs}`, "GET");
    return res.items;
  }, [api, tenantId, workspaceId]);

  const loadAlerts = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    setError("");
    try {
      setItems(await fetchAlertsData());
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载安全与健康预警失败。");
    } finally {
      setLoading(false);
    }
  }, [fetchAlertsData, tenantId]);

  useEffect(() => {
    let active = true;
    fetchAlertsData()
      .then((list) => {
        if (!active) return;
        setItems(list);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "加载安全与健康预警失败。");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchAlertsData]);

  async function resolveAlert(alertId: string) {
    if (!tenantId || resolvingId) return;
    setResolvingId(alertId);
    setError("");
    try {
      await api.request(`mcp-gateway/alerts/${alertId}`, "PATCH", {
        tenantId,
        ...(workspaceId ? { workspaceId } : {}),
      });
      await loadAlerts();
    } catch (err) {
      setError(err instanceof Error ? err.message : "标记处理失败。");
    } finally {
      setResolvingId(null);
    }
  }

  const openCount = items.filter((a) => a.status === "open").length;
  const criticalCount = items.filter(
    (a) => a.status === "open" && a.severity === "critical",
  ).length;

  return (
    <div className="mcp-gateway-stack">
      <section className="panel">
        <UiPageHeading title="健康与安全预警">
          <div className="mcp-inline-actions">
            {gatewayNavHref && (
              <AppLink className="button secondary" href={`${gatewayNavHref}?tab=lifecycle`}>
                前往网关契约复审
              </AppLink>
            )}
            <button
              type="button"
              className="secondary"
              onClick={() => void loadAlerts()}
              disabled={loading}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {loading ? "正在刷新…" : "刷新预警"}
            </button>
          </div>
        </UiPageHeading>
        <p className="muted">
          汇总企业 MCP 网关实时拦截的远端 Schema 指纹未授权变更（Rug Pull
          自动熔断）、工具质量降级与异常越权告警。
          {!canMutate && " 当前账号为只读审计视角，可检视完整契约差异与告警记录。"}
        </p>

        <div className="card-grid" style={{ marginTop: "16px" }}>
          <div className="panel metric">
            <p>待处理预警</p>
            <strong>{openCount}</strong>
          </div>
          <div className="panel metric">
            <p>高危契约熔断 (Rug Pull)</p>
            <strong style={{ color: criticalCount > 0 ? "var(--danger, #a34236)" : undefined }}>
              {criticalCount}
            </strong>
          </div>
          <div className="panel metric">
            <p>累计记录</p>
            <strong>{items.length}</strong>
          </div>
        </div>
      </section>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      <section className="panel" aria-label="网关预警列表">
        <h2>预警事件流</h2>
        {loading && !items.length ? (
          <p className="muted" role="status">
            正在读取网关安全预警…
          </p>
        ) : items.length === 0 ? (
          <p className="muted">当前租户暂无未处理的契约漂移或健康降级预警。</p>
        ) : (
          <div className="mcp-alert-list">
            {items.map((item) => {
              const expanded = expandedId === item.id;
              return (
                <article
                  key={item.id}
                  className="mcp-alert-card"
                  data-severity={item.severity}
                  data-status={item.status}
                >
                  <div className="mcp-alert-head">
                    <div className="mcp-alert-title-row">
                      {item.severity === "critical" ? (
                        <ShieldAlert size={18} aria-hidden="true" />
                      ) : (
                        <AlertTriangle size={18} aria-hidden="true" />
                      )}
                      <span
                        className={`status ${item.status === "open" ? "status-error" : "status-muted"}`}
                      >
                        {item.status === "open" ? "隔离生效中" : "已复审结案"}
                      </span>
                      <strong>
                        {item.serverSlug} · {item.toolName}
                      </strong>
                      <span className="mono muted">
                        {new Date(item.createdAt).toLocaleString("zh-CN")}
                      </span>
                    </div>
                    <div className="mcp-inline-actions">
                      {item.diffPayload?.lockedSnapshot && (
                        <button
                          type="button"
                          className="secondary"
                          aria-expanded={expanded}
                          onClick={() => setExpandedId(expanded ? null : item.id)}
                        >
                          {expanded ? "收起契约对比" : "查看契约指纹对比"}
                        </button>
                      )}
                      {canMutate && item.status === "open" && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={resolvingId === item.id}
                          onClick={() => void resolveAlert(item.id)}
                        >
                          <CheckCircle2 size={15} aria-hidden="true" />
                          {resolvingId === item.id ? "处理中…" : "标记已处理"}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="mcp-alert-message">{item.message}</p>
                  {expanded && item.diffPayload && (
                    <div className="mcp-diff-grid">
                      <div>
                        <p className="mono muted">
                          锁定指纹：{item.diffPayload.lockedHash?.slice(0, 24)}…
                        </p>
                        <UiCodeBlock
                          title="准入锁定契约 (Approved Snapshot)"
                          language="json"
                          code={JSON.stringify(item.diffPayload.lockedSnapshot ?? {}, null, 2)}
                        />
                      </div>
                      <div>
                        <p className="mono muted">
                          漂移指纹：{item.diffPayload.driftedHash?.slice(0, 24)}…
                        </p>
                        <UiCodeBlock
                          title="远端漂移契约 (Drifted Snapshot · 已拦截)"
                          language="json"
                          code={JSON.stringify(item.diffPayload.driftedSnapshot ?? {}, null, 2)}
                        />
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
