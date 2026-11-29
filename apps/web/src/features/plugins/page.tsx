"use client";

import "./plugins.css";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ApiError } from "@/client/request-scope";
import type { PagePayload } from "@/contracts/page";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { UiButton } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import {
  createPluginsApi,
  simulateLocalToolSearch,
  type PluginCatalogItemView,
  type PluginConnectionView,
  type PluginLoadingMode,
  type PluginMarketplaceItemView,
  type PluginScope,
  type PluginToolSearchStatsView,
} from "./api";
import { ConnectDrawer, type ConnectDrawerMode } from "./connect-drawer";
import { SubmitDrawer, type SubmitDrawerMode } from "./submit-drawer";
import { ToolSchemaDrawer, type ToolSchemaTarget } from "./tool-schema-drawer";

type TabId = "market" | "mine" | "review";

type ConfirmAction =
  | { kind: "delete_conn"; conn: PluginConnectionView }
  | { kind: "disable_catalog"; item: PluginCatalogItemView }
  | { kind: "reject_catalog"; item: PluginCatalogItemView };

const EMPTY_STATS: PluginToolSearchStatsView = {
  enabledConnectionCount: 0,
  totalExternalTools: 0,
  eagerTools: 0,
  deferredTools: 0,
  toolSearchActive: false,
  estimatedFullTokens: 0,
  estimatedInitialTokens: 0,
  estimatedSavedPercent: 0,
};

export function PluginsPage({ payload, scope }: { payload: PagePayload; scope: PluginScope }) {
  const session = useDocumentSession();
  const api = useMemo(() => createPluginsApi(session, scope), [session, scope]);

  const canReview =
    payload.session.isPlatformAdmin || payload.session.tenantCapabilities.includes("members.write");

  const [activeTab, setActiveTab] = useState<TabId>("market");
  const tabRefs = useRef<Record<TabId, HTMLButtonElement | null>>({
    market: null,
    mine: null,
    review: null,
  });

  const [marketItems, setMarketItems] = useState<PluginMarketplaceItemView[]>([]);
  const [connections, setConnections] = useState<PluginConnectionView[]>([]);
  const [tsStats, setTsStats] = useState<PluginToolSearchStatsView>(EMPTY_STATS);
  const [catalogItems, setCatalogItems] = useState<PluginCatalogItemView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [banner, setBanner] = useState<{
    tone: "success" | "warning" | "error";
    text: string;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [marketSearch, setMarketSearch] = useState("");
  const [marketSource, setMarketSource] = useState<string>("all");

  const [connectMode, setConnectMode] = useState<ConnectDrawerMode>({ kind: "closed" });
  const [submitMode, setSubmitMode] = useState<SubmitDrawerMode>({ kind: "closed" });
  const [schemaTarget, setSchemaTarget] = useState<ToolSchemaTarget | null>(null);

  const [tsSimOpen, setTsSimOpen] = useState(false);
  const [tsQuery, setTsQuery] = useState("大促 竞品");

  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmReason, setConfirmReason] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [confirmBusy, setConfirmBusy] = useState(false);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  const [refreshTick, setRefreshTick] = useState(0);
  const loadAll = useCallback(async () => {
    setRefreshTick((t) => t + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      setLoading(true);
      setLoadError("");
      try {
        const [mkt, conns, cat] = await Promise.all([
          api.listMarketplace(controller.signal),
          api.listConnections(controller.signal),
          api.listCatalog(controller.signal),
        ]);
        if (controller.signal.aborted) return;
        setMarketItems(mkt.items);
        setConnections(conns.items);
        setTsStats(conns.toolSearchStats);
        setCatalogItems(cat.items);
      } catch (err) {
        if (controller.signal.aborted) return;
        setLoadError(
          err instanceof Error && err.message
            ? `插件列表暂时无法加载，请稍后重试。（${err.message}）`
            : "插件列表暂时无法加载，请稍后重试。",
        );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [api, refreshTick]);

  const tsResult = useMemo(
    () => (tsSimOpen ? simulateLocalToolSearch(connections, tsQuery, 5) : null),
    [tsSimOpen, connections, tsQuery],
  );

  const availableTabs: TabId[] = canReview ? ["market", "mine", "review"] : ["market", "mine"];

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: TabId) {
    const idx = availableTabs.indexOf(current);
    if (idx === -1) return;
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % availableTabs.length;
    else if (event.key === "ArrowLeft")
      nextIdx = (idx - 1 + availableTabs.length) % availableTabs.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = availableTabs.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const nextTab = availableTabs[nextIdx];
      setActiveTab(nextTab);
      tabRefs.current[nextTab]?.focus();
    }
  }

  const filteredMarket = useMemo(() => {
    const q = marketSearch.trim().toLowerCase();
    return marketItems.filter((item) => {
      if (marketSource === "builtin_preset" && item.source !== "builtin_preset") return false;
      if (marketSource === "platform_public" && item.visibility !== "platform_public") return false;
      if (marketSource === "tenant_private" && item.visibility !== "tenant_private") return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        item.slug.toLowerCase().includes(q) ||
        (item.discoveredTools ?? []).some(
          (t) => t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q),
        )
      );
    });
  }, [marketItems, marketSearch, marketSource]);

  const pendingReviews = useMemo(
    () => catalogItems.filter((item) => item.status === "pending_review"),
    [catalogItems],
  );
  const managedCatalogItems = useMemo(
    () => catalogItems.filter((item) => item.status === "published" || item.status === "disabled"),
    [catalogItems],
  );

  async function handleToggleEnabled(conn: PluginConnectionView) {
    setBanner(null);
    setBusyId(conn.id);
    try {
      const updated = await api.patchConnection(conn.id, {
        revision: conn.revision,
        enabled: !conn.enabled,
      });
      setBanner({
        tone: "success",
        text: updated.enabled
          ? `已开启「${updated.name}」自动装载。`
          : `已暂停「${updated.name}」自动装载，后续新分析任务不再暴露该插件。`,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        tone: "error",
        text:
          err instanceof ApiError && err.status === 409
            ? "插件状态已被更新，请刷新最新列表后重试。"
            : err instanceof Error
              ? err.message
              : "更新自动装载状态失败。",
      });
      await loadAll();
    } finally {
      setBusyId(null);
    }
  }

  async function handleChangeLoadingMode(conn: PluginConnectionView, nextMode: PluginLoadingMode) {
    setBanner(null);
    setBusyId(conn.id);
    try {
      await api.patchConnection(conn.id, {
        revision: conn.revision,
        loadingMode: nextMode,
      });
      setBanner({
        tone: "success",
        text: `已将「${conn.name}」加载策略切换为 ${nextMode}。`,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        tone: "error",
        text:
          err instanceof ApiError && err.status === 409
            ? "插件状态已被更新，请刷新最新列表后重试。"
            : err instanceof Error
              ? err.message
              : "切换加载策略失败。",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleQuickProbe(conn: PluginConnectionView) {
    setBanner(null);
    setBusyId(conn.id);
    try {
      const res = await api.probeConnection({ connectionId: conn.id });
      if (res.check.passed) {
        setBanner({
          tone: res.lastSyncWarning ? "warning" : "success",
          text: res.lastSyncWarning
            ? `远端工具清单已变更，请点击编辑重新探测并复核机审。（${res.lastSyncWarning}）`
            : `连通与机审质检通过，共发现 ${res.tools.length} 个可用工具（耗时 ${res.check.elapsedMs} ms）。`,
        });
      } else {
        const reason =
          (res.check.findings ?? [])
            .filter((f) => f.severity === "error")
            .map((f) => f.message)
            .join("；") || "握手探测失败";
        setBanner({
          tone: "error",
          text: `未通过连接与自动化机审质检：${reason}。请修正后重试。`,
        });
      }
      await loadAll();
    } catch (err) {
      setBanner({
        tone: "error",
        text: err instanceof Error ? err.message : "测试连通失败，请稍后重试。",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleApproveOrRestore(
    item: PluginCatalogItemView,
    decision: "approve" | "restore",
  ) {
    setBanner(null);
    setBusyId(item.id);
    try {
      const updated = await api.reviewCatalogItem(item.id, {
        revision: item.revision,
        decision,
      });
      setBanner({
        tone: "success",
        text:
          decision === "approve"
            ? `已批准上架「${updated.name}」。`
            : `已恢复上架「${updated.name}」。`,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        tone: "error",
        text:
          err instanceof ApiError && err.status === 409
            ? "插件状态已被更新，请刷新最新列表后重试。"
            : err instanceof Error
              ? err.message
              : "审核操作失败。",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmDialog() {
    if (!confirmAction) return;
    setConfirmError("");
    if (confirmAction.kind === "disable_catalog" && confirmReason.trim().length < 2) {
      setConfirmError("请填写至少 2 个字符的下架原因说明。");
      return;
    }
    setConfirmBusy(true);
    try {
      if (confirmAction.kind === "delete_conn") {
        await api.deleteConnection(confirmAction.conn.id, confirmAction.conn.revision);
        setBanner({ tone: "success", text: `已删除个人连接「${confirmAction.conn.name}」。` });
      } else if (confirmAction.kind === "disable_catalog") {
        await api.disableCatalogItem(confirmAction.item.id, {
          revision: confirmAction.item.revision,
          reason: confirmReason.trim(),
        });
        setBanner({
          tone: "warning",
          text: `已一键下架「${confirmAction.item.name}」，已接入该条目的连接在新任务与运行期复核中自动停用。`,
        });
      } else {
        await api.reviewCatalogItem(confirmAction.item.id, {
          revision: confirmAction.item.revision,
          decision: "reject",
          ...(confirmReason.trim() ? { comment: confirmReason.trim() } : {}),
        });
        setBanner({ tone: "warning", text: `已驳回「${confirmAction.item.name}」的上架申请。` });
      }
      setConfirmAction(null);
      setConfirmReason("");
      await loadAll();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConfirmError("插件状态已被更新，请刷新最新列表后重试。");
      } else {
        setConfirmError(err instanceof Error ? err.message : "操作失败，请重试。");
      }
    } finally {
      setConfirmBusy(false);
    }
  }

  return (
    <section className="plugins-page" aria-label="全部插件">
      <header className="ui-page-heading">
        <div className="plugins-heading-copy">
          <h2>全部插件</h2>
          <p>
            接入内置与自定义 Streamable HTTP MCP 工具；个人开启后自动纳入分析工具池，默认按 Tool
            Search 延迟动态发现。
          </p>
        </div>
        <div className="ui-actions">
          <UiButton variant="secondary" onClick={() => setSubmitMode({ kind: "new" })}>
            提交插件上架
          </UiButton>
          <UiButton onClick={() => setConnectMode({ kind: "custom" })}>+ 自定义 MCP 接入</UiButton>
        </div>
      </header>

      {banner && (
        <div className="ui-notice" data-tone={banner.tone} role="status">
          <span>{banner.text}</span>
        </div>
      )}

      <div className="plugins-tabs" role="tablist" aria-label="插件中心视图">
        <button
          ref={(el) => {
            tabRefs.current.market = el;
          }}
          type="button"
          role="tab"
          id="plugins-tab-market"
          className="plugins-tab-btn"
          aria-selected={activeTab === "market"}
          aria-controls="plugins-panel-market"
          tabIndex={activeTab === "market" ? 0 : -1}
          onClick={() => setActiveTab("market")}
          onKeyDown={(e) => handleTabKeyDown(e, "market")}
        >
          插件市场 <span className="plugins-count-pill">{marketItems.length}</span>
        </button>
        <button
          ref={(el) => {
            tabRefs.current.mine = el;
          }}
          type="button"
          role="tab"
          id="plugins-tab-mine"
          className="plugins-tab-btn"
          aria-selected={activeTab === "mine"}
          aria-controls="plugins-panel-mine"
          tabIndex={activeTab === "mine" ? 0 : -1}
          onClick={() => setActiveTab("mine")}
          onKeyDown={(e) => handleTabKeyDown(e, "mine")}
        >
          我的插件 <span className="plugins-count-pill">{connections.length}</span>
        </button>
        {canReview && (
          <button
            ref={(el) => {
              tabRefs.current.review = el;
            }}
            type="button"
            role="tab"
            id="plugins-tab-review"
            className="plugins-tab-btn"
            aria-selected={activeTab === "review"}
            aria-controls="plugins-panel-review"
            tabIndex={activeTab === "review" ? 0 : -1}
            onClick={() => setActiveTab("review")}
            onKeyDown={(e) => handleTabKeyDown(e, "review")}
          >
            上架审核{" "}
            <span
              className="plugins-count-pill"
              data-tone={pendingReviews.length > 0 ? "warning" : undefined}
            >
              {pendingReviews.length}
            </span>
          </button>
        )}
      </div>

      {loading ? (
        <p className="ui-notice" role="status">
          正在加载插件列表…
        </p>
      ) : loadError ? (
        <div className="ui-panel">
          <p className="ui-notice" data-tone="error" role="alert" style={{ marginBottom: 12 }}>
            {loadError}
          </p>
          <UiButton variant="secondary" onClick={() => void loadAll()}>
            重试
          </UiButton>
        </div>
      ) : (
        <>
          {/* Tab 1: Marketplace */}
          <div
            id="plugins-panel-market"
            role="tabpanel"
            aria-labelledby="plugins-tab-market"
            hidden={activeTab !== "market"}
          >
            <div className="plugins-filter-bar" style={{ marginBottom: 16 }}>
              <input
                type="search"
                className="ui-input plugins-filter-search"
                aria-label="搜索插件市场"
                placeholder="搜索插件名称、简介或工具名…"
                value={marketSearch}
                onChange={(e) => setMarketSearch(e.target.value)}
              />
              <select
                className="ui-input plugins-filter-select"
                aria-label="按来源筛选"
                value={marketSource}
                onChange={(e) => setMarketSource(e.target.value)}
              >
                <option value="all">全部来源</option>
                <option value="builtin_preset">内置预置</option>
                <option value="platform_public">平台公共</option>
                <option value="tenant_private">租户私有</option>
              </select>
              <span className="plugins-badge" data-tone="primary">
                远程 Streamable HTTP MCP
              </span>
            </div>

            {filteredMarket.length === 0 ? (
              <div className="plugins-empty">
                <p style={{ margin: 0 }}>
                  暂无已上架的插件。你可以点击「自定义 MCP 接入」直接连接 Streamable HTTP MCP 服务。
                </p>
                <UiButton onClick={() => setConnectMode({ kind: "custom" })}>
                  + 自定义 MCP 接入
                </UiButton>
              </div>
            ) : (
              <div className="plugins-card-grid">
                {filteredMarket.map((item) => {
                  const existingConn = item.connectedConnectionId
                    ? connections.find((c) => c.id === item.connectedConnectionId)
                    : undefined;
                  return (
                    <article key={item.id} className="plugins-card">
                      <div className="plugins-card-head">
                        <h3>{item.name}</h3>
                        <span
                          className="plugins-badge"
                          data-tone={item.source === "builtin_preset" ? "primary" : undefined}
                        >
                          {item.source === "builtin_preset"
                            ? "内置预置"
                            : item.visibility === "platform_public"
                              ? "平台公共"
                              : "租户私有"}
                        </span>
                      </div>

                      <p className="plugins-card-summary">{item.summary}</p>

                      <div className="plugins-endpoint-pill" title={item.endpoint}>
                        {item.endpoint}
                      </div>

                      <div className="plugins-tool-tags">
                        {(item.discoveredTools ?? []).slice(0, 4).map((t) => (
                          <span key={t.name} className="plugins-tool-tag">
                            {t.name}
                          </span>
                        ))}
                        {(item.discoveredTools ?? []).length > 4 && (
                          <span className="plugins-tool-tag">
                            +{(item.discoveredTools ?? []).length - 4} 个工具
                          </span>
                        )}
                      </div>

                      <div className="plugins-card-foot">
                        <span className="ui-field-hint">
                          {item.authType === "bearer" ? "个人 Bearer Token" : "免密直连"} ·{" "}
                          {(item.discoveredTools ?? []).length} 个工具
                        </span>
                        <div className="ui-actions">
                          <UiButton
                            variant="secondary"
                            className="plugins-btn-sm"
                            onClick={() =>
                              setSchemaTarget({
                                title: item.name,
                                summary: item.summary,
                                endpoint: item.endpoint,
                                authType: item.authType,
                                tools: item.discoveredTools ?? [],
                              })
                            }
                          >
                            查看工具
                          </UiButton>
                          {existingConn ? (
                            <UiButton
                              variant="secondary"
                              className="plugins-btn-sm"
                              onClick={() =>
                                setConnectMode({ kind: "edit", connection: existingConn })
                              }
                            >
                              {existingConn.enabled ? "已开启 · 管理" : "已接入 · 管理"}
                            </UiButton>
                          ) : (
                            <UiButton
                              className="plugins-btn-sm"
                              onClick={() => setConnectMode({ kind: "catalog", item })}
                            >
                              接入
                            </UiButton>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* Tab 2: My Plugins */}
          <div
            id="plugins-panel-mine"
            role="tabpanel"
            aria-labelledby="plugins-tab-mine"
            hidden={activeTab !== "mine"}
          >
            <div className="plugins-ts-banner" style={{ marginBottom: 16 }}>
              <div className="plugins-ts-banner-copy">
                <strong>Tool Search 按需动态发现与上下文负载</strong>
                <p>
                  {tsStats.enabledConnectionCount > 0
                    ? `当前已开启 ${tsStats.enabledConnectionCount} 个插件（共 ${tsStats.totalExternalTools} 个外部工具），默认启用 Tool Search 按需动态发现，预计节省约 ${tsStats.estimatedSavedPercent}% 初始工具声明 Token。`
                    : "当前尚未开启外部插件连接；接入并开启后，外部工具默认进入 deferred 延迟池按需激活。"}
                </p>
                <div className="plugins-ts-metrics">
                  <span>常驻直出：{tsStats.eagerTools} 个</span>
                  <span>延迟按需池：{tsStats.deferredTools} 个</span>
                  <span>
                    预估初始声明：{tsStats.estimatedInitialTokens} tok（全量{" "}
                    {tsStats.estimatedFullTokens} tok）
                  </span>
                </div>
              </div>
              <UiButton variant="secondary" onClick={() => setTsSimOpen(true)}>
                试测 Tool Search 检索
              </UiButton>
            </div>

            {connections.length === 0 ? (
              <div className="plugins-empty">
                <p style={{ margin: 0 }}>
                  你尚未接入任何插件。前往「插件市场」一键接入内置插件，或添加自定义 MCP。
                </p>
                <div className="ui-actions">
                  <UiButton variant="secondary" onClick={() => setActiveTab("market")}>
                    浏览插件市场
                  </UiButton>
                  <UiButton onClick={() => setConnectMode({ kind: "custom" })}>
                    + 自定义 MCP 接入
                  </UiButton>
                </div>
              </div>
            ) : (
              <div className="plugins-table-wrap">
                <table className="plugins-table">
                  <thead>
                    <tr>
                      <th scope="col">连接名称</th>
                      <th scope="col">来源</th>
                      <th scope="col">Streamable HTTP Endpoint</th>
                      <th scope="col">加载策略（Tool Search）</th>
                      <th scope="col">启用工具</th>
                      <th scope="col">凭据</th>
                      <th scope="col">自动装载</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {connections.map((conn) => {
                      const connTools = conn.tools ?? [];
                      const enabledToolsCount = connTools.filter((t) => t.enabled).length;
                      const isBusy = busyId === conn.id;
                      const toggleDisabled =
                        isBusy || conn.catalogDisabled || conn.checkStatus === "failed";
                      return (
                        <tr key={conn.id}>
                          <td>
                            <div className="plugins-conn-title">
                              <strong>{conn.name}</strong>
                              <div className="plugins-conn-badges">
                                <span
                                  className="plugins-badge"
                                  data-tone={
                                    conn.checkStatus === "passed"
                                      ? "primary"
                                      : conn.checkStatus === "failed"
                                        ? "danger"
                                        : "warning"
                                  }
                                >
                                  {conn.checkStatus === "passed"
                                    ? "机审通过"
                                    : conn.checkStatus === "failed"
                                      ? "机审未通过"
                                      : "待机审"}
                                </span>
                                {conn.catalogDisabled && (
                                  <span className="plugins-badge" data-tone="danger">
                                    市场已下架
                                  </span>
                                )}
                                {conn.lastSyncWarning && (
                                  <span
                                    className="plugins-badge"
                                    data-tone="warning"
                                    title="远端工具清单已变更，请点击编辑重新探测并复核机审。"
                                  >
                                    清单已变更
                                  </span>
                                )}
                              </div>
                            </div>
                          </td>
                          <td>{conn.source === "catalog" ? "插件市场" : "自定义 MCP"}</td>
                          <td>
                            <span className="plugins-mono">{conn.endpoint}</span>
                          </td>
                          <td>
                            <select
                              aria-label={`${conn.name} 加载策略`}
                              className="ui-input plugins-mode-select"
                              disabled={isBusy}
                              value={conn.loadingMode}
                              onChange={(e) =>
                                void handleChangeLoadingMode(
                                  conn,
                                  e.target.value as PluginLoadingMode,
                                )
                              }
                            >
                              <option value="deferred">延迟按需（deferred）</option>
                              <option value="always_load">始终常驻（always_load）</option>
                              <option value="auto">自动阈值（auto）</option>
                            </select>
                          </td>
                          <td>
                            <UiButton
                              variant="quiet"
                              className="plugins-btn-sm"
                              onClick={() =>
                                setSchemaTarget({
                                  title: conn.name,
                                  endpoint: conn.endpoint,
                                  authType: conn.authType,
                                  tools: connTools,
                                  lastCheck: conn.lastCheck,
                                })
                              }
                            >
                              {connTools.length > 0
                                ? `${enabledToolsCount} / ${connTools.length} 个`
                                : "查看契约"}
                            </UiButton>
                          </td>
                          <td>
                            {conn.authType === "none" ? (
                              <span className="plugins-badge">免密</span>
                            ) : conn.hasToken ? (
                              <span className="plugins-badge" data-tone="primary">
                                已加密保存
                              </span>
                            ) : (
                              <span className="plugins-badge" data-tone="warning">
                                待填 Token
                              </span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              role="switch"
                              className="plugins-switch"
                              aria-checked={conn.enabled && !conn.catalogDisabled}
                              aria-label={`${conn.name} 自动装载开关`}
                              disabled={toggleDisabled}
                              onClick={() => void handleToggleEnabled(conn)}
                            >
                              <span className="plugins-switch-thumb" aria-hidden="true" />
                            </button>
                          </td>
                          <td>
                            <div className="ui-actions">
                              <UiButton
                                variant="secondary"
                                className="plugins-btn-sm"
                                busy={isBusy}
                                onClick={() => void handleQuickProbe(conn)}
                              >
                                测试
                              </UiButton>
                              <UiButton
                                variant="secondary"
                                className="plugins-btn-sm"
                                disabled={isBusy}
                                onClick={() => setConnectMode({ kind: "edit", connection: conn })}
                              >
                                编辑
                              </UiButton>
                              {conn.source === "custom" && conn.checkStatus === "passed" && (
                                <UiButton
                                  variant="secondary"
                                  className="plugins-btn-sm"
                                  disabled={isBusy}
                                  onClick={() =>
                                    setSubmitMode({ kind: "promote", connection: conn })
                                  }
                                >
                                  提交上架
                                </UiButton>
                              )}
                              <UiButton
                                variant="danger"
                                className="plugins-btn-sm"
                                disabled={isBusy}
                                onClick={() => {
                                  setConfirmReason("");
                                  setConfirmError("");
                                  setConfirmAction({ kind: "delete_conn", conn });
                                }}
                              >
                                删除
                              </UiButton>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Tab 3: Admin Review */}
          {canReview && (
            <div
              id="plugins-panel-review"
              role="tabpanel"
              aria-labelledby="plugins-tab-review"
              hidden={activeTab !== "review"}
            >
              <div className="ui-notice" style={{ marginBottom: 16 }}>
                <span>
                  展示提交条目的 5
                  项自动化机审报告与握手探测工具清单；管理员批准后对目标范围成员可见，异常插件可随时一键下架。
                </span>
              </div>

              <h3 style={{ marginBottom: 12 }}>待审核队列</h3>
              {pendingReviews.length === 0 ? (
                <div className="plugins-empty" style={{ marginBottom: 24 }}>
                  <p style={{ margin: 0 }}>当前没有待审核的插件条目。</p>
                </div>
              ) : (
                <div className="plugins-review-list" style={{ marginBottom: 24 }}>
                  {pendingReviews.map((item) => (
                    <article key={item.id} className="plugins-review-card">
                      <div className="plugins-card-head">
                        <div>
                          <h4 style={{ margin: 0, fontSize: "1rem" }}>{item.name}</h4>
                          <span className="plugins-mono ui-field-hint">
                            {item.slug} · {item.endpoint}
                          </span>
                        </div>
                        <span className="plugins-badge" data-tone="warning">
                          待审核 · {item.visibility === "platform_public" ? "平台公共" : "租户私有"}
                        </span>
                      </div>
                      <p style={{ margin: 0 }}>{item.summary}</p>
                      {item.lastCheck && (
                        <div
                          className="ui-notice"
                          data-tone={item.lastCheck.passed ? "success" : "error"}
                        >
                          <div>
                            <strong>
                              {item.lastCheck.passed ? "机审质检通过" : "机审质检未通过"}
                            </strong>{" "}
                            （{(item.discoveredTools ?? []).length} 个工具 ·{" "}
                            {item.lastCheck.elapsedMs} ms）
                            {(item.lastCheck.findings ?? []).length > 0 && (
                              <ul className="plugins-findings" style={{ marginTop: 4 }}>
                                {(item.lastCheck.findings ?? []).map((f, i) => (
                                  <li key={`${f.code}-${i}`}>
                                    [{f.severity}] {f.message}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>
                      )}
                      <div className="ui-actions">
                        <UiButton
                          variant="secondary"
                          className="plugins-btn-sm"
                          onClick={() =>
                            setSchemaTarget({
                              title: item.name,
                              summary: item.summary,
                              endpoint: item.endpoint,
                              authType: item.authType,
                              tools: item.discoveredTools ?? [],
                              lastCheck: item.lastCheck,
                            })
                          }
                        >
                          查看工具契约
                        </UiButton>
                        <UiButton
                          className="plugins-btn-sm"
                          busy={busyId === item.id}
                          onClick={() => void handleApproveOrRestore(item, "approve")}
                        >
                          批准上架
                        </UiButton>
                        <UiButton
                          variant="danger"
                          className="plugins-btn-sm"
                          disabled={busyId === item.id}
                          onClick={() => {
                            setConfirmReason("");
                            setConfirmError("");
                            setConfirmAction({ kind: "reject_catalog", item });
                          }}
                        >
                          驳回
                        </UiButton>
                      </div>
                    </article>
                  ))}
                </div>
              )}

              <h3 style={{ marginBottom: 12 }}>已上架与已下架目录治理</h3>
              <div className="plugins-review-list">
                {managedCatalogItems.map((item) => {
                  const canMutateItem =
                    payload.session.isPlatformAdmin || item.visibility === "tenant_private";
                  return (
                    <article key={item.id} className="plugins-review-card">
                      <div className="plugins-card-head">
                        <div>
                          <h4 style={{ margin: 0, fontSize: "1rem" }}>{item.name}</h4>
                          <span className="plugins-mono ui-field-hint">
                            {item.slug} · {item.endpoint}
                          </span>
                        </div>
                        <div className="plugins-conn-badges">
                          <span
                            className="plugins-badge"
                            data-tone={item.status === "published" ? "primary" : "danger"}
                          >
                            {item.status === "published" ? "已上架" : "已下架"}
                          </span>
                          <span className="plugins-badge">
                            {item.visibility === "platform_public" ? "平台公共" : "租户私有"}
                          </span>
                        </div>
                      </div>
                      <p style={{ margin: 0 }}>{item.summary}</p>
                      {item.reviewComment && (
                        <p className="ui-field-hint" style={{ margin: 0 }}>
                          治理备注：{item.reviewComment}
                        </p>
                      )}
                      <div className="ui-actions">
                        <UiButton
                          variant="secondary"
                          className="plugins-btn-sm"
                          onClick={() =>
                            setSchemaTarget({
                              title: item.name,
                              summary: item.summary,
                              endpoint: item.endpoint,
                              authType: item.authType,
                              tools: item.discoveredTools ?? [],
                              lastCheck: item.lastCheck,
                            })
                          }
                        >
                          查看工具
                        </UiButton>
                        {canMutateItem &&
                          (item.status === "published" ? (
                            <UiButton
                              variant="danger"
                              className="plugins-btn-sm"
                              disabled={busyId === item.id}
                              onClick={() => {
                                setConfirmReason("");
                                setConfirmError("");
                                setConfirmAction({ kind: "disable_catalog", item });
                              }}
                            >
                              一键下架
                            </UiButton>
                          ) : (
                            <UiButton
                              variant="secondary"
                              className="plugins-btn-sm"
                              busy={busyId === item.id}
                              onClick={() => void handleApproveOrRestore(item, "restore")}
                            >
                              恢复上架
                            </UiButton>
                          ))}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {/* Drawers */}
      <ConnectDrawer
        key={
          connectMode.kind === "closed"
            ? "connect:closed"
            : connectMode.kind === "catalog"
              ? `connect:catalog:${connectMode.item.id}`
              : connectMode.kind === "edit"
                ? `connect:edit:${connectMode.connection.id}:${connectMode.connection.revision}`
                : "connect:custom"
        }
        mode={connectMode}
        api={api}
        onClose={() => setConnectMode({ kind: "closed" })}
        onSaved={(msg) => {
          setConnectMode({ kind: "closed" });
          setBanner({ tone: "success", text: msg });
          void loadAll();
        }}
      />

      <SubmitDrawer
        key={
          submitMode.kind === "closed"
            ? "submit:closed"
            : submitMode.kind === "promote"
              ? `submit:promote:${submitMode.connection.id}:${submitMode.connection.revision}`
              : "submit:new"
        }
        mode={submitMode}
        api={api}
        isPlatformAdmin={payload.session.isPlatformAdmin}
        onClose={() => setSubmitMode({ kind: "closed" })}
        onSubmitted={(msg) => {
          setSubmitMode({ kind: "closed" });
          setBanner({ tone: "success", text: msg });
          void loadAll();
        }}
      />

      <ToolSchemaDrawer target={schemaTarget} onClose={() => setSchemaTarget(null)} />

      {/* Tool Search Simulator Drawer */}
      <Modal
        open={tsSimOpen}
        onClose={() => setTsSimOpen(false)}
        placement="right"
        wide
        title="Tool Search 延迟检索模拟器"
        description="基于当前已开启且落入延迟池的插件工具，本地执行 BM25 + 字符 bigram 或 select: 精确选择检索。"
        footer={
          <UiButton variant="secondary" onClick={() => setTsSimOpen(false)}>
            关闭
          </UiButton>
        }
      >
        <div className="plugins-drawer-stack">
          <div className="ui-field">
            <label htmlFor="plugins-ts-query">输入检索词或 select: 精确工具名</label>
            <div className="ui-actions" style={{ flexWrap: "nowrap" }}>
              <input
                id="plugins-ts-query"
                className="ui-input"
                value={tsQuery}
                placeholder="例如：大促 竞品 / 库存 补货 / select:get_promotion_schedule"
                onChange={(e) => setTsQuery(e.target.value)}
              />
              <UiButton onClick={() => setTsQuery((q) => q.trim())}>执行检索</UiButton>
            </div>
            <div className="ui-actions" style={{ marginTop: 4 }}>
              {["大促 竞品", "库存 缺口", "select:get_promotion_schedule"].map((preset) => (
                <UiButton
                  key={preset}
                  variant="secondary"
                  className="plugins-btn-sm"
                  onClick={() => setTsQuery(preset)}
                >
                  {preset}
                </UiButton>
              ))}
            </div>
          </div>

          {tsResult && (
            <div className="ui-panel" style={{ padding: 14 }}>
              <p style={{ margin: "0 0 10px", fontWeight: 600 }}>
                模式：{tsResult.mode} · 延迟池总数：{tsResult.deferredUniverseCount} 个 · 命中：
                {tsResult.hits.length} 个（耗时 {tsResult.elapsedMs} ms）
              </p>
              {tsResult.hits.length === 0 ? (
                <div className="ui-notice" data-tone="warning">
                  <div>
                    <p style={{ margin: 0 }}>
                      未匹配到工具（status=&quot;empty&quot;）。运行期将返回可用插件服务引导换词重试：
                    </p>
                    <p className="plugins-mono" style={{ margin: "4px 0 0" }}>
                      availableServers:{" "}
                      {tsResult.availableServers.length > 0
                        ? tsResult.availableServers.join("、")
                        : "（当前暂无已开启的延迟插件）"}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="plugins-tool-list">
                  {tsResult.hits.map((hit) => (
                    <div key={hit.runtimeName} className="plugins-tool-row">
                      <div style={{ minWidth: 0 }}>
                        <strong className="plugins-mono">
                          {hit.serverName}/{hit.toolName}
                        </strong>
                        <div className="ui-field-hint">
                          运行时绑定名：{hit.runtimeName} · 得分：{hit.score}
                        </div>
                        {hit.description && (
                          <div style={{ marginTop: 4, fontSize: "0.8125rem" }}>
                            {hit.description}
                          </div>
                        )}
                      </div>
                      <span className="plugins-badge" data-tone="primary">
                        尾部激活
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Confirmation Dialog (Focus defaults to Cancel per UI Style Guide) */}
      <Modal
        open={Boolean(confirmAction)}
        onClose={() => {
          if (!confirmBusy) setConfirmAction(null);
        }}
        placement="center"
        initialFocus={cancelBtnRef}
        busy={confirmBusy}
        title={
          confirmAction?.kind === "delete_conn"
            ? "删除个人插件连接"
            : confirmAction?.kind === "disable_catalog"
              ? "确认一键下架插件"
              : "驳回插件上架申请"
        }
        footer={
          <div className="ui-actions">
            <UiButton
              ref={cancelBtnRef}
              variant="secondary"
              disabled={confirmBusy}
              onClick={() => setConfirmAction(null)}
            >
              取消
            </UiButton>
            <UiButton
              variant="danger"
              busy={confirmBusy}
              onClick={() => void handleConfirmDialog()}
            >
              {confirmAction?.kind === "delete_conn"
                ? "确认删除"
                : confirmAction?.kind === "disable_catalog"
                  ? "确认下架"
                  : "确认驳回"}
            </UiButton>
          </div>
        }
      >
        <div className="plugins-drawer-stack">
          {confirmError && (
            <p className="ui-notice" data-tone="error" role="alert">
              {confirmError}
            </p>
          )}
          <p style={{ margin: 0 }}>
            {confirmAction?.kind === "delete_conn"
              ? `删除「${confirmAction.conn.name}」后，加密保存的个人凭据将一并移除，后续分析任务不再装载该连接。`
              : confirmAction?.kind === "disable_catalog"
                ? `下架「${confirmAction.item.name}」后，市场将停止展示且禁止新接入；已接入该条目的个人连接将在下次分析任务中自动停用。`
                : `驳回「${confirmAction?.item.name ?? ""}」后，条目将退回草稿状态供提交人修正重提。`}
          </p>
          {confirmAction?.kind !== "delete_conn" && (
            <div className="ui-field">
              <label htmlFor="plugins-confirm-reason">
                {confirmAction?.kind === "disable_catalog"
                  ? "下架原因（必填）"
                  : "驳回意见（可选）"}
              </label>
              <input
                id="plugins-confirm-reason"
                className="ui-input"
                maxLength={500}
                placeholder={
                  confirmAction?.kind === "disable_catalog"
                    ? "例如：上游服务维护中，暂时下架"
                    : "例如：请补充更清晰的工具参数描述后重提"
                }
                value={confirmReason}
                onChange={(e) => setConfirmReason(e.target.value)}
              />
            </div>
          )}
        </div>
      </Modal>
    </section>
  );
}
