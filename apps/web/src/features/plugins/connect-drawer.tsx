"use client";

import { useState } from "react";
import { ApiError } from "@/client/request-scope";
import { Modal } from "@/components/ui/dialog";
import { UiButton } from "@/components/ui/button";
import type {
  PluginAuthType,
  PluginCheckResult,
  PluginConnectionView,
  PluginLoadingMode,
  PluginMarketplaceItemView,
  PluginsApi,
} from "./api";

export type ConnectDrawerMode =
  | { kind: "closed" }
  | { kind: "custom" }
  | { kind: "catalog"; item: PluginMarketplaceItemView }
  | { kind: "edit"; connection: PluginConnectionView };

type EditableToolItem = {
  name: string;
  description: string;
  enabled: boolean;
  effect: "read_only" | "external_write" | "unknown";
  approval: "none" | "required";
};

export function ConnectDrawer({
  mode,
  api,
  onClose,
  onSaved,
}: {
  mode: ConnectDrawerMode;
  api: PluginsApi;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const open = mode.kind !== "closed";
  const isCatalog =
    mode.kind === "catalog" || (mode.kind === "edit" && mode.connection.source === "catalog");

  const [name, setName] = useState(() =>
    mode.kind === "catalog" ? mode.item.name : mode.kind === "edit" ? mode.connection.name : "",
  );
  const [endpoint, setEndpoint] = useState(() =>
    mode.kind === "catalog"
      ? mode.item.endpoint
      : mode.kind === "edit"
        ? mode.connection.endpoint
        : "",
  );
  const [authType, setAuthType] = useState<PluginAuthType>(() =>
    mode.kind === "catalog"
      ? mode.item.authType
      : mode.kind === "edit"
        ? mode.connection.authType
        : "none",
  );
  const [loadingMode, setLoadingMode] = useState<PluginLoadingMode>(() =>
    mode.kind === "edit" ? mode.connection.loadingMode : "deferred",
  );
  const [token, setToken] = useState("");
  const [tools, setTools] = useState<EditableToolItem[]>(() => {
    if (mode.kind === "catalog") {
      return (mode.item.discoveredTools ?? []).map((t) => ({
        name: t.name,
        description: t.description,
        enabled: true,
        effect: "read_only",
        approval: "none",
      }));
    }
    if (mode.kind === "edit") {
      return (mode.connection.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description,
        enabled: t.enabled,
        effect: t.effect,
        approval: t.approval,
      }));
    }
    return [];
  });
  const [probeCheck, setProbeCheck] = useState<PluginCheckResult | null>(() =>
    mode.kind === "edit" ? (mode.connection.lastCheck ?? null) : null,
  );
  const [syncWarning, setSyncWarning] = useState<string | null>(() =>
    mode.kind === "edit" ? (mode.connection.lastSyncWarning ?? null) : null,
  );
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function handleProbe() {
    setError("");
    if (!endpoint.trim()) {
      setError("请先填写 Streamable HTTP Endpoint。");
      return null;
    }
    setProbing(true);
    try {
      const res = await api.probeConnection({
        ...(mode.kind === "edit" ? { connectionId: mode.connection.id } : {}),
        endpoint: endpoint.trim(),
        authType,
        ...(token.trim() ? { token: token.trim() } : {}),
      });
      setProbeCheck(res.check);
      setSyncWarning(res.lastSyncWarning ?? null);
      if (res.tools.length > 0) {
        setTools((prev) => {
          const prevMap = new Map(prev.map((p) => [p.name, p]));
          return res.tools.map((t) => {
            const old = prevMap.get(t.name);
            return {
              name: t.name,
              description: t.description,
              enabled: old ? old.enabled : true,
              effect: old ? old.effect : "read_only",
              approval: old ? old.approval : "none",
            };
          });
        });
      }
      return res;
    } catch (err) {
      setError(err instanceof Error ? err.message : "连接探测失败，请检查地址与凭据。");
      return null;
    } finally {
      setProbing(false);
    }
  }

  async function handleSave(enableAfterSave: boolean) {
    setError("");
    if (!name.trim()) {
      setError("请填写连接名称。");
      return;
    }
    if (!isCatalog && !endpoint.trim()) {
      setError("请填写 Streamable HTTP Endpoint。");
      return;
    }
    if (
      mode.kind === "edit" &&
      mode.connection.hasToken &&
      endpoint.trim() !== mode.connection.endpoint &&
      authType === "bearer" &&
      !token.trim()
    ) {
      setError("修改已配置凭据的 Endpoint 时，请重新输入个人 Bearer Token 以防凭据外泄。");
      return;
    }

    // Run live probe first when enabling if no passing check exists for current form state
    let latestTools = tools;
    const endpointChanged = mode.kind === "edit" && endpoint.trim() !== mode.connection.endpoint;
    const authChanged = mode.kind === "edit" && authType !== mode.connection.authType;
    if (
      enableAfterSave &&
      (!probeCheck || !probeCheck.passed || endpointChanged || authChanged || Boolean(token.trim()))
    ) {
      const probed = await handleProbe();
      if (!probed) return;
      if (!probed.check.passed) {
        return;
      }
      if (probed.tools.length > 0 && latestTools.length === 0) {
        latestTools = probed.tools.map((t) => ({
          name: t.name,
          description: t.description,
          enabled: true,
          effect: "read_only",
          approval: "none",
        }));
      }
    }

    const enabledToolNames = latestTools.filter((t) => t.enabled).map((t) => t.name);
    const selectedTools: "all" | string[] =
      latestTools.length === 0 || enabledToolNames.length === latestTools.length
        ? "all"
        : enabledToolNames;
    const toolPolicies = latestTools.map((t) => ({
      name: t.name,
      effect: t.effect,
      approval: t.effect === "external_write" ? ("required" as const) : t.approval,
    }));

    setSaving(true);
    try {
      if (mode.kind === "edit") {
        const saved = await api.patchConnection(mode.connection.id, {
          revision: mode.connection.revision,
          name: name.trim(),
          ...(mode.connection.source === "custom" ? { endpoint: endpoint.trim(), authType } : {}),
          ...(token.trim() ? { token: token.trim() } : {}),
          loadingMode,
          enabled: enableAfterSave,
          selectedTools,
          toolPolicies,
        });
        onSaved(
          saved.enabled
            ? `已保存并开启「${saved.name}」（策略：${saved.loadingMode}）。`
            : `已保存「${saved.name}」（当前未开启自动装载）。`,
        );
      } else {
        const saved = await api.saveConnection({
          ...(mode.kind === "catalog" ? { catalogItemId: mode.item.id } : {}),
          name: name.trim(),
          endpoint: endpoint.trim(),
          authType,
          ...(token.trim() ? { token: token.trim() } : {}),
          loadingMode,
          enabled: enableAfterSave,
          selectedTools,
          toolPolicies,
        });
        onSaved(
          saved.enabled
            ? `已接入并开启「${saved.name}」，新分析任务将按 ${saved.loadingMode} 策略自动装载。`
            : `已保存「${saved.name}」（当前未开启自动装载）。`,
        );
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError(
          err.code === "alias_conflict"
            ? "当前工作区已存在同名个人连接，请更换连接名称。"
            : "插件状态已被更新，请刷新最新列表后重试。",
        );
      } else {
        setError(err instanceof Error ? err.message : "保存插件连接失败，请修正后重试。");
      }
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  const drawerTitle =
    mode.kind === "catalog"
      ? `接入市场插件 · ${mode.item.name}`
      : mode.kind === "edit"
        ? `编辑插件连接 · ${mode.connection.name}`
        : "自定义 Streamable HTTP MCP 接入";

  const probeFindings = probeCheck?.findings ?? [];
  const failReason =
    probeCheck && !probeCheck.passed
      ? probeFindings
          .filter((f) => f.severity === "error")
          .map((f) => f.message)
          .join("；") || "自动化机审质检未通过"
      : "";

  const tokenPlaceholder =
    mode.kind === "edit" && mode.connection.hasToken
      ? "已加密保存，留空保持当前凭据不变"
      : "输入个人访问令牌，服务端加密保存";

  return (
    <Modal
      open={open}
      onClose={onClose}
      placement="right"
      wide
      busy={probing || saving}
      title={drawerTitle}
      description="个人开启后自动纳入分析工具池；新建连接默认采用 deferred 策略按需通过 tool_search 动态发现，保护上下文窗口与 Prefix Cache。"
      footer={
        <div className="ui-actions">
          <UiButton variant="secondary" onClick={onClose} disabled={probing || saving}>
            取消
          </UiButton>
          <UiButton
            variant="secondary"
            busy={saving}
            disabled={probing}
            onClick={() => void handleSave(false)}
          >
            仅保存（暂不开启）
          </UiButton>
          <UiButton busy={saving} disabled={probing} onClick={() => void handleSave(true)}>
            保存并开启
          </UiButton>
        </div>
      }
    >
      <div className="plugins-drawer-stack">
        {syncWarning && (
          <p className="ui-notice" data-tone="warning" role="status">
            远端工具清单已变更，请点击编辑重新探测并复核机审。（{syncWarning}）
          </p>
        )}

        {error && (
          <p className="ui-notice" data-tone="error" role="alert">
            {error}
          </p>
        )}

        <div className="ui-field">
          <label htmlFor="plugin-conn-name">连接名称</label>
          <input
            id="plugin-conn-name"
            className="ui-input"
            maxLength={80}
            placeholder="例如：公司内部大促与竞品 MCP"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="ui-field">
          <label htmlFor="plugin-conn-endpoint">Streamable HTTP Endpoint</label>
          <input
            id="plugin-conn-endpoint"
            className="ui-input plugins-mono"
            maxLength={2048}
            readOnly={isCatalog}
            placeholder="https://mcp.example.com/mcp 或 http://127.0.0.1:8198/mcp"
            value={endpoint}
            onChange={(e) => {
              setEndpoint(e.target.value);
              setProbeCheck(null);
            }}
          />
          <span className="ui-field-hint">
            支持标准云端 HTTPS 与公司内部 Streamable HTTP MCP；云元数据地址（169.254.169.254）与 3xx
            重定向自动拦截。
          </span>
        </div>

        <div className="plugins-grid-2">
          <div className="ui-field">
            <label htmlFor="plugin-conn-auth">认证方式</label>
            <select
              id="plugin-conn-auth"
              className="ui-input"
              disabled={isCatalog}
              value={authType}
              onChange={(e) => {
                setAuthType(e.target.value as PluginAuthType);
                setProbeCheck(null);
              }}
            >
              <option value="bearer">Bearer Token（个人凭据）</option>
              <option value="none">无认证</option>
            </select>
          </div>

          <div className="ui-field">
            <label htmlFor="plugin-conn-loading">加载策略（Tool Search）</label>
            <select
              id="plugin-conn-loading"
              className="ui-input"
              value={loadingMode}
              onChange={(e) => setLoadingMode(e.target.value as PluginLoadingMode)}
            >
              <option value="deferred">延迟按需搜索（deferred，默认）</option>
              <option value="always_load">始终常驻（always_load）</option>
              <option value="auto">自动阈值（auto，超 6 工具按需搜索）</option>
            </select>
          </div>
        </div>

        {authType === "bearer" && (
          <div className="ui-field">
            <label htmlFor="plugin-conn-token">个人 Bearer Token（只写不回显）</label>
            <input
              id="plugin-conn-token"
              type="password"
              autoComplete="new-password"
              className="ui-input"
              placeholder={tokenPlaceholder}
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                setProbeCheck(null);
              }}
            />
            <span className="ui-field-hint">
              每个成员独立维护自己的加密凭据，其他成员与管理员均不可见。
            </span>
          </div>
        )}

        <div className="ui-actions">
          <UiButton
            variant="secondary"
            busy={probing}
            disabled={saving}
            onClick={() => void handleProbe()}
          >
            测试连通并拉取工具
          </UiButton>
        </div>

        {probeCheck && (
          <div
            className="ui-notice"
            data-tone={probeCheck.passed ? "success" : "error"}
            role="status"
          >
            <div>
              <p style={{ margin: 0, fontWeight: 600 }}>
                {probeCheck.passed
                  ? `连通与机审质检通过，共发现 ${tools.length} 个可用工具（耗时 ${probeCheck.elapsedMs} ms）。`
                  : `未通过连接与自动化机审质检：${failReason}。请修正后重试。`}
              </p>
              {probeFindings.length > 0 && (
                <ul className="plugins-findings" style={{ marginTop: 6 }}>
                  {probeFindings.map((f, idx) => (
                    <li key={`${f.code}-${idx}`}>
                      [{f.severity}] {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {tools.length > 0 && (
          <div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                marginBottom: 8,
              }}
            >
              <strong style={{ fontSize: "0.875rem" }}>
                已发现工具（已选 {tools.filter((t) => t.enabled).length} / {tools.length}）
              </strong>
              <span className="ui-field-hint">写操作工具建议开启人工确认</span>
            </div>
            <div className="plugins-tool-list">
              {tools.map((tool, index) => (
                <div key={tool.name} className="plugins-tool-row">
                  <label className="plugins-tool-check">
                    <input
                      type="checkbox"
                      checked={tool.enabled}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setTools((prev) =>
                          prev.map((item, i) =>
                            i === index ? { ...item, enabled: checked } : item,
                          ),
                        );
                      }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div className="plugins-mono" style={{ fontWeight: 600 }}>
                        {tool.name}
                      </div>
                      {tool.description && (
                        <div className="ui-field-hint" style={{ marginTop: 2 }}>
                          {tool.description}
                        </div>
                      )}
                    </div>
                  </label>
                  <select
                    aria-label={`${tool.name} 副作用与确认策略`}
                    className="ui-input plugins-mode-select"
                    value={tool.effect === "external_write" ? "external_write" : "read_only"}
                    onChange={(e) => {
                      const effect = e.target.value as "read_only" | "external_write";
                      setTools((prev) =>
                        prev.map((item, i) =>
                          i === index
                            ? {
                                ...item,
                                effect,
                                approval: effect === "external_write" ? "required" : "none",
                              }
                            : item,
                        ),
                      );
                    }}
                  >
                    <option value="read_only">只读查询（免确认）</option>
                    <option value="external_write">外部写操作（需人工确认）</option>
                  </select>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
