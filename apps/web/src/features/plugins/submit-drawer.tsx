"use client";

import { useState } from "react";
import { ApiError } from "@/client/request-scope";
import { Modal } from "@/components/ui/dialog";
import { UiButton } from "@/components/ui/button";
import {
  slugifyPluginName,
  type PluginAuthType,
  type PluginCatalogItemView,
  type PluginConnectionView,
  type PluginVisibility,
  type PluginsApi,
} from "./api";

export type SubmitDrawerMode =
  { kind: "closed" } | { kind: "new" } | { kind: "promote"; connection: PluginConnectionView };

export function SubmitDrawer({
  mode,
  api,
  isPlatformAdmin,
  onClose,
  onSubmitted,
}: {
  mode: SubmitDrawerMode;
  api: PluginsApi;
  isPlatformAdmin: boolean;
  onClose: () => void;
  onSubmitted: (message: string) => void;
}) {
  const open = mode.kind !== "closed";
  const promoted = mode.kind === "promote" ? mode.connection : null;

  const [draft, setDraft] = useState<PluginCatalogItemView | null>(null);
  const [name, setName] = useState(() => (promoted ? promoted.name : ""));
  const [slug, setSlug] = useState(() => (promoted ? slugifyPluginName(promoted.name) : ""));
  const [slugTouched, setSlugTouched] = useState(() => Boolean(promoted));
  const [summary, setSummary] = useState(() => {
    if (!promoted) return "";
    const promotedTools = promoted.tools ?? [];
    return promotedTools.length > 0
      ? `提供 ${promotedTools
          .slice(0, 3)
          .map((t) => t.name)
          .join("、")} 等 ${promotedTools.length} 个远程 MCP 工具。`
      : `${promoted.name} 远程 Streamable HTTP MCP 插件。`;
  });
  const [endpoint, setEndpoint] = useState(() => (promoted ? promoted.endpoint : ""));
  const [visibility, setVisibility] = useState<PluginVisibility>("tenant_private");
  const [authType, setAuthType] = useState<PluginAuthType>(() =>
    promoted ? promoted.authType : "bearer",
  );
  const [testToken, setTestToken] = useState("");
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const checkPassed = Boolean(draft?.lastCheck?.passed);

  async function runQualityGate() {
    setError("");
    if (name.trim().length < 2) {
      setError("请填写至少 2 个字符的插件名称。");
      return;
    }
    const normalizedSlug = slug.trim();
    if (!/^[a-z][a-z0-9_]{2,39}$/.test(normalizedSlug)) {
      setError("短标识（slug）须以小写字母开头，仅含小写字母、数字或下划线（3–40 位）。");
      return;
    }
    if (summary.trim().length < 4) {
      setError("请填写至少 4 个字符的一句话简介。");
      return;
    }
    if (endpoint.trim().length < 8) {
      setError("请填写合法的 Streamable HTTP Endpoint。");
      return;
    }

    setChecking(true);
    try {
      let current = draft;
      if (!current) {
        current = await api.createCatalogDraft({
          slug: normalizedSlug,
          name: name.trim(),
          summary: summary.trim(),
          endpoint: endpoint.trim(),
          authType,
          visibility,
          ...(promoted ? { fromConnectionId: promoted.id } : {}),
        });
      } else {
        current = await api.updateCatalogDraft(current.id, {
          revision: current.revision,
          name: name.trim(),
          summary: summary.trim(),
          endpoint: endpoint.trim(),
          authType,
          visibility,
        });
      }
      // If promoted from an already passed connection and endpoint/auth unchanged, createCatalogDraft
      // may already carry lastCheck.passed; still run /check when user clicked the button or if needed.
      const checked = await api.checkCatalogDraft(current.id, testToken.trim() || undefined);
      setDraft(checked);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError(err.message || "插件状态已被更新，请刷新最新列表后重试。");
      } else {
        setError(err instanceof Error ? err.message : "机审质检请求失败，请重试。");
      }
    } finally {
      setChecking(false);
    }
  }

  async function handleSubmitReview() {
    if (!draft) return;
    setError("");
    setSubmitting(true);
    try {
      const submitted = await api.submitCatalogDraft(draft.id, draft.revision);
      setDraft(submitted);
      onSubmitted(`「${submitted.name}」已提交至上架审核队列。`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError("插件状态已被更新，请刷新最新列表后重试。");
      } else {
        setError(err instanceof Error ? err.message : "提交审核失败，请重试。");
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) return null;

  const check = draft?.lastCheck;
  const checkFindings = check?.findings ?? [];
  const failReason =
    check && !check.passed
      ? checkFindings
          .filter((f) => f.severity === "error")
          .map((f) => f.message)
          .join("；") || "自动化机审未通过"
      : "";

  return (
    <Modal
      open={open}
      onClose={onClose}
      placement="right"
      wide
      busy={checking || submitting}
      title={promoted ? "将自定义 MCP 提交上架" : "提交 Streamable HTTP MCP 上架市场"}
      description="统一执行 5 项确定性自动化机审质检（URL 安全基线、真实协议握手、Schema 体积与命名合法性、描述提示词注入特征扫描），通过后进入管理员审核队列。"
      footer={
        <div className="ui-actions">
          <UiButton variant="secondary" onClick={onClose} disabled={checking || submitting}>
            取消
          </UiButton>
          <UiButton
            onClick={() => void handleSubmitReview()}
            busy={submitting}
            disabled={!checkPassed || checking}
          >
            提交审核
          </UiButton>
        </div>
      }
    >
      <div className="plugins-drawer-stack">
        {promoted && (
          <div className="ui-notice" data-tone="success">
            <span>
              已从自定义连接「{promoted.name}」带入连接元数据；个人 Bearer Token
              严格隔离，不会随上架条目共享。
            </span>
          </div>
        )}

        {error && (
          <p className="ui-notice" data-tone="error" role="alert">
            {error}
          </p>
        )}

        <div className="plugins-grid-2">
          <div className="ui-field">
            <label htmlFor="plugin-submit-name">插件名称</label>
            <input
              id="plugin-submit-name"
              className="ui-input"
              maxLength={80}
              placeholder="例如：供应链补货预警 MCP"
              value={name}
              onChange={(e) => {
                const next = e.target.value;
                setName(next);
                if (!slugTouched && !draft) setSlug(slugifyPluginName(next));
              }}
            />
          </div>
          <div className="ui-field">
            <label htmlFor="plugin-submit-slug">短标识（slug）</label>
            <input
              id="plugin-submit-slug"
              className="ui-input plugins-mono"
              maxLength={40}
              readOnly={Boolean(draft)}
              placeholder="supply_replenish"
              value={slug}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value);
              }}
            />
          </div>
        </div>

        <div className="ui-field">
          <label htmlFor="plugin-submit-summary">一句话简介</label>
          <input
            id="plugin-submit-summary"
            className="ui-input"
            maxLength={300}
            placeholder="查询华东仓安全库存缺口与供应商交期预警"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </div>

        <div className="ui-field">
          <label htmlFor="plugin-submit-endpoint">Streamable HTTP Endpoint</label>
          <input
            id="plugin-submit-endpoint"
            className="ui-input plugins-mono"
            maxLength={2048}
            placeholder="http://127.0.0.1:8198/mcp 或 https://mcp.example.com/mcp"
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
          />
        </div>

        <div className="plugins-grid-2">
          <div className="ui-field">
            <label htmlFor="plugin-submit-vis">目标可见范围</label>
            <select
              id="plugin-submit-vis"
              className="ui-input"
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as PluginVisibility)}
            >
              <option value="tenant_private">租户私有（当前租户可见）</option>
              {isPlatformAdmin && <option value="platform_public">平台公共市场</option>}
            </select>
          </div>
          <div className="ui-field">
            <label htmlFor="plugin-submit-auth">接入认证方式</label>
            <select
              id="plugin-submit-auth"
              className="ui-input"
              value={authType}
              onChange={(e) => setAuthType(e.target.value as PluginAuthType)}
            >
              <option value="bearer">个人 Bearer Token</option>
              <option value="none">无认证</option>
            </select>
          </div>
        </div>

        {authType === "bearer" && (
          <div className="ui-field">
            <label htmlFor="plugin-submit-token">
              临时测试 Token（可选，仅用于本次握手，不入库）
            </label>
            <input
              id="plugin-submit-token"
              type="password"
              autoComplete="off"
              className="ui-input"
              placeholder="留空则在需要认证时标记待个人接入验密"
              value={testToken}
              onChange={(e) => setTestToken(e.target.value)}
            />
          </div>
        )}

        <div className="ui-actions">
          <UiButton
            variant="secondary"
            busy={checking}
            disabled={submitting}
            onClick={() => void runQualityGate()}
          >
            运行自动化机审质检（静态 + 握手）
          </UiButton>
        </div>

        {check && (
          <div className="ui-notice" data-tone={check.passed ? "success" : "error"} role="status">
            <div>
              <p style={{ margin: 0, fontWeight: 600 }}>
                {check.passed
                  ? `连通与机审质检通过，共发现 ${draft?.discoveredTools?.length ?? 0} 个可用工具（耗时 ${check.elapsedMs} ms）。`
                  : `未通过连接与自动化机审质检：${failReason}。请修正后重试。`}
              </p>
              {checkFindings.length > 0 && (
                <ul className="plugins-findings" style={{ marginTop: 6 }}>
                  {checkFindings.map((f, idx) => (
                    <li key={`${f.code}-${idx}`}>
                      [{f.severity}] {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
