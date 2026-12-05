"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type { PagePayload } from "@/contracts/page";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { Modal } from "@/components/ui/dialog";
import { UiCodeBlock } from "@/components/ui/code-block";
import { UiPageHeading } from "@/components/ui/page-heading";
import type { GatewayAlertItem } from "@/features/security/alerts-page";

type LifecycleState = "draft" | "staging" | "published" | "deprecated" | "quarantined" | "retired";

type RiskTier = "L1_read_only" | "L2_governed_auto" | "L3_hitl_write" | "L4_blocked";

type ServerItem = {
  id: string;
  slug: string;
  name: string;
  summary: string;
  scopeLevel: "platform_public" | "tenant_shared" | "workspace_shared";
  sourceKind: "builtin_data" | "custom_remote";
  endpoint: string;
  authType: "none" | "bearer" | "hmac_obo";
  credentialHint: string | null;
  lifecycleState: LifecycleState;
  workspaceEnabled?: boolean;
  workspaceLoadingMode?: "always_load" | "deferred" | "auto";
};

type ToolItem = {
  id: string;
  serverId: string;
  serverSlug: string;
  serverName: string;
  remoteName: string;
  namespacedName: string;
  description: string;
  domainTags: string[];
  uiResourceUri: string | null;
  riskTier: RiskTier;
  effectiveRiskTier: RiskTier;
  lifecycleState: LifecycleState;
  replacementTool: string | null;
  approvedSchemaHash: string;
  approvedSnapshot: Record<string, unknown>;
  driftedSchemaHash: string | null;
  driftedSnapshot: Record<string, unknown> | null;
  staticQualityScore: number;
  poisoningFindings: Array<{ code: string; severity: string; detail: string }>;
  qualityGrade: string;
  effectivePolicy: {
    allowedRoles: string[];
    requiredScopes: string[];
    enforceCallerTenant: boolean;
    fieldRules: Record<
      string,
      { in?: Array<string | number>; maxAbs?: number; min?: number; max?: number }
    >;
  };
  runtime: {
    calls: number;
    successRate: number;
    argValidRate: number;
    p95Ms: number;
    qualityGrade: string;
  };
};

type TokenItem = {
  id: string;
  name: string;
  tokenPrefix: string;
  workspaceId: string;
  boundUserId: string;
  actorDisplayName: string;
  roles: string[];
  scopes: string[];
  clientKind: "compass_workspace" | "external_ide" | "collab_bot";
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
};

type ProbedToolCandidate = {
  descriptor: {
    name: string;
    description?: string;
    inputSchema: Record<string, unknown>;
    outputSchema?: Record<string, unknown> | null;
    annotations?: Record<string, unknown> | null;
  };
  selected: boolean;
  riskTier: RiskTier;
  domainTagsText: string;
  quality: {
    schemaHash: string;
    score: number;
    qualityGrade: string;
    findings: Array<{ code: string; severity: string; detail: string }>;
  };
};

type TabKey = "egress" | "servers" | "search" | "policies" | "lifecycle";

const LIFECYCLE_LABELS: Record<LifecycleState, string> = {
  draft: "草稿 (draft)",
  staging: "联调评测 (staging)",
  published: "已发布 (published)",
  deprecated: "已弃用 (deprecated)",
  quarantined: "异常隔离 (quarantined)",
  retired: "已下线 (retired)",
};

const RISK_LABELS: Record<RiskTier, string> = {
  L1_read_only: "L1 只读直通",
  L2_governed_auto: "L2 策略放行",
  L3_hitl_write: "L3 人工审批",
  L4_blocked: "L4 严禁调用",
};

export function McpGatewayPage({
  payload,
  scope,
}: {
  payload: PagePayload;
  scope: { tenantId: string; workspaceId: string };
}) {
  const api = useDocumentSession();
  const { session, pageData } = payload;

  const initialTab = useMemo<TabKey>(() => {
    const t = new URL(payload.viewKey, "https://compass.local").searchParams.get("tab");
    if (t && ["egress", "servers", "search", "policies", "lifecycle"].includes(t)) {
      return t as TabKey;
    }
    return "egress";
  }, [payload.viewKey]);

  const [activeTab, setActiveTab] = useState<TabKey>(initialTab);
  const [endpointUrl, setEndpointUrl] = useState("http://127.0.0.1:8105/mcp");
  const [oauthMetadataUrl, setOauthMetadataUrl] = useState(
    "http://127.0.0.1:8105/.well-known/oauth-protected-resource",
  );
  const [servers, setServers] = useState<ServerItem[]>([]);
  const [tools, setTools] = useState<ToolItem[]>([]);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [alerts, setAlerts] = useState<GatewayAlertItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Tab 1: Token Drawer & Revoke Confirmation
  const [tokenDrawerOpen, setTokenDrawerOpen] = useState(false);
  const [tokName, setTokName] = useState("Claude Code · 华东只读分析令牌");
  const [tokClientKind, setTokClientKind] = useState<
    "compass_workspace" | "external_ide" | "collab_bot"
  >("external_ide");
  const [tokWorkspaceId, setTokWorkspaceId] = useState(scope.workspaceId);
  const [tokUserId, setTokUserId] = useState(session.user.id);
  const [tokRole, setTokRole] = useState("analyst");
  const [tokScopes, setTokScopes] = useState("data:read,dashboard:read");
  const [issuedRawToken, setIssuedRawToken] = useState<string | null>(null);
  const [submittingToken, setSubmittingToken] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<TokenItem | null>(null);
  const revokeCancelRef = useRef<HTMLButtonElement>(null);

  // Tab 2: 5-Step Server Registration Drawer
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [regSlug, setRegSlug] = useState("finance-reconcile-mcp");
  const [regName, setRegName] = useState("财务结算对账 MCP 服务");
  const [regSummary, setRegSummary] = useState("面向财务结算差异核对的只读诊断扩展服务。");
  const [regScopeLevel, setRegScopeLevel] = useState<"tenant_shared" | "workspace_shared">(
    "tenant_shared",
  );
  const [regEndpoint, setRegEndpoint] = useState(
    "http://127.0.0.1:8105/internal/upstreams/custom-demo/mcp",
  );
  const [regAuthType, setRegAuthType] = useState<"none" | "bearer" | "hmac_obo">("bearer");
  const [regSecret, setRegSecret] = useState("");
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState("");
  const [probedTools, setProbedTools] = useState<ProbedToolCandidate[]>([]);
  const [regTargetState, setRegTargetState] = useState<"draft" | "staging" | "published">(
    "staging",
  );
  const [registering, setRegistering] = useState(false);

  // Tab 3: Search Dry-Run
  const [dryRole, setDryRole] = useState("analyst");
  const [dryQuery, setDryQuery] = useState("华东大区渠道毛利率异常下钻探索");
  const [dryTag, setDryTag] = useState("");
  const [dryRunning, setDryRunning] = useState(false);
  const [dryResult, setDryResult] = useState<{
    hits: Array<{
      namespacedName: string;
      remoteName: string;
      serverSlug: string;
      riskTier: RiskTier;
      uiResourceUri: string | null;
      score: number;
      description: string;
    }>;
    dropped: Array<{
      namespacedName: string;
      remoteName: string;
      serverSlug: string;
      reasonCode: string;
      reasonText: string;
    }>;
  } | null>(null);

  // Tab 4: Policy Editor Drawer
  const [editingPolicyTool, setEditingPolicyTool] = useState<ToolItem | null>(null);
  const [polRoles, setPolRoles] = useState<string[]>([]);
  const [polRiskOverride, setPolRiskOverride] = useState<string>("");
  const [polAbacJson, setPolAbacJson] = useState("{}");
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Tab 5: Lifecycle Modal & Rug Pull Diff Drawer
  const [lifecycleModal, setLifecycleModal] = useState<{
    tool: ToolItem;
    targetState: LifecycleState;
  } | null>(null);
  const [lifecycleReason, setLifecycleReason] = useState("");
  const [replacementTool, setReplacementTool] = useState("");
  const [savingLifecycle, setSavingLifecycle] = useState(false);
  const lifecycleCancelRef = useRef<HTMLButtonElement>(null);
  const [diffReviewTool, setDiffReviewTool] = useState<ToolItem | null>(null);
  const [simulatingDrift, setSimulatingDrift] = useState(false);

  const scopeQs = useMemo(
    () => new URLSearchParams({ tenantId: scope.tenantId, workspaceId: scope.workspaceId }),
    [scope.tenantId, scope.workspaceId],
  );

  const fetchCatalogData = useCallback(
    () =>
      api.request<{
        endpointUrl: string;
        oauthMetadataUrl: string;
        servers: ServerItem[];
        tools: ToolItem[];
        tokens: TokenItem[];
        alerts: GatewayAlertItem[];
      }>(`mcp-gateway/console/catalog?${scopeQs}`, "GET"),
    [api, scopeQs],
  );

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetchCatalogData();
      setEndpointUrl(res.endpointUrl);
      setOauthMetadataUrl(res.oauthMetadataUrl);
      setRegEndpoint((prev) =>
        prev === "http://127.0.0.1:8105/internal/upstreams/custom-demo/mcp"
          ? `${res.endpointUrl.replace(/\/mcp$/, "")}/internal/upstreams/custom-demo/mcp`
          : prev,
      );
      setServers(res.servers);
      setTools(res.tools);
      setTokens(res.tokens);
      setAlerts(res.alerts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载 MCP 工具网关目录失败。");
    } finally {
      setLoading(false);
    }
  }, [fetchCatalogData]);

  useEffect(() => {
    let active = true;
    fetchCatalogData()
      .then((res) => {
        if (!active) return;
        setEndpointUrl(res.endpointUrl);
        setOauthMetadataUrl(res.oauthMetadataUrl);
        setRegEndpoint((prev) =>
          prev === "http://127.0.0.1:8105/internal/upstreams/custom-demo/mcp"
            ? `${res.endpointUrl.replace(/\/mcp$/, "")}/internal/upstreams/custom-demo/mcp`
            : prev,
        );
        setServers(res.servers);
        setTools(res.tools);
        setTokens(res.tokens);
        setAlerts(res.alerts);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "加载 MCP 工具网关目录失败。");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchCatalogData]);

  const openAlerts = useMemo(() => alerts.filter((a) => a.status === "open"), [alerts]);

  const members = pageData.members?.items ?? [];
  const workspaces = pageData.workspaces?.items ?? (session.workspace ? [session.workspace] : []);

  async function issueToken() {
    if (submittingToken) return;
    setSubmittingToken(true);
    setError("");
    try {
      const matchedMember = members.find((m) => m.userId === tokUserId);
      const displayName = matchedMember?.displayName ?? session.user.displayName;
      const scopes = tokScopes
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.request<{
        id: string;
        rawToken: string;
        tokenPrefix: string;
      }>(`mcp-gateway/console/tokens?${scopeQs}`, "POST", {
        name: tokName.trim(),
        workspaceId: tokWorkspaceId,
        boundUserId: tokUserId,
        actorDisplayName: displayName,
        roles: [tokRole],
        scopes: scopes.length ? scopes : ["*"],
        clientKind: tokClientKind,
        ttlDays: 30,
      });
      setIssuedRawToken(res.rawToken);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "签发受控令牌失败。");
    } finally {
      setSubmittingToken(false);
    }
  }

  async function confirmRevokeToken() {
    if (!revokeTarget) return;
    setError("");
    try {
      await api.request(`mcp-gateway/console/tokens/${revokeTarget.id}?${scopeQs}`, "DELETE", {});
      setNotice(`已吊销网关令牌 ${revokeTarget.tokenPrefix}…`);
      setRevokeTarget(null);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "吊销令牌失败。");
    }
  }

  async function toggleWorkspaceBinding(
    server: ServerItem,
    enabled: boolean,
    loadingMode?: "always_load" | "deferred" | "auto",
  ) {
    setError("");
    try {
      await api.request(`mcp-gateway/console/bindings?${scopeQs}`, "PATCH", {
        serverId: server.id,
        enabled,
        loadingMode: loadingMode ?? server.workspaceLoadingMode ?? "auto",
      });
      setNotice(`已更新工作区对「${server.name}」的装载绑定配置。`);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新工作区绑定失败。");
    }
  }

  async function runProbe() {
    setProbing(true);
    setProbeError("");
    setProbedTools([]);
    try {
      const res = await api.request<{
        ok: boolean;
        message?: string;
        tools?: Array<{
          descriptor: ProbedToolCandidate["descriptor"];
          quality: ProbedToolCandidate["quality"];
        }>;
      }>(`mcp-gateway/console/servers/probe?${scopeQs}`, "POST", {
        endpoint: regEndpoint.trim(),
        authType: regAuthType,
        ...(regSecret ? { secret: regSecret } : {}),
      });
      const list = (res.tools ?? []).map((item) => {
        const ro = Boolean(
          (item.descriptor.annotations as { readOnlyHint?: boolean } | undefined)?.readOnlyHint,
        );
        return {
          descriptor: item.descriptor,
          quality: item.quality,
          selected: item.quality.qualityGrade !== "blocked",
          riskTier: (ro ? "L1_read_only" : "L3_hitl_write") as RiskTier,
          domainTagsText: "custom,enterprise",
        };
      });
      setProbedTools(list);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "端点探测被拒绝";
      setProbeError(
        detail.startsWith("无法完成 MCP 协议握手")
          ? detail
          : `无法完成 MCP 协议握手或端点未在允许白名单内：${detail}。请核对地址、凭据与白名单配置后重试。`,
      );
    } finally {
      setProbing(false);
    }
  }

  async function finishServerRegistration() {
    const chosen = probedTools.filter((t) => t.selected);
    if (!chosen.length) {
      setProbeError("请至少勾选 1 个通过探测的工具。");
      return;
    }
    setRegistering(true);
    setProbeError("");
    try {
      await api.request(`mcp-gateway/console/servers?${scopeQs}`, "POST", {
        slug: regSlug.trim(),
        name: regName.trim(),
        summary: regSummary.trim(),
        scopeLevel: regScopeLevel,
        endpoint: regEndpoint.trim(),
        authType: regAuthType,
        ...(regSecret ? { secret: regSecret } : {}),
        lifecycleState: regTargetState,
        inlineTools: chosen.map((c) => ({
          descriptor: c.descriptor,
          riskTier: c.riskTier,
          domainTags: c.domainTagsText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        })),
      });
      setWizardOpen(false);
      setRegSecret("");
      setNotice(`已完成「${regName}」注册与契约指纹锁定（${chosen.length} 个工具）。`);
      await loadCatalog();
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : "保存上游服务失败。");
    } finally {
      setRegistering(false);
    }
  }

  async function executeDryRun() {
    if (!dryQuery.trim() || dryRunning) return;
    setDryRunning(true);
    setError("");
    try {
      const res = await api.request<NonNullable<typeof dryResult>>(
        `mcp-gateway/console/search-dry-run?${scopeQs}`,
        "POST",
        {
          role: dryRole,
          workspaceId: scope.workspaceId,
          query: dryQuery.trim(),
          domainTags: dryTag
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
          topK: 8,
        },
      );
      setDryResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "检索试跑失败。");
    } finally {
      setDryRunning(false);
    }
  }

  function openPolicyDrawer(tool: ToolItem) {
    setEditingPolicyTool(tool);
    setPolRoles([...tool.effectivePolicy.allowedRoles]);
    setPolRiskOverride(tool.effectiveRiskTier === tool.riskTier ? "" : tool.effectiveRiskTier);
    setPolAbacJson(
      JSON.stringify(
        {
          enforceCallerTenant: tool.effectivePolicy.enforceCallerTenant,
          fieldRules: tool.effectivePolicy.fieldRules ?? {},
        },
        null,
        2,
      ),
    );
  }

  async function savePolicy() {
    if (!editingPolicyTool || savingPolicy) return;
    setSavingPolicy(true);
    setError("");
    try {
      const parsedAbac = JSON.parse(polAbacJson) as Record<string, unknown>;
      await api.request(`mcp-gateway/console/policies?${scopeQs}`, "PUT", {
        serverId: editingPolicyTool.serverId,
        remoteName: editingPolicyTool.remoteName,
        allowedRoles: polRoles.length ? polRoles : ["admin"],
        riskTierOverride: (polRiskOverride || null) as RiskTier | null,
        abacRules: parsedAbac,
      });
      setNotice(`已保存工具 ${editingPolicyTool.remoteName} 的 RBAC / ABAC 策略并立即生效。`);
      setEditingPolicyTool(null);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存策略失败，请检查 ABAC JSON 格式。");
    } finally {
      setSavingPolicy(false);
    }
  }

  async function confirmLifecycleChange() {
    if (!lifecycleModal || savingLifecycle) return;
    setSavingLifecycle(true);
    setError("");
    try {
      await api.request(
        `mcp-gateway/console/tools/${lifecycleModal.tool.id}/lifecycle?${scopeQs}`,
        "POST",
        {
          targetState: lifecycleModal.targetState,
          reason: lifecycleReason.trim() || `控制台切换至 ${lifecycleModal.targetState}`,
          ...(replacementTool.trim() ? { replacementTool: replacementTool.trim() } : {}),
        },
      );
      setNotice(
        `工具 ${lifecycleModal.tool.remoteName} 已流转至 ${LIFECYCLE_LABELS[lifecycleModal.targetState]}。`,
      );
      setLifecycleModal(null);
      setLifecycleReason("");
      setReplacementTool("");
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "生命周期状态变更失败。");
    } finally {
      setSavingLifecycle(false);
    }
  }

  async function resolveDriftReview(action: "restore_locked" | "resign_publish" | "retire") {
    if (!diffReviewTool || savingLifecycle) return;
    setSavingLifecycle(true);
    setError("");
    try {
      if (action === "restore_locked") {
        await api
          .request(`mcp-gateway/console/redteam?${scopeQs}`, "POST", {
            schemaDriftPoisoned: false,
            resetBreaker: true,
          })
          .catch(() => {});
        await api.request(
          `mcp-gateway/console/tools/${diffReviewTool.id}/lifecycle?${scopeQs}`,
          "POST",
          {
            targetState: "published",
            resignDriftedSchema: false,
            reason: "复审确认远端回退至原锁定契约，解除隔离恢复发布",
          },
        );
        setNotice(`已恢复 ${diffReviewTool.remoteName} 原锁定契约并解除隔离。`);
      } else if (action === "resign_publish") {
        await api.request(
          `mcp-gateway/console/tools/${diffReviewTool.id}/lifecycle?${scopeQs}`,
          "POST",
          {
            targetState: "published",
            resignDriftedSchema: true,
            reason: "管理员复审通过并重签新契约指纹",
          },
        );
        setNotice(`已重签 ${diffReviewTool.remoteName} 新契约指纹并恢复发布。`);
      } else {
        await api.request(
          `mcp-gateway/console/tools/${diffReviewTool.id}/lifecycle?${scopeQs}`,
          "POST",
          {
            targetState: "retired",
            reason: "复审判定契约风险，永久下线停用",
          },
        );
        setNotice(`已将异常漂移工具 ${diffReviewTool.remoteName} 永久下线。`);
      }
      setDiffReviewTool(null);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "执行契约复审动作失败。");
    } finally {
      setSavingLifecycle(false);
    }
  }

  async function triggerRugPullDrill() {
    if (simulatingDrift) return;
    setSimulatingDrift(true);
    setError("");
    try {
      await api.request(`mcp-gateway/console/redteam?${scopeQs}`, "POST", {
        schemaDriftPoisoned: true,
      });
      // Trigger a dry-run / call probe through app-bridge so live fingerprint guard trips immediately
      await api
        .request("mcp-gateway/app-bridge", "POST", {
          tenantId: scope.tenantId,
          workspaceId: scope.workspaceId,
          serverSlug: "omni-marketing-ops-mcp",
          toolName: "get_campaign_performance",
          arguments: { region: "east" },
        })
        .catch(() => {});
      setNotice("已触发远端契约静默篡改演练，网关指纹锁已自动熔断隔离并生成 CP-05 预警。");
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "演练开关未启用或触发失败。");
    } finally {
      setSimulatingDrift(false);
    }
  }

  const clientSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            "compass-enterprise-gateway": {
              type: "streamable-http",
              url: endpointUrl,
              headers: {
                Authorization: "Bearer cgw_live_ide_<请替换为已签发的受控访问令牌>",
              },
            },
          },
        },
        null,
        2,
      ),
    [endpointUrl],
  );

  return (
    <div className="mcp-gateway-stack">
      <section className="panel">
        <UiPageHeading title="MCP 工具网关">
          <div className="mcp-inline-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => void loadCatalog()}
              disabled={loading}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {loading ? "正在同步…" : "刷新目录"}
            </button>
            <button
              type="button"
              onClick={() => {
                setWizardStep(1);
                setProbeError("");
                setProbedTools([]);
                setWizardOpen(true);
              }}
            >
              <Plus size={15} aria-hidden="true" />
              注册上游 MCP 服务
            </button>
          </div>
        </UiPageHeading>
        <p className="muted">
          企业统一 MCP 工具治理出口：集中纳管上游 MCP Server 凭据托管、动态工具检索、全局 RBAC /
          参数级 ABAC、L3 持久人工审批、Schema 指纹防投毒与六态生命周期。
        </p>

        <div className="card-grid" style={{ marginTop: "16px" }}>
          <div className="panel metric">
            <p>已纳管 MCP Server</p>
            <strong>{servers.length}</strong>
          </div>
          <div className="panel metric">
            <p>已发布生产工具</p>
            <strong>{tools.filter((t) => t.lifecycleState === "published").length}</strong>
          </div>
          <div className="panel metric">
            <p>有效受控访问令牌</p>
            <strong>{tokens.filter((t) => !t.revokedAt).length}</strong>
          </div>
          <div className="panel metric">
            <p>隔离熔断 / 待复审预警</p>
            <strong
              style={{
                color: openAlerts.length > 0 ? "var(--danger, #a34236)" : undefined,
              }}
            >
              {openAlerts.length}
            </strong>
          </div>
        </div>
      </section>

      {openAlerts.length > 0 && (
        <section className="mcp-banner-alert" role="alert">
          <div>
            <strong>
              <ShieldAlert size={16} aria-hidden="true" /> 实时安全熔断告警 ({openAlerts.length})
            </strong>
            <p>{openAlerts[0].message}</p>
          </div>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setActiveTab("lifecycle");
              const drifted = tools.find((t) => t.lifecycleState === "quarantined");
              if (drifted) setDiffReviewTool(drifted);
            }}
          >
            审阅契约差异并处置
          </button>
        </section>
      )}

      {notice && (
        <p role="status" className="mcp-notice-bar">
          <CheckCircle2 size={16} aria-hidden="true" /> {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      <nav className="mcp-tabs" aria-label="MCP 工具网关治理分栏">
        <button
          type="button"
          className={activeTab === "egress" ? "active" : "secondary"}
          onClick={() => setActiveTab("egress")}
        >
          <KeyRound size={15} aria-hidden="true" />
          出口与访问令牌
        </button>
        <button
          type="button"
          className={activeTab === "servers" ? "active" : "secondary"}
          onClick={() => setActiveTab("servers")}
        >
          <Layers size={15} aria-hidden="true" />
          上游服务与工作区绑定 ({servers.length})
        </button>
        <button
          type="button"
          className={activeTab === "search" ? "active" : "secondary"}
          onClick={() => setActiveTab("search")}
        >
          <Search size={15} aria-hidden="true" />
          动态工具检索试跑台
        </button>
        <button
          type="button"
          className={activeTab === "policies" ? "active" : "secondary"}
          onClick={() => setActiveTab("policies")}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
          RBAC / 参数级 ABAC 策略
        </button>
        <button
          type="button"
          className={activeTab === "lifecycle" ? "active" : "secondary"}
          onClick={() => setActiveTab("lifecycle")}
        >
          <Sparkles size={15} aria-hidden="true" />
          质量评估与六态生命周期
        </button>
      </nav>

      {/* TAB 1: Egress & Controlled Access Tokens */}
      {activeTab === "egress" && (
        <div className="mcp-gateway-stack">
          <section className="panel">
            <h2>统一 Streamable HTTP 出口与跨 Agent 接入配置</h2>
            <dl className="details" style={{ marginBottom: "16px" }}>
              <dt>统一 MCP 协议出口</dt>
              <dd className="mono">{endpointUrl}</dd>
              <dt>OAuth 2.1 受保护资源元数据</dt>
              <dd className="mono">{oauthMetadataUrl}</dd>
              <dt>协商协议版本</dt>
              <dd className="mono">2025-06-18 (兼容 2025-03-26 / 2025-11-25)</dd>
            </dl>
            <UiCodeBlock
              title="外部 Agent / IDE (Claude Code / Cursor / Codex) 标准接入配置"
              language="json"
              code={clientSnippet}
            />
          </section>

          <section className="panel">
            <div className="mcp-section-bar">
              <div>
                <h2>受控网关访问令牌</h2>
                <p className="muted">
                  每枚令牌绑定租户、工作区、操作主体与最小权限 Scope，数据库仅存储 SHA-256
                  摘要，吊销立即生效。
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIssuedRawToken(null);
                  setTokenDrawerOpen(true);
                }}
              >
                签发受控令牌
              </button>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>名称 / 客户端类型</th>
                    <th>掩码前缀</th>
                    <th>绑定成员 / 角色</th>
                    <th>Scopes</th>
                    <th>到期时间</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {tokens.map((tok) => (
                    <tr key={tok.id}>
                      <td>
                        <strong>{tok.name}</strong>
                        <small className="muted" style={{ display: "block" }}>
                          {tok.clientKind}
                        </small>
                      </td>
                      <td className="mono">{tok.tokenPrefix}</td>
                      <td>
                        {tok.actorDisplayName} ({tok.roles.join(", ")})
                      </td>
                      <td className="mono">{tok.scopes.join(", ")}</td>
                      <td>{new Date(tok.expiresAt).toLocaleDateString("zh-CN")}</td>
                      <td>
                        <span className={`status ${tok.revokedAt ? "status-muted" : ""}`}>
                          {tok.revokedAt ? "已吊销" : "有效"}
                        </span>
                      </td>
                      <td>
                        {!tok.revokedAt ? (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setRevokeTarget(tok)}
                          >
                            吊销
                          </button>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {tokens.length === 0 && (
              <p className="muted">
                尚未签发外部接入令牌；Compass 内部对话自动使用短期签名的 OBO 令牌。
              </p>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: Upstream Servers & Workspace Bindings */}
      {activeTab === "servers" && (
        <section className="panel">
          <div className="mcp-section-bar">
            <div>
              <h2>上游 MCP Server 目录与当前工作区装载绑定</h2>
              <p className="muted">
                默认预置 3 个数据场景 MCP Server（10 个受治理工具，含 2 个内嵌 MCP App
                视图资源），支持按工作区独立启停与调整装载模式。
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setWizardStep(1);
                setProbeError("");
                setProbedTools([]);
                setWizardOpen(true);
              }}
            >
              五步向导注册新服务
            </button>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>服务名称 / Slug</th>
                  <th>来源 / 共享范围</th>
                  <th>托管凭据</th>
                  <th>生命周期</th>
                  <th>当前工作区启用</th>
                  <th>上下文装载策略</th>
                </tr>
              </thead>
              <tbody>
                {servers.map((srv) => {
                  const enabled = srv.workspaceEnabled !== false;
                  return (
                    <tr key={srv.id}>
                      <td>
                        <strong>{srv.name}</strong>
                        <div className="mono muted">{srv.slug}</div>
                        <small className="muted">{srv.summary}</small>
                      </td>
                      <td>
                        <div>
                          {srv.sourceKind === "builtin_data" ? "预置数据场景" : "自定义远端"}
                        </div>
                        <small className="muted">{srv.scopeLevel}</small>
                      </td>
                      <td className="mono">
                        {srv.authType} {srv.credentialHint ? `(${srv.credentialHint})` : ""}
                      </td>
                      <td>
                        <span className="status">
                          {LIFECYCLE_LABELS[srv.lifecycleState] ?? srv.lifecycleState}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="secondary"
                          aria-pressed={enabled}
                          onClick={() => void toggleWorkspaceBinding(srv, !enabled)}
                        >
                          {enabled ? "已启用（点击停用）" : "已停用（点击启用）"}
                        </button>
                      </td>
                      <td>
                        <select
                          aria-label={`${srv.name} 装载策略`}
                          value={srv.workspaceLoadingMode ?? "auto"}
                          onChange={(e) =>
                            void toggleWorkspaceBinding(
                              srv,
                              enabled,
                              e.target.value as "always_load" | "deferred" | "auto",
                            )
                          }
                        >
                          <option value="auto">智能按需 (auto)</option>
                          <option value="deferred">强制延迟检索 (deferred)</option>
                          <option value="always_load">常驻直装 (always_load)</option>
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 3: Dynamic Tool Search Dry-Run */}
      {activeTab === "search" && (
        <div className="mcp-gateway-stack">
          <section className="panel">
            <h2>`gateway_search_tools` 动态工具检索试跑台</h2>
            <p className="muted">
              模拟不同角色在网关执行语义/关键词按需检索，实时检视 Top-K 召回排序及被
              RBAC、契约隔离或未发布状态自动剔除的工具原因。
            </p>
            <div className="audit-filters" style={{ marginTop: "12px" }}>
              <label>
                模拟角色
                <select value={dryRole} onChange={(e) => setDryRole(e.target.value)}>
                  <option value="analyst">经营分析师 (analyst)</option>
                  <option value="ops_manager">运营主管 (ops_manager)</option>
                  <option value="admin">租户管理员 (admin)</option>
                </select>
              </label>
              <label>
                领域标签（逗号分隔，可选）
                <input
                  value={dryTag}
                  onChange={(e) => setDryTag(e.target.value)}
                  placeholder="例如 bi,marketing,dashboard"
                />
              </label>
              <label style={{ flex: "1 1 260px" }}>
                业务检索意图
                <input
                  value={dryQuery}
                  onChange={(e) => setDryQuery(e.target.value)}
                  placeholder="输入自然语言业务意图或工具关键词"
                />
              </label>
              <button type="button" onClick={() => void executeDryRun()} disabled={dryRunning}>
                {dryRunning ? "检索中…" : "执行检索试跑"}
              </button>
            </div>
            <div className="mcp-inline-actions" style={{ marginTop: "8px" }}>
              <button
                type="button"
                className="secondary"
                onClick={() => setDryQuery("华东大区渠道毛利率异常下钻探索")}
              >
                示例：毛利率异常下钻
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setDryQuery("调整直播投放计划日预算上限")}
              >
                示例：调整营销预算（对比角色差异）
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setDryQuery("渲染动态经营看板卡片")}
              >
                示例：动态看板视图
              </button>
            </div>
          </section>

          {dryResult && (
            <div className="mcp-two-col">
              <section className="panel">
                <h3>召回命中的已授权工具 ({dryResult.hits.length})</h3>
                {dryResult.hits.length === 0 ? (
                  <p className="muted">当前角色与检索意图下无匹配可见工具。</p>
                ) : (
                  <div className="mcp-card-stack">
                    {dryResult.hits.map((hit) => (
                      <div key={hit.namespacedName} className="mcp-mini-card">
                        <div className="mcp-section-bar">
                          <strong className="mono">{hit.namespacedName}</strong>
                          <span className="status">{RISK_LABELS[hit.riskTier]}</span>
                        </div>
                        <p className="muted">{hit.description}</p>
                        <small className="mono muted">
                          服务：{hit.serverSlug} · 得分：{hit.score}
                          {hit.uiResourceUri ? ` · 视图：${hit.uiResourceUri}` : ""}
                        </small>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="panel">
                <h3>前置治理过滤剔除项 ({dryResult.dropped.length})</h3>
                {dryResult.dropped.length === 0 ? (
                  <p className="muted">无被策略或生命周期过滤的工具。</p>
                ) : (
                  <div className="mcp-card-stack">
                    {dryResult.dropped.map((d) => (
                      <div key={d.namespacedName} className="mcp-mini-card">
                        <strong className="mono">{d.remoteName}</strong>
                        <small className="muted" style={{ display: "block" }}>
                          {d.serverSlug} — {d.reasonText}
                        </small>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: RBAC & Parameter-Level ABAC Policy Matrix */}
      {activeTab === "policies" && (
        <section className="panel">
          <h2>全局 RBAC 角色授权与声明式参数级 ABAC 边界矩阵</h2>
          <p className="muted">
            网关在转发至上游 MCP Server 前统一强校验调用者角色与参数范围（如 `region in
            [&quot;east&quot;]`、`abs(budget_delta) &lt;= 50000`），越权调用 `100%` 在网关侧拦截。
          </p>
          <div className="table-wrap" style={{ marginTop: "12px" }}>
            <table>
              <thead>
                <tr>
                  <th>命名空间工具名 / 服务</th>
                  <th>生效风险分级</th>
                  <th>允许调用角色 (RBAC)</th>
                  <th>参数级 ABAC 约束摘要</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {tools.map((tool) => (
                  <tr key={tool.id}>
                    <td>
                      <div className="mono">{tool.namespacedName}</div>
                      <small className="muted">
                        {tool.serverName} · {tool.remoteName}
                      </small>
                    </td>
                    <td>
                      <span
                        className={`status ${
                          tool.effectiveRiskTier === "L3_hitl_write" ||
                          tool.effectiveRiskTier === "L4_blocked"
                            ? "status-error"
                            : ""
                        }`}
                      >
                        {RISK_LABELS[tool.effectiveRiskTier]}
                      </span>
                    </td>
                    <td>{tool.effectivePolicy.allowedRoles.join(", ")}</td>
                    <td className="mono">
                      {Object.keys(tool.effectivePolicy.fieldRules ?? {}).length > 0
                        ? JSON.stringify(tool.effectivePolicy.fieldRules)
                        : "租户作用域强绑定"}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => openPolicyDrawer(tool)}
                      >
                        配置策略
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 5: Quality Scoring, Anti-Rug-Pull & 6-State Lifecycle */}
      {activeTab === "lifecycle" && (
        <section className="panel">
          <div className="mcp-section-bar">
            <div>
              <h2>工具质量评估、Schema 指纹锁与六态生命周期</h2>
              <p className="muted">
                静态描述与防投毒扫描低于 60
                分禁止直接发布；运行期远端契约指纹一旦发生未授权变更，网关立即自动切入 `quarantined`
                隔离态。
              </p>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={simulatingDrift}
              onClick={() => void triggerRugPullDrill()}
            >
              <ShieldAlert size={15} aria-hidden="true" />
              {simulatingDrift ? "演练触发中…" : "模拟远端 Rug Pull 契约篡改"}
            </button>
          </div>

          <div className="table-wrap" style={{ marginTop: "12px" }}>
            <table>
              <thead>
                <tr>
                  <th>工具 / 命名空间别名</th>
                  <th>静态分 / 质量等级</th>
                  <th>运行遥测 (成功率 / P95)</th>
                  <th>锁定 Schema 指纹</th>
                  <th>当前状态</th>
                  <th>治理操作</th>
                </tr>
              </thead>
              <tbody>
                {tools.map((tool) => (
                  <tr key={tool.id}>
                    <td>
                      <strong>{tool.remoteName}</strong>
                      <div className="mono muted">{tool.namespacedName}</div>
                    </td>
                    <td>
                      <span
                        className={`status ${
                          tool.runtime.qualityGrade === "blocked" ||
                          tool.runtime.qualityGrade === "degraded"
                            ? "status-error"
                            : ""
                        }`}
                      >
                        {tool.staticQualityScore} 分 · {tool.runtime.qualityGrade}
                      </span>
                    </td>
                    <td className="mono">
                      {tool.runtime.calls} 次 · {tool.runtime.successRate}% · {tool.runtime.p95Ms}{" "}
                      ms
                    </td>
                    <td className="mono">{tool.approvedSchemaHash.slice(0, 14)}…</td>
                    <td>
                      <span
                        className={`status ${
                          tool.lifecycleState === "quarantined"
                            ? "status-error"
                            : tool.lifecycleState !== "published"
                              ? "status-muted"
                              : ""
                        }`}
                      >
                        {LIFECYCLE_LABELS[tool.lifecycleState]}
                      </span>
                    </td>
                    <td>
                      <div className="mcp-inline-actions">
                        {tool.lifecycleState === "quarantined" && (
                          <button type="button" onClick={() => setDiffReviewTool(tool)}>
                            复审漂移契约
                          </button>
                        )}
                        {tool.lifecycleState !== "published" &&
                          tool.lifecycleState !== "retired" &&
                          tool.lifecycleState !== "quarantined" && (
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => setLifecycleModal({ tool, targetState: "published" })}
                            >
                              发布上线
                            </button>
                          )}
                        {tool.lifecycleState === "published" && (
                          <>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => setLifecycleModal({ tool, targetState: "deprecated" })}
                            >
                              标记弃用
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() =>
                                setLifecycleModal({ tool, targetState: "quarantined" })
                              }
                            >
                              隔离
                            </button>
                          </>
                        )}
                        {tool.lifecycleState !== "retired" && (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setLifecycleModal({ tool, targetState: "retired" })}
                          >
                            下线
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* DRAWER 1: Controlled Token Issuance (with CP-01) */}
      <Modal
        open={tokenDrawerOpen}
        onClose={() => setTokenDrawerOpen(false)}
        placement="right"
        title="签发受控网关访问令牌"
        description="令牌绑定租户、工作区与真实成员身份，供外部 IDE 或协作 Agent 安全调用网关。"
        busy={submittingToken}
        footer={
          issuedRawToken ? (
            <button type="button" onClick={() => setTokenDrawerOpen(false)}>
              我已妥善保存，关闭窗口
            </button>
          ) : (
            <>
              <button
                type="button"
                className="secondary"
                onClick={() => setTokenDrawerOpen(false)}
                disabled={submittingToken}
              >
                取消
              </button>
              <button type="button" onClick={() => void issueToken()} disabled={submittingToken}>
                {submittingToken ? "正在签发…" : "立即签发令牌"}
              </button>
            </>
          )
        }
      >
        {issuedRawToken ? (
          <div className="mcp-gateway-stack">
            <p role="alert" className="mcp-banner-alert">
              <CircleAlert size={16} aria-hidden="true" />
              <span>
                请立即复制并妥善保存此网关访问令牌。关闭窗口后系统仅保留掩码前缀，不再显示完整密钥。
              </span>
            </p>
            <UiCodeBlock title="一次性明文访问令牌" language="text" code={issuedRawToken} />
          </div>
        ) : (
          <div className="mcp-form-stack">
            <label>
              令牌用途名称
              <input value={tokName} onChange={(e) => setTokName(e.target.value)} maxLength={80} />
            </label>
            <label>
              接入客户端类型
              <select
                value={tokClientKind}
                onChange={(e) =>
                  setTokClientKind(
                    e.target.value as "compass_workspace" | "external_ide" | "collab_bot",
                  )
                }
              >
                <option value="external_ide">外部研发工具 (Claude Code / Cursor / Codex)</option>
                <option value="collab_bot">企业协作 Agent</option>
                <option value="compass_workspace">Compass 工作区专用</option>
              </select>
            </label>
            <label>
              绑定工作区
              <select value={tokWorkspaceId} onChange={(e) => setTokWorkspaceId(e.target.value)}>
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name}
                  </option>
                ))}
              </select>
            </label>
            {members.length > 0 && (
              <label>
                绑定责任成员
                <select value={tokUserId} onChange={(e) => setTokUserId(e.target.value)}>
                  {members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName} ({m.loginName})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              授权角色 (RBAC)
              <select value={tokRole} onChange={(e) => setTokRole(e.target.value)}>
                <option value="analyst">经营分析师 (analyst · 只读分析)</option>
                <option value="ops_manager">运营主管 (ops_manager · 含受控运营动作)</option>
                <option value="admin">租户管理员 (admin)</option>
              </select>
            </label>
            <label>
              最小权限 Scopes（逗号分隔）
              <input
                value={tokScopes}
                onChange={(e) => setTokScopes(e.target.value)}
                placeholder="data:read,dashboard:read"
              />
            </label>
          </div>
        )}
      </Modal>

      {/* MODAL: Revoke Token Confirmation (Default Focus Cancel) */}
      {revokeTarget && (
        <Modal
          open={Boolean(revokeTarget)}
          onClose={() => setRevokeTarget(null)}
          initialFocus={revokeCancelRef}
          title="确认吊销网关访问令牌"
          description={`吊销「${revokeTarget.name} (${revokeTarget.tokenPrefix})」后，持有该令牌的外部客户端将立即收到 401 拒绝。`}
          footer={
            <>
              <button
                ref={revokeCancelRef}
                type="button"
                className="secondary"
                onClick={() => setRevokeTarget(null)}
              >
                取消
              </button>
              <button type="button" onClick={() => void confirmRevokeToken()}>
                确认吊销
              </button>
            </>
          }
        >
          <p className="muted">此操作不可撤销，吊销记录将永久写入审计日志。</p>
        </Modal>
      )}

      {/* DRAWER 2: 5-Step Server Registration Wizard (with CP-02) */}
      <Modal
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        placement="right"
        wide
        busy={probing || registering}
        title={`注册上游 MCP 服务 · 第 ${wizardStep} / 5 步`}
        description="经网关 SSRF 校验、凭据信封加密、静态防投毒评分与 SHA-256 指纹锁定后纳管上线。"
        footer={
          <>
            {wizardStep > 1 && (
              <button
                type="button"
                className="secondary"
                onClick={() => setWizardStep((s) => (s - 1) as 1 | 2 | 3 | 4 | 5)}
                disabled={probing || registering}
              >
                上一步
              </button>
            )}
            <button
              type="button"
              className="secondary"
              onClick={() => setWizardOpen(false)}
              disabled={probing || registering}
            >
              取消
            </button>
            {wizardStep < 5 ? (
              <button
                type="button"
                disabled={
                  probing ||
                  (wizardStep === 3 && probedTools.filter((t) => t.selected).length === 0)
                }
                onClick={() => setWizardStep((s) => (s + 1) as 1 | 2 | 3 | 4 | 5)}
              >
                下一步
              </button>
            ) : (
              <button
                type="button"
                disabled={registering}
                onClick={() => void finishServerRegistration()}
              >
                {registering ? "正在锁定并保存…" : "锁定指纹并完成注册"}
              </button>
            )}
          </>
        }
      >
        <ol className="mcp-wizard-steps" aria-label="注册步骤进度">
          {["1. 基础与端点", "2. 凭据托管", "3. 探测与勾选", "4. 标签与分级", "5. 指纹锁定"].map(
            (label, idx) => (
              <li key={label} data-active={wizardStep === idx + 1}>
                {label}
              </li>
            ),
          )}
        </ol>

        {probeError && (
          <p role="alert" className="error" style={{ marginTop: "12px" }}>
            {probeError}
          </p>
        )}

        {wizardStep === 1 && (
          <div className="mcp-form-stack">
            <label>
              服务唯一标识 (Slug，生成 `mcp_&lt;slug&gt;__` 命名空间)
              <input
                value={regSlug}
                onChange={(e) => setRegSlug(e.target.value)}
                placeholder="例如 finance-reconcile-mcp"
              />
            </label>
            <label>
              服务显示名称
              <input value={regName} onChange={(e) => setRegName(e.target.value)} />
            </label>
            <label>
              用途说明
              <input value={regSummary} onChange={(e) => setRegSummary(e.target.value)} />
            </label>
            <label>
              可见共享范围
              <select
                value={regScopeLevel}
                onChange={(e) =>
                  setRegScopeLevel(e.target.value as "tenant_shared" | "workspace_shared")
                }
              >
                <option value="tenant_shared">本租户共享 (tenant_shared)</option>
                <option value="workspace_shared">仅当前工作区可见 (workspace_shared)</option>
              </select>
            </label>
            <label>
              上游 Streamable HTTP 端点 URL
              <input
                value={regEndpoint}
                onChange={(e) => setRegEndpoint(e.target.value)}
                placeholder="https://mcp.partner.example/mcp"
              />
            </label>
          </div>
        )}

        {wizardStep === 2 && (
          <div className="mcp-form-stack">
            <label>
              上游凭据代持方式 (Credential Broker)
              <select
                value={regAuthType}
                onChange={(e) => setRegAuthType(e.target.value as "none" | "bearer" | "hmac_obo")}
              >
                <option value="bearer">托管 Bearer API Key（AES-256-GCM 密文存储）</option>
                <option value="hmac_obo">网关 HKDF 主体断言签名头</option>
                <option value="none">无上游鉴权（仅限白名单内部测试源）</option>
              </select>
            </label>
            {regAuthType === "bearer" && (
              <label>
                上游服务密钥（只写不回显，严禁下发至模型或浏览器）
                <input
                  type="password"
                  value={regSecret}
                  onChange={(e) => setRegSecret(e.target.value)}
                  placeholder="sk_upstream_..."
                  autoComplete="new-password"
                />
              </label>
            )}
          </div>
        )}

        {wizardStep === 3 && (
          <div className="mcp-form-stack">
            <div className="mcp-section-bar">
              <p className="muted">
                对目标端点执行 SSRF 白名单校验、`initialize` 协议握手与静态防投毒质量评估：
              </p>
              <button type="button" onClick={() => void runProbe()} disabled={probing}>
                {probing ? "正在握手探测…" : "探测并校验端点"}
              </button>
            </div>

            {probedTools.length > 0 && (
              <div className="mcp-card-stack">
                {probedTools.map((cand, idx) => (
                  <label key={cand.descriptor.name} className="tool-selection-row mcp-mini-card">
                    <input
                      type="checkbox"
                      checked={cand.selected}
                      disabled={cand.quality.qualityGrade === "blocked"}
                      onChange={(e) =>
                        setProbedTools((prev) =>
                          prev.map((p, i) =>
                            i === idx ? { ...p, selected: e.target.checked } : p,
                          ),
                        )
                      }
                    />
                    <span>
                      <strong className="mono">{cand.descriptor.name}</strong> · 静态评分{" "}
                      {cand.quality.score} ({cand.quality.qualityGrade})
                      <small>{cand.descriptor.description}</small>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        {wizardStep === 4 && (
          <div className="mcp-card-stack">
            {probedTools
              .filter((t) => t.selected)
              .map((cand) => (
                <div key={cand.descriptor.name} className="mcp-mini-card mcp-form-stack">
                  <strong className="mono">{cand.descriptor.name}</strong>
                  <label>
                    风险分级
                    <select
                      value={cand.riskTier}
                      onChange={(e) =>
                        setProbedTools((prev) =>
                          prev.map((p) =>
                            p.descriptor.name === cand.descriptor.name
                              ? { ...p, riskTier: e.target.value as RiskTier }
                              : p,
                          ),
                        )
                      }
                    >
                      <option value="L1_read_only">L1 只读直通</option>
                      <option value="L2_governed_auto">L2 策略校验放行</option>
                      <option value="L3_hitl_write">L3 强制人工审批</option>
                      <option value="L4_blocked">L4 严禁调用</option>
                    </select>
                  </label>
                  <label>
                    领域检索标签（逗号分隔）
                    <input
                      value={cand.domainTagsText}
                      onChange={(e) =>
                        setProbedTools((prev) =>
                          prev.map((p) =>
                            p.descriptor.name === cand.descriptor.name
                              ? { ...p, domainTagsText: e.target.value }
                              : p,
                          ),
                        )
                      }
                    />
                  </label>
                </div>
              ))}
          </div>
        )}

        {wizardStep === 5 && (
          <div className="mcp-form-stack">
            <label>
              初始准入生命周期状态
              <select
                value={regTargetState}
                onChange={(e) =>
                  setRegTargetState(e.target.value as "draft" | "staging" | "published")
                }
              >
                <option value="draft">草稿 (draft · 生产不可见)</option>
                <option value="staging">联调评测 (staging · 生产不可见)</option>
                <option value="published">
                  直接发布上线 (published · 需全部工具通过静态质量门禁)
                </option>
              </select>
            </label>
            <UiCodeBlock
              title="即将锁定的 Canonical Schema SHA-256 指纹清单"
              language="json"
              code={JSON.stringify(
                probedTools
                  .filter((t) => t.selected)
                  .map((t) => ({
                    remoteName: t.descriptor.name,
                    schemaHash: t.quality.schemaHash,
                    staticScore: t.quality.score,
                    riskTier: t.riskTier,
                  })),
                null,
                2,
              )}
            />
          </div>
        )}
      </Modal>

      {/* DRAWER 3: Policy Editor */}
      {editingPolicyTool && (
        <Modal
          open={Boolean(editingPolicyTool)}
          onClose={() => setEditingPolicyTool(null)}
          placement="right"
          title={`配置权限策略 · ${editingPolicyTool.remoteName}`}
          description={editingPolicyTool.namespacedName}
          busy={savingPolicy}
          footer={
            <>
              <button
                type="button"
                className="secondary"
                onClick={() => setEditingPolicyTool(null)}
                disabled={savingPolicy}
              >
                取消
              </button>
              <button type="button" onClick={() => void savePolicy()} disabled={savingPolicy}>
                {savingPolicy ? "正在保存…" : "保存策略"}
              </button>
            </>
          }
        >
          <div className="mcp-form-stack">
            <fieldset className="mcp-fieldset">
              <legend>允许调用的角色 (RBAC)</legend>
              {["analyst", "ops_manager", "admin"].map((role) => (
                <label key={role} className="mcp-checkbox-inline">
                  <input
                    type="checkbox"
                    checked={polRoles.includes(role)}
                    onChange={(e) =>
                      setPolRoles((prev) =>
                        e.target.checked
                          ? [...new Set([...prev, role])]
                          : prev.filter((r) => r !== role),
                      )
                    }
                  />
                  <span>{role}</span>
                </label>
              ))}
            </fieldset>

            <label>
              风险等级覆盖（留空沿用工具默认分级）
              <select value={polRiskOverride} onChange={(e) => setPolRiskOverride(e.target.value)}>
                <option value="">沿用默认 ({RISK_LABELS[editingPolicyTool.riskTier]})</option>
                <option value="L1_read_only">L1 只读直通</option>
                <option value="L2_governed_auto">L2 策略校验放行</option>
                <option value="L3_hitl_write">L3 强制人工审批</option>
                <option value="L4_blocked">L4 严禁调用</option>
              </select>
            </label>

            <label>
              声明式参数级 ABAC 规则 JSON（支持 `in`、`maxAbs`、`min`、`max`）
              <textarea
                rows={8}
                className="mono"
                value={polAbacJson}
                onChange={(e) => setPolAbacJson(e.target.value)}
              />
            </label>
          </div>
        </Modal>
      )}

      {/* MODAL: Lifecycle Transition Confirmation (Default Focus Cancel) */}
      {lifecycleModal && (
        <Modal
          open={Boolean(lifecycleModal)}
          onClose={() => setLifecycleModal(null)}
          initialFocus={lifecycleCancelRef}
          busy={savingLifecycle}
          title={`推进生命周期状态 · ${lifecycleModal.tool.remoteName}`}
          description={`${LIFECYCLE_LABELS[lifecycleModal.tool.lifecycleState]} → ${LIFECYCLE_LABELS[lifecycleModal.targetState]}`}
          footer={
            <>
              <button
                ref={lifecycleCancelRef}
                type="button"
                className="secondary"
                onClick={() => setLifecycleModal(null)}
                disabled={savingLifecycle}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void confirmLifecycleChange()}
                disabled={savingLifecycle}
              >
                {savingLifecycle ? "执行中…" : "确认变更状态"}
              </button>
            </>
          }
        >
          <div className="mcp-form-stack">
            <p className="muted">
              近期调用统计：累计 {lifecycleModal.tool.runtime.calls}{" "}
              次调用。切入隔离或下线后，网关将立即阻断后续新调用并记录版本审计。
            </p>
            {lifecycleModal.targetState === "deprecated" && (
              <label>
                替代工具名称建议（向调用方返回迁移指引）
                <input
                  value={replacementTool}
                  onChange={(e) => setReplacementTool(e.target.value)}
                  placeholder="例如 mcp_data_profiling_bi_mcp__drilldown_metric_anomaly"
                />
              </label>
            )}
            <label>
              变更原因说明
              <input
                value={lifecycleReason}
                onChange={(e) => setLifecycleReason(e.target.value)}
                placeholder="填写本次状态跃迁依据"
              />
            </label>
          </div>
        </Modal>
      )}

      {/* DRAWER 4: Rug Pull Schema Drift Diff Review */}
      {diffReviewTool && (
        <Modal
          open={Boolean(diffReviewTool)}
          onClose={() => setDiffReviewTool(null)}
          placement="right"
          wide
          busy={savingLifecycle}
          title={`Rug Pull 契约指纹失配复审 · ${diffReviewTool.remoteName}`}
          description="网关检测到远端返回的工具定义与准入锁定的 SHA-256 指纹不一致，已在毫秒级阻断调用。"
          footer={
            <>
              <button
                type="button"
                className="secondary"
                onClick={() => setDiffReviewTool(null)}
                disabled={savingLifecycle}
              >
                暂不处理
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => void resolveDriftReview("retire")}
                disabled={savingLifecycle}
              >
                永久下线工具
              </button>
              <button
                type="button"
                onClick={() => void resolveDriftReview("restore_locked")}
                disabled={savingLifecycle}
              >
                回退远端篡改并恢复原契约
              </button>
            </>
          }
        >
          <div className="mcp-diff-grid">
            <div>
              <p className="mono muted">
                准入锁定 Hash：{diffReviewTool.approvedSchemaHash.slice(0, 24)}…
              </p>
              <UiCodeBlock
                title="准入锁定契约 (Approved Snapshot)"
                language="json"
                code={JSON.stringify(diffReviewTool.approvedSnapshot ?? {}, null, 2)}
              />
            </div>
            <div>
              <p className="mono muted">
                异常漂移 Hash：{(diffReviewTool.driftedSchemaHash ?? "—").slice(0, 24)}…
              </p>
              <UiCodeBlock
                title="被拦截的远端篡改契约 (Drifted Snapshot)"
                language="json"
                code={JSON.stringify(diffReviewTool.driftedSnapshot ?? {}, null, 2)}
              />
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
