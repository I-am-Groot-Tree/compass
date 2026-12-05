import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { VerifiedSubject } from "../security/tokens.ts";
import {
  buildSafeNamespacedToolName,
  evaluateStaticToolQuality,
  summarizeRuntimeTelemetry,
  type ToolTelemetrySnapshot,
  type UpstreamToolDescriptor,
} from "./quality-scanner.ts";

export const GLOBAL_POLICY_TENANT = "00000000-0000-0000-0000-000000000000";

export type LifecycleState =
  "draft" | "staging" | "published" | "deprecated" | "quarantined" | "retired";

export type RiskTier = "L1_read_only" | "L2_governed_auto" | "L3_hitl_write" | "L4_blocked";

export interface AbacFieldRule {
  in?: readonly (string | number)[];
  maxAbs?: number;
  min?: number;
  max?: number;
}

export interface EffectiveToolPolicy {
  allowedRoles: readonly string[];
  requiredScopes: readonly string[];
  enforceCallerTenant: boolean;
  fieldRules: Record<string, AbacFieldRule>;
}

export interface ServerRecord {
  id: string;
  slug: string;
  name: string;
  summary: string;
  scopeLevel: "platform_public" | "tenant_shared" | "workspace_shared";
  ownerTenantId: string | null;
  ownerWorkspaceId: string | null;
  sourceKind: "builtin_data" | "custom_remote";
  endpoint: string;
  authType: "none" | "bearer" | "hmac_obo";
  credentialCiphertext: string | null;
  credentialHint: string | null;
  lifecycleState: LifecycleState;
  maxInflight: number;
  timeoutMs: number;
  revision: number;
}

export interface ToolRecord {
  id: string;
  serverId: string;
  serverSlug: string;
  serverName: string;
  server: ServerRecord;
  remoteName: string;
  namespacedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown> | null;
  annotations: Record<string, unknown>;
  uiResourceUri: string | null;
  domainTags: string[];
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
  telemetry: ToolTelemetrySnapshot;
  version: number;
  effectivePolicy: EffectiveToolPolicy;
}

const VALID_LIFECYCLE_TRANSITIONS: Record<LifecycleState, ReadonlySet<LifecycleState>> = {
  draft: new Set(["staging", "published", "retired"]),
  staging: new Set(["draft", "published", "quarantined", "retired"]),
  published: new Set(["deprecated", "quarantined", "staging", "retired"]),
  deprecated: new Set(["published", "quarantined", "retired"]),
  quarantined: new Set(["staging", "published", "retired"]),
  retired: new Set([]),
};

function defaultRiskTierFromAnnotations(
  explicitTier: RiskTier | undefined,
  annotations: Record<string, unknown> | null | undefined,
): RiskTier {
  if (explicitTier) return explicitTier;
  // BR-02: unrated write tools default to L3_hitl_write; remote readOnlyHint is advisory only
  if (annotations?.readOnlyHint === true && annotations?.destructiveHint !== true) {
    return "L1_read_only";
  }
  return "L3_hitl_write";
}

export class RegistryStore {
  private readonly pool: Pool;
  private cache: {
    expiresAt: number;
    servers: Map<string, ServerRecord>;
    tools: ToolRecord[];
    policies: Map<
      string,
      {
        allowedRoles: string[];
        requiredScopes: string[];
        riskTierOverride: RiskTier | null;
        abacRules: Record<string, unknown>;
      }
    >;
  } | null = null;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  invalidateCache(): void {
    this.cache = null;
  }

  private async ensureLoaded() {
    if (this.cache && this.cache.expiresAt > Date.now()) {
      return this.cache;
    }
    const [srvRes, toolRes, polRes] = await Promise.all([
      this.pool.query("SELECT * FROM gateway.mcp_servers ORDER BY created_at ASC"),
      this.pool.query("SELECT * FROM gateway.mcp_tools ORDER BY remote_name ASC"),
      this.pool.query("SELECT * FROM gateway.mcp_tool_policies"),
    ]);

    const servers = new Map<string, ServerRecord>();
    for (const r of srvRes.rows) {
      servers.set(r.id as string, {
        id: r.id as string,
        slug: r.slug as string,
        name: r.name as string,
        summary: r.summary as string,
        scopeLevel: r.scope_level as ServerRecord["scopeLevel"],
        ownerTenantId: (r.owner_tenant_id as string | null) ?? null,
        ownerWorkspaceId: (r.owner_workspace_id as string | null) ?? null,
        sourceKind: r.source_kind as ServerRecord["sourceKind"],
        endpoint: r.endpoint as string,
        authType: r.auth_type as ServerRecord["authType"],
        credentialCiphertext: (r.credential_ciphertext as string | null) ?? null,
        credentialHint: (r.credential_hint as string | null) ?? null,
        lifecycleState: r.lifecycle_state as LifecycleState,
        maxInflight: Number(r.max_inflight ?? 4),
        timeoutMs: Number(r.timeout_ms ?? 15000),
        revision: Number(r.revision ?? 1),
      });
    }

    const policies = new Map<
      string,
      {
        allowedRoles: string[];
        requiredScopes: string[];
        riskTierOverride: RiskTier | null;
        abacRules: Record<string, unknown>;
      }
    >();
    for (const p of polRes.rows) {
      const key = `${p.tenant_id as string}::${p.server_id as string}::${p.remote_name as string}`;
      policies.set(key, {
        allowedRoles: (p.allowed_roles as string[]) ?? [],
        requiredScopes: (p.required_scopes as string[]) ?? [],
        riskTierOverride: (p.risk_tier_override as RiskTier | null) ?? null,
        abacRules: (p.abac_rules_json as Record<string, unknown>) ?? {},
      });
    }

    const defaultPolicy: EffectiveToolPolicy = {
      allowedRoles: ["admin", "ops_manager", "analyst"],
      requiredScopes: [],
      enforceCallerTenant: true,
      fieldRules: {},
    };

    const tools: ToolRecord[] = [];
    for (const t of toolRes.rows) {
      const srv = servers.get(t.server_id as string);
      if (!srv) continue;
      const baseTier = t.risk_tier as RiskTier;
      tools.push({
        id: t.id as string,
        serverId: srv.id,
        serverSlug: srv.slug,
        serverName: srv.name,
        server: srv,
        remoteName: t.remote_name as string,
        namespacedName: t.namespaced_name as string,
        description: t.description as string,
        inputSchema: (t.input_schema as Record<string, unknown>) ?? { type: "object" },
        outputSchema: (t.output_schema as Record<string, unknown> | null) ?? null,
        annotations: (t.annotations_json as Record<string, unknown>) ?? {},
        uiResourceUri: (t.ui_resource_uri as string | null) ?? null,
        domainTags: (t.domain_tags as string[]) ?? [],
        riskTier: baseTier,
        effectiveRiskTier: baseTier,
        lifecycleState:
          srv.lifecycleState === "quarantined" || srv.lifecycleState === "retired"
            ? srv.lifecycleState
            : (t.lifecycle_state as LifecycleState),
        replacementTool: (t.replacement_tool as string | null) ?? null,
        approvedSchemaHash: t.approved_schema_hash as string,
        approvedSnapshot: (t.approved_snapshot_json as Record<string, unknown>) ?? {},
        driftedSchemaHash: (t.drifted_schema_hash as string | null) ?? null,
        driftedSnapshot: (t.drifted_snapshot_json as Record<string, unknown> | null) ?? null,
        staticQualityScore: Number(t.static_quality_score ?? 80),
        poisoningFindings:
          (t.poisoning_findings_json as Array<{
            code: string;
            severity: string;
            detail: string;
          }>) ?? [],
        qualityGrade: t.quality_grade as string,
        telemetry: (t.telemetry_json as ToolTelemetrySnapshot) ?? {
          calls: 0,
          errors: 0,
          timeouts: 0,
          invalidArgs: 0,
          latenciesMs: [],
        },
        version: Number(t.version ?? 1),
        effectivePolicy: defaultPolicy,
      });
    }

    this.cache = {
      expiresAt: Date.now() + 2000,
      servers,
      tools,
      policies,
    };
    return this.cache;
  }

  private bindTenantPolicy(tool: ToolRecord, tenantId: string): ToolRecord {
    const cache = this.cache!;
    const tenantPol =
      cache.policies.get(`${tenantId}::${tool.serverId}::${tool.remoteName}`) ??
      cache.policies.get(`${GLOBAL_POLICY_TENANT}::${tool.serverId}::${tool.remoteName}`);

    const defaultRoles =
      tool.riskTier === "L1_read_only"
        ? ["analyst", "ops_manager", "admin"]
        : ["ops_manager", "admin"];

    const abacRaw = (tenantPol?.abacRules ?? {}) as {
      enforceCallerTenant?: boolean;
      fieldRules?: Record<string, AbacFieldRule>;
    };

    return {
      ...tool,
      effectiveRiskTier: tenantPol?.riskTierOverride ?? tool.riskTier,
      effectivePolicy: {
        allowedRoles:
          tenantPol && tenantPol.allowedRoles.length > 0 ? tenantPol.allowedRoles : defaultRoles,
        requiredScopes: tenantPol?.requiredScopes ?? [],
        enforceCallerTenant: abacRaw.enforceCallerTenant !== false,
        fieldRules: abacRaw.fieldRules ?? {},
      },
    };
  }

  isScopeVisible(
    tool: ToolRecord,
    subject: Pick<VerifiedSubject, "tenantId" | "workspaceId">,
  ): boolean {
    const srv = tool.server;
    if (srv.scopeLevel === "platform_public") return true;
    if (srv.scopeLevel === "tenant_shared") return srv.ownerTenantId === subject.tenantId;
    return srv.ownerTenantId === subject.tenantId && srv.ownerWorkspaceId === subject.workspaceId;
  }

  async findByNameOrAlias(identifier: string, tenantId: string): Promise<ToolRecord | null> {
    const state = await this.ensureLoaded();
    const raw = state.tools.find(
      (t) =>
        t.namespacedName === identifier ||
        `mcp_${t.serverSlug.replace(/[^a-zA-Z0-9_]/g, "_")}__${t.remoteName}` === identifier ||
        t.remoteName === identifier,
    );
    return raw ? this.bindTenantPolicy(raw, tenantId) : null;
  }

  async findByServerAndRemote(
    serverSlug: string,
    remoteName: string,
    tenantId: string,
  ): Promise<ToolRecord | null> {
    const state = await this.ensureLoaded();
    const raw = state.tools.find(
      (t) =>
        t.serverSlug === serverSlug &&
        (t.remoteName === remoteName || t.namespacedName === remoteName),
    );
    return raw ? this.bindTenantPolicy(raw, tenantId) : null;
  }

  async listAuthorizedTools(
    subject: VerifiedSubject,
    options?: { respectWorkspaceBindings?: boolean },
  ): Promise<ToolRecord[]> {
    const state = await this.ensureLoaded();
    let disabledServers = new Set<string>();
    if (options?.respectWorkspaceBindings && subject.workspaceId) {
      const { rows } = await this.pool.query(
        `SELECT server_id, enabled FROM gateway.workspace_bindings
          WHERE tenant_id = $1 AND workspace_id = $2`,
        [subject.tenantId, subject.workspaceId],
      );
      disabledServers = new Set(
        rows.filter((r) => r.enabled === false).map((r) => r.server_id as string),
      );
    }

    const result: ToolRecord[] = [];
    for (const raw of state.tools) {
      if (!this.isScopeVisible(raw, subject)) continue;
      if (disabledServers.has(raw.serverId)) continue;
      if (!["published", "deprecated"].includes(raw.lifecycleState)) continue;
      const bound = this.bindTenantPolicy(raw, subject.tenantId);
      if (!subject.roles.some((r) => bound.effectivePolicy.allowedRoles.includes(r))) continue;
      if (
        bound.effectivePolicy.requiredScopes.some(
          (sc) => !subject.scopes.includes(sc) && !subject.scopes.includes("*"),
        )
      ) {
        continue;
      }
      result.push(bound);
    }
    return result;
  }

  async searchTools(params: {
    subject: VerifiedSubject;
    query: string;
    domainTags?: string[];
    topK?: number;
    includeDropped?: boolean;
  }) {
    const state = await this.ensureLoaded();
    const topK = Math.min(20, Math.max(1, params.topK ?? 6));
    const qTokens = params.query
      .toLowerCase()
      .split(/[\s,，。/·_-]+/)
      .filter((tok) => tok.length >= 1);
    const filterTags = new Set((params.domainTags ?? []).map((t) => t.toLowerCase()));

    const hits: Array<{
      tool: ToolRecord;
      score: number;
    }> = [];
    const dropped: Array<{
      namespacedName: string;
      remoteName: string;
      serverSlug: string;
      reasonCode: "denied_rbac" | "quarantined_schema_drift" | "lifecycle_hidden";
      reasonText: string;
    }> = [];

    for (const raw of state.tools) {
      if (!this.isScopeVisible(raw, params.subject)) continue;
      const bound = this.bindTenantPolicy(raw, params.subject.tenantId);

      if (bound.lifecycleState === "quarantined") {
        if (params.includeDropped) {
          dropped.push({
            namespacedName: bound.namespacedName,
            remoteName: bound.remoteName,
            serverSlug: bound.serverSlug,
            reasonCode: "quarantined_schema_drift",
            reasonText: "quarantined · 契约漂移或安全隔离",
          });
        }
        continue;
      }

      if (!["published", "deprecated"].includes(bound.lifecycleState)) {
        if (params.includeDropped) {
          dropped.push({
            namespacedName: bound.namespacedName,
            remoteName: bound.remoteName,
            serverSlug: bound.serverSlug,
            reasonCode: "lifecycle_hidden",
            reasonText: `${bound.lifecycleState} · 未对生产开放`,
          });
        }
        continue;
      }

      const roleAllowed = params.subject.roles.some((r) =>
        bound.effectivePolicy.allowedRoles.includes(r),
      );
      const scopeAllowed = !bound.effectivePolicy.requiredScopes.some(
        (sc) => !params.subject.scopes.includes(sc) && !params.subject.scopes.includes("*"),
      );
      if (!roleAllowed || !scopeAllowed) {
        if (params.includeDropped) {
          dropped.push({
            namespacedName: bound.namespacedName,
            remoteName: bound.remoteName,
            serverSlug: bound.serverSlug,
            reasonCode: "denied_rbac",
            reasonText: "RBAC · 当前角色或 Scope 无权限",
          });
        }
        continue;
      }

      const haystack = [
        bound.namespacedName,
        bound.remoteName,
        bound.serverName,
        bound.description,
        ...bound.domainTags,
      ]
        .join(" ")
        .toLowerCase();

      let rawScore = 0.35;
      for (const tok of qTokens) {
        if (bound.remoteName.toLowerCase().includes(tok)) rawScore += 0.25;
        else if (bound.domainTags.some((t) => t.toLowerCase().includes(tok))) rawScore += 0.2;
        else if (haystack.includes(tok)) rawScore += 0.14;
      }
      for (const tag of filterTags) {
        if (bound.domainTags.some((t) => t.toLowerCase() === tag)) rawScore += 0.22;
      }
      if (
        bound.uiResourceUri &&
        /图|卡片|交互|下钻|看板|explorer|dashboard|app/i.test(params.query)
      ) {
        rawScore += 0.15;
      }
      const normalizedScore = Number(Math.min(0.99, rawScore).toFixed(2));
      hits.push({ tool: bound, score: normalizedScore });
    }

    hits.sort(
      (a, b) => b.score - a.score || a.tool.namespacedName.localeCompare(b.tool.namespacedName),
    );
    return {
      hits: hits.slice(0, topK),
      dropped,
    };
  }

  async registerOrUpdateServer(params: {
    slug: string;
    name: string;
    summary: string;
    scopeLevel: ServerRecord["scopeLevel"];
    ownerTenantId: string | null;
    ownerWorkspaceId: string | null;
    sourceKind: ServerRecord["sourceKind"];
    endpoint: string;
    authType: ServerRecord["authType"];
    credentialCiphertext: string | null;
    credentialHint: string | null;
    lifecycleState: LifecycleState;
    maxInflight?: number;
    timeoutMs?: number;
    operatorUserId?: string | null;
    operatorLabel?: string;
    tools: Array<{
      descriptor: UpstreamToolDescriptor;
      riskTier?: RiskTier;
      domainTags?: string[];
      uiResourceUri?: string | null;
      allowedRoles?: string[];
      requiredScopes?: string[];
      abacRules?: Record<string, unknown>;
    }>;
  }): Promise<{ serverId: string; blockedTools: string[]; registeredTools: number }> {
    const evaluatedTools = params.tools.map((item) => {
      const quality = evaluateStaticToolQuality(item.descriptor);
      return { item, quality };
    });

    const blockedTools = evaluatedTools
      .filter((t) => t.quality.qualityGrade === "blocked")
      .map((t) => t.item.descriptor.name);

    // FR-05 & BR-06: block direct publish if any selected tool fails static quality or poisoning scan
    if (params.lifecycleState === "published" && blockedTools.length > 0) {
      throw new Error(
        `静态质量评分低于门槛或命中防投毒规则，禁止直接发布工具：${blockedTools.join(", ")}`,
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existingSrv = await client.query(
        "SELECT id, lifecycle_state, revision, source_kind, owner_tenant_id FROM gateway.mcp_servers WHERE slug = $1 FOR UPDATE",
        [params.slug],
      );
      if (existingSrv.rows[0]) {
        const existingRow = existingSrv.rows[0];
        if (existingRow.source_kind === "builtin_data" && params.sourceKind !== "builtin_data") {
          throw new Error("禁止覆盖平台内置数据场景 MCP 服务标识");
        }
        if (
          params.sourceKind !== "builtin_data" &&
          existingRow.owner_tenant_id !== params.ownerTenantId
        ) {
          throw new Error("服务唯一标识已被其他租户或平台占用，请更换标识后重试");
        }
      }
      const serverId = (existingSrv.rows[0]?.id as string | undefined) ?? randomUUID();
      const prevState = (existingSrv.rows[0]?.lifecycle_state as string | undefined) ?? null;

      if (existingSrv.rows.length === 0) {
        await client.query(
          `INSERT INTO gateway.mcp_servers (
             id, slug, name, summary, scope_level, owner_tenant_id, owner_workspace_id,
             source_kind, endpoint, auth_type, credential_ciphertext, credential_hint,
             lifecycle_state, max_inflight, timeout_ms, created_by_user_id
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            serverId,
            params.slug,
            params.name,
            params.summary,
            params.scopeLevel,
            params.ownerTenantId,
            params.ownerWorkspaceId,
            params.sourceKind,
            params.endpoint,
            params.authType,
            params.credentialCiphertext,
            params.credentialHint,
            params.lifecycleState,
            params.maxInflight ?? 4,
            params.timeoutMs ?? 15000,
            params.operatorUserId ?? null,
          ],
        );
      } else {
        await client.query(
          `UPDATE gateway.mcp_servers
              SET name = $2,
                  summary = $3,
                  scope_level = $4,
                  owner_tenant_id = $5,
                  owner_workspace_id = $6,
                  endpoint = $7,
                  auth_type = $8,
                  credential_ciphertext = COALESCE($9, credential_ciphertext),
                  credential_hint = COALESCE($10, credential_hint),
                  lifecycle_state = $11,
                  revision = revision + 1,
                  updated_at = NOW()
            WHERE id = $1`,
          [
            serverId,
            params.name,
            params.summary,
            params.scopeLevel,
            params.ownerTenantId,
            params.ownerWorkspaceId,
            params.endpoint,
            params.authType,
            params.credentialCiphertext,
            params.credentialHint,
            params.lifecycleState,
          ],
        );
      }

      await client.query(
        `INSERT INTO gateway.lifecycle_events (
           server_id, from_state, to_state, reason, operator_user_id, operator_label
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          serverId,
          prevState,
          params.lifecycleState,
          prevState ? "更新服务配置" : "初次注册准入",
          params.operatorUserId ?? null,
          params.operatorLabel ?? "system",
        ],
      );

      for (const { item, quality } of evaluatedTools) {
        const desc = item.descriptor;
        const namespacedName = buildSafeNamespacedToolName(params.slug, desc.name);
        const riskTier = defaultRiskTierFromAnnotations(item.riskTier, desc.annotations ?? null);
        const uiUri =
          item.uiResourceUri ??
          (desc._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri ??
          null;
        const toolState: LifecycleState =
          quality.qualityGrade === "blocked" ? "draft" : params.lifecycleState;

        const existingTool = await client.query(
          "SELECT id FROM gateway.mcp_tools WHERE server_id = $1 AND remote_name = $2",
          [serverId, desc.name],
        );
        const toolId = (existingTool.rows[0]?.id as string | undefined) ?? randomUUID();

        if (existingTool.rows.length === 0) {
          await client.query(
            `INSERT INTO gateway.mcp_tools (
               id, server_id, remote_name, namespaced_name, description,
               input_schema, output_schema, annotations_json, ui_resource_uri,
               domain_tags, risk_tier, lifecycle_state, approved_schema_hash,
               approved_snapshot_json, static_quality_score, poisoning_findings_json,
               quality_grade
             ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13,$14::jsonb,$15,$16::jsonb,$17)`,
            [
              toolId,
              serverId,
              desc.name,
              namespacedName,
              (desc.description ?? "").trim(),
              JSON.stringify(desc.inputSchema ?? { type: "object" }),
              desc.outputSchema ? JSON.stringify(desc.outputSchema) : null,
              JSON.stringify(desc.annotations ?? {}),
              uiUri,
              item.domainTags ?? [],
              riskTier,
              toolState,
              quality.schemaHash,
              JSON.stringify(quality.canonicalSnapshot),
              quality.score,
              JSON.stringify(quality.findings),
              quality.qualityGrade,
            ],
          );
        } else {
          await client.query(
            `UPDATE gateway.mcp_tools
                SET description = $2,
                    input_schema = $3::jsonb,
                    output_schema = $4::jsonb,
                    annotations_json = $5::jsonb,
                    ui_resource_uri = $6,
                    domain_tags = $7,
                    risk_tier = $8,
                    lifecycle_state = $9,
                    approved_schema_hash = $10,
                    approved_snapshot_json = $11::jsonb,
                    drifted_schema_hash = NULL,
                    drifted_snapshot_json = NULL,
                    static_quality_score = $12,
                    poisoning_findings_json = $13::jsonb,
                    quality_grade = $14,
                    version = version + 1,
                    updated_at = NOW()
              WHERE id = $1`,
            [
              toolId,
              (desc.description ?? "").trim(),
              JSON.stringify(desc.inputSchema ?? { type: "object" }),
              desc.outputSchema ? JSON.stringify(desc.outputSchema) : null,
              JSON.stringify(desc.annotations ?? {}),
              uiUri,
              item.domainTags ?? [],
              riskTier,
              toolState,
              quality.schemaHash,
              JSON.stringify(quality.canonicalSnapshot),
              quality.score,
              JSON.stringify(quality.findings),
              quality.qualityGrade,
            ],
          );
        }

        if (item.allowedRoles || item.abacRules || item.requiredScopes) {
          const policyTenant = params.ownerTenantId ?? GLOBAL_POLICY_TENANT;
          await client.query(
            `INSERT INTO gateway.mcp_tool_policies (
               id, tenant_id, server_id, remote_name, allowed_roles, required_scopes, abac_rules_json, updated_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
             ON CONFLICT (tenant_id, server_id, remote_name) DO UPDATE
               SET allowed_roles = EXCLUDED.allowed_roles,
                   required_scopes = EXCLUDED.required_scopes,
                   abac_rules_json = EXCLUDED.abac_rules_json,
                   updated_by_user_id = EXCLUDED.updated_by_user_id,
                   updated_at = NOW()`,
            [
              randomUUID(),
              policyTenant,
              serverId,
              desc.name,
              item.allowedRoles ??
                (riskTier === "L1_read_only"
                  ? ["analyst", "ops_manager", "admin"]
                  : ["ops_manager", "admin"]),
              item.requiredScopes ?? [],
              JSON.stringify(item.abacRules ?? {}),
              params.operatorUserId ?? null,
            ],
          );
        }
      }

      await client.query("COMMIT");
      this.invalidateCache();
      return {
        serverId,
        blockedTools,
        registeredTools: evaluatedTools.length,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async quarantineOnSchemaDrift(params: {
    toolId: string;
    serverId: string;
    serverSlug: string;
    serverName: string;
    remoteToolName: string;
    lockedHash: string;
    lockedSnapshot: Record<string, unknown>;
    driftedHash: string;
    driftedSnapshot: Record<string, unknown>;
    tenantId: string;
  }): Promise<void> {
    const alertMessage = `安全熔断：网关纳管服务「${params.serverName}」的工具「${params.remoteToolName}」契约指纹发生未授权变更，已自动切入隔离态并阻断调用，待管理员复审。`;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        "SELECT lifecycle_state FROM gateway.mcp_tools WHERE id = $1 FOR UPDATE",
        [params.toolId],
      );
      const prevState = (rows[0]?.lifecycle_state as string | undefined) ?? "published";
      await client.query(
        `UPDATE gateway.mcp_tools
            SET lifecycle_state = 'quarantined',
                drifted_schema_hash = $2,
                drifted_snapshot_json = $3::jsonb,
                quality_grade = 'blocked',
                version = version + 1,
                updated_at = NOW()
          WHERE id = $1`,
        [params.toolId, params.driftedHash, JSON.stringify(params.driftedSnapshot)],
      );

      if (prevState !== "quarantined") {
        await client.query(
          `INSERT INTO gateway.lifecycle_events (
             server_id, tool_id, from_state, to_state, prev_schema_hash, next_schema_hash, reason, operator_label
           ) VALUES ($1, $2, $3, 'quarantined', $4, $5, '检测到远端 Schema 指纹未授权变更 (Rug Pull)', 'gateway-guard')`,
          [params.serverId, params.toolId, prevState, params.lockedHash, params.driftedHash],
        );
        await client.query(
          `INSERT INTO gateway.security_alerts (
             id, tenant_id, server_id, tool_id, server_slug, tool_name,
             alert_kind, severity, message, diff_payload_json, status
           ) VALUES ($1, $2, $3, $4, $5, $6, 'rug_pull_drift', 'critical', $7, $8::jsonb, 'open')`,
          [
            randomUUID(),
            params.tenantId,
            params.serverId,
            params.toolId,
            params.serverSlug,
            params.remoteToolName,
            alertMessage,
            JSON.stringify({
              lockedHash: params.lockedHash,
              driftedHash: params.driftedHash,
              lockedSnapshot: params.lockedSnapshot,
              driftedSnapshot: params.driftedSnapshot,
            }),
          ],
        );
      }
      await client.query("COMMIT");
      this.invalidateCache();
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async transitionToolLifecycle(params: {
    toolId: string;
    targetState: LifecycleState;
    reason: string;
    replacementTool?: string | null;
    resignDriftedSchema?: boolean;
    operatorUserId: string;
    operatorLabel: string;
    actorTenantId?: string;
  }): Promise<{ prevState: LifecycleState; nextState: LifecycleState; recentActiveCalls: number }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT t.*, s.owner_tenant_id AS server_owner_tenant_id, s.scope_level AS server_scope_level
           FROM gateway.mcp_tools t
           JOIN gateway.mcp_servers s ON s.id = t.server_id
          WHERE t.id = $1
          FOR UPDATE OF t`,
        [params.toolId],
      );
      const row = rows[0];
      if (!row) throw new Error("目标工具不存在");
      if (
        params.actorTenantId &&
        row.server_scope_level !== "platform_public" &&
        row.server_owner_tenant_id !== null &&
        row.server_owner_tenant_id !== params.actorTenantId
      ) {
        throw new Error("无权变更非本租户所属工具的生命周期");
      }
      const prevState = row.lifecycle_state as LifecycleState;
      if (
        prevState !== params.targetState &&
        !VALID_LIFECYCLE_TRANSITIONS[prevState]?.has(params.targetState)
      ) {
        throw new Error(`不允许从 ${prevState} 直接流转至 ${params.targetState}`);
      }

      const activeRes = await client.query(
        `SELECT count(*)::int AS cnt
           FROM gateway.tool_audit_log
          WHERE tool_name = $1 AND occurred_at >= NOW() - INTERVAL '5 minutes'`,
        [row.namespaced_name],
      );
      const recentActiveCalls = Number(activeRes.rows[0]?.cnt ?? 0);

      let nextApprovedHash = row.approved_schema_hash as string;
      let nextApprovedSnapshot = row.approved_snapshot_json as Record<string, unknown>;
      if (params.resignDriftedSchema && row.drifted_schema_hash && row.drifted_snapshot_json) {
        const reEval = evaluateStaticToolQuality(
          row.drifted_snapshot_json as UpstreamToolDescriptor,
        );
        if (reEval.qualityGrade === "blocked" && params.targetState === "published") {
          throw new Error("漂移后的契约命中高危防投毒规则或评分不足，禁止重签直接发布");
        }
        nextApprovedHash = row.drifted_schema_hash as string;
        nextApprovedSnapshot = row.drifted_snapshot_json as Record<string, unknown>;
      } else if (
        prevState === "quarantined" &&
        params.targetState === "published" &&
        row.drifted_schema_hash
      ) {
        // Restoring to published requires upstream drift resolved or explicit re-sign
        nextApprovedHash = row.approved_schema_hash as string;
      }

      await client.query(
        `UPDATE gateway.mcp_tools
            SET lifecycle_state = $2::varchar,
                replacement_tool = COALESCE($3, replacement_tool),
                approved_schema_hash = $4,
                approved_snapshot_json = $5::jsonb,
                drifted_schema_hash = CASE WHEN $6::boolean THEN NULL ELSE drifted_schema_hash END,
                drifted_snapshot_json = CASE WHEN $6::boolean THEN NULL ELSE drifted_snapshot_json END,
                quality_grade = CASE WHEN $2::varchar = 'published' THEN 'healthy' ELSE quality_grade END,
                version = version + 1,
                updated_at = NOW()
          WHERE id = $1`,
        [
          params.toolId,
          params.targetState,
          params.replacementTool ?? null,
          nextApprovedHash,
          JSON.stringify(nextApprovedSnapshot),
          Boolean(
            params.resignDriftedSchema ||
            params.targetState === "published" ||
            params.targetState === "retired",
          ),
        ],
      );

      await client.query(
        `INSERT INTO gateway.lifecycle_events (
           server_id, tool_id, from_state, to_state, prev_schema_hash, next_schema_hash,
           reason, operator_user_id, operator_label
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          row.server_id,
          params.toolId,
          prevState,
          params.targetState,
          row.approved_schema_hash,
          nextApprovedHash,
          params.reason,
          params.operatorUserId,
          params.operatorLabel,
        ],
      );

      if (params.targetState === "published" || params.targetState === "retired") {
        await client.query(
          `UPDATE gateway.security_alerts
              SET status = 'resolved', resolved_by_user_id = $2, resolved_at = NOW()
            WHERE tool_id = $1 AND status = 'open'`,
          [params.toolId, params.operatorUserId],
        );
      }

      await client.query("COMMIT");
      this.invalidateCache();
      return { prevState, nextState: params.targetState, recentActiveCalls };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async recordTelemetry(
    toolId: string,
    sample: { ok: boolean; timeout?: boolean; invalidArgs?: boolean; latencyMs: number },
  ): Promise<void> {
    const state = await this.ensureLoaded();
    const current = state.tools.find((t) => t.id === toolId);
    const prev = current?.telemetry ?? {
      calls: 0,
      errors: 0,
      timeouts: 0,
      invalidArgs: 0,
      latenciesMs: [],
    };
    const next: ToolTelemetrySnapshot = {
      calls: (prev.calls || 0) + 1,
      errors: (prev.errors || 0) + (!sample.ok && !sample.timeout ? 1 : 0),
      timeouts: (prev.timeouts || 0) + (sample.timeout ? 1 : 0),
      invalidArgs: (prev.invalidArgs || 0) + (sample.invalidArgs ? 1 : 0),
      latenciesMs: [...(prev.latenciesMs ?? []).slice(-199), Number(sample.latencyMs.toFixed(1))],
    };
    const summary = summarizeRuntimeTelemetry(
      current?.staticQualityScore ?? 85,
      current?.qualityGrade ?? "healthy",
      next,
    );
    await this.pool.query(
      `UPDATE gateway.mcp_tools
          SET telemetry_json = $2::jsonb,
              quality_grade = CASE WHEN lifecycle_state = 'quarantined' THEN 'blocked' ELSE $3 END
        WHERE id = $1`,
      [toolId, JSON.stringify(next), summary.qualityGrade],
    );
    if (current) {
      current.telemetry = next;
      if (current.lifecycleState !== "quarantined") {
        current.qualityGrade = summary.qualityGrade;
      }
    }
  }

  async listAllForConsole(tenantId: string) {
    const state = await this.ensureLoaded();
    const servers = [...state.servers.values()].filter(
      (s) =>
        s.scopeLevel === "platform_public" ||
        s.ownerTenantId === null ||
        s.ownerTenantId === tenantId,
    );
    const visibleServerIds = new Set(servers.map((s) => s.id));
    const tools = state.tools
      .filter((t) => visibleServerIds.has(t.serverId))
      .map((t) => {
        const bound = this.bindTenantPolicy(t, tenantId);
        const runtime = summarizeRuntimeTelemetry(
          bound.staticQualityScore,
          bound.qualityGrade,
          bound.telemetry,
        );
        return { ...bound, runtime };
      });
    return { servers, tools };
  }

  async upsertPolicy(params: {
    tenantId: string;
    serverId: string;
    remoteName: string;
    allowedRoles: string[];
    requiredScopes: string[];
    riskTierOverride: RiskTier | null;
    abacRules: Record<string, unknown>;
    operatorUserId: string;
  }): Promise<void> {
    const srvCheck = await this.pool.query(
      `SELECT scope_level, owner_tenant_id
         FROM gateway.mcp_servers
        WHERE id = $1`,
      [params.serverId],
    );
    const srv = srvCheck.rows[0];
    if (
      !srv ||
      (srv.scope_level !== "platform_public" &&
        srv.owner_tenant_id !== null &&
        srv.owner_tenant_id !== params.tenantId)
    ) {
      throw new Error("目标服务不存在或不属于当前租户治理范围");
    }
    await this.pool.query(
      `INSERT INTO gateway.mcp_tool_policies (
         id, tenant_id, server_id, remote_name, allowed_roles,
         required_scopes, risk_tier_override, abac_rules_json, updated_by_user_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
       ON CONFLICT (tenant_id, server_id, remote_name) DO UPDATE
         SET allowed_roles = EXCLUDED.allowed_roles,
             required_scopes = EXCLUDED.required_scopes,
             risk_tier_override = EXCLUDED.risk_tier_override,
             abac_rules_json = EXCLUDED.abac_rules_json,
             updated_by_user_id = EXCLUDED.updated_by_user_id,
             updated_at = NOW()`,
      [
        randomUUID(),
        params.tenantId,
        params.serverId,
        params.remoteName,
        params.allowedRoles,
        params.requiredScopes,
        params.riskTierOverride,
        JSON.stringify(params.abacRules),
        params.operatorUserId,
      ],
    );
    this.invalidateCache();
  }
}
