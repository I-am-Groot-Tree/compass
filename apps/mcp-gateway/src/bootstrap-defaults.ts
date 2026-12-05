import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { GLOBAL_POLICY_TENANT, type RiskTier } from "./governance/registry-store.ts";
import {
  buildSafeNamespacedToolName,
  evaluateStaticToolQuality,
  type UpstreamToolDescriptor,
} from "./governance/quality-scanner.ts";
import type { CredentialVault } from "./security/credential-vault.ts";
import {
  BUILTIN_DASHBOARD_SECRET,
  BUILTIN_DASHBOARD_SERVER_ID,
  BUILTIN_DASHBOARD_SLUG,
  COMPASS_DASHBOARD_TOOLS,
} from "./upstreams/compass-dashboard-server.ts";
import {
  BUILTIN_PROFILING_SECRET,
  BUILTIN_PROFILING_SERVER_ID,
  BUILTIN_PROFILING_SLUG,
  DATA_PROFILING_TOOLS,
} from "./upstreams/data-profiling-server.ts";
import {
  BUILTIN_MARKETING_SECRET,
  BUILTIN_MARKETING_SERVER_ID,
  BUILTIN_MARKETING_SLUG,
  getMarketingOpsTools,
} from "./upstreams/marketing-ops-server.ts";

export const YUANSHAN_TENANT_ID = "99500000-0000-4000-8000-000000000010";
export const YUANSHAN_ZWS_ID = "99500000-0000-4000-8000-000000000020";
export const YUANSHAN_EAST_WS_ID = "99500000-0000-4000-8000-000000000021";

interface PresetServerSeed {
  id: string;
  slug: string;
  name: string;
  summary: string;
  scopeLevel: "platform_public" | "tenant_shared";
  ownerTenantId: string | null;
  endpointPath: string;
  secret: string;
  tools: Array<{
    descriptor: UpstreamToolDescriptor;
    riskTier: RiskTier;
    domainTags: string[];
    uiResourceUri?: string | null;
    allowedRoles: string[];
    requiredScopes: string[];
    abacRules: Record<string, unknown>;
  }>;
}

export async function seedBuiltinDataScenarioServers(
  pool: Pool,
  vault: CredentialVault,
  gatewayBaseUrl: string,
): Promise<{ seededServers: number; seededTools: number }> {
  const base = gatewayBaseUrl.replace(/\/+$/, "");
  const marketingTools = getMarketingOpsTools(false);

  const presets: PresetServerSeed[] = [
    {
      id: BUILTIN_DASHBOARD_SERVER_ID,
      slug: BUILTIN_DASHBOARD_SLUG,
      name: "通用动态看板 MCP 服务",
      summary:
        "将 Compass 动态经营看板能力封装为通用标准 MCP Server 对外暴露，支持列表、规格查询、动态看板生成与内嵌交互视图。",
      scopeLevel: "platform_public",
      ownerTenantId: null,
      endpointPath: `${base}/internal/upstreams/compass-dynamic-dashboard/mcp`,
      secret: BUILTIN_DASHBOARD_SECRET,
      tools: [
        {
          descriptor: COMPASS_DASHBOARD_TOOLS[0],
          riskTier: "L1_read_only",
          domainTags: ["dashboard", "看板", "overview", "经营"],
          allowedRoles: ["analyst", "viewer", "ops_manager", "admin"],
          requiredScopes: [],
          abacRules: { enforceCallerTenant: true },
        },
        {
          descriptor: COMPASS_DASHBOARD_TOOLS[1],
          riskTier: "L1_read_only",
          domainTags: ["dashboard", "看板", "spec", "指标"],
          allowedRoles: ["analyst", "viewer", "ops_manager", "admin"],
          requiredScopes: [],
          abacRules: { enforceCallerTenant: true },
        },
        {
          descriptor: COMPASS_DASHBOARD_TOOLS[2],
          riskTier: "L2_governed_auto",
          domainTags: ["dashboard", "看板", "create", "配置"],
          allowedRoles: ["analyst", "ops_manager", "admin"],
          requiredScopes: [],
          abacRules: { enforceCallerTenant: true },
        },
        {
          descriptor: COMPASS_DASHBOARD_TOOLS[3],
          riskTier: "L1_read_only",
          domainTags: ["dashboard", "看板", "mcp_app", "可视化"],
          uiResourceUri: "ui://compass-dashboard/viewer",
          allowedRoles: ["analyst", "viewer", "ops_manager", "admin"],
          requiredScopes: [],
          abacRules: { enforceCallerTenant: true },
        },
      ],
    },
    {
      id: BUILTIN_PROFILING_SERVER_ID,
      slug: BUILTIN_PROFILING_SLUG,
      name: "数据探查与异常诊断 MCP 服务",
      summary: "面向电商零售经营数据的数据集画像探查、多维毛利异动下钻及内嵌交互探索微应用。",
      scopeLevel: "platform_public",
      ownerTenantId: null,
      endpointPath: `${base}/internal/upstreams/data-profiling-bi/mcp`,
      secret: BUILTIN_PROFILING_SECRET,
      tools: [
        {
          descriptor: DATA_PROFILING_TOOLS[0],
          riskTier: "L1_read_only",
          domainTags: ["profiling", "探查", "数据质量", "基线"],
          allowedRoles: ["analyst", "ops_manager", "admin"],
          requiredScopes: [],
          abacRules: { enforceCallerTenant: true },
        },
        {
          descriptor: DATA_PROFILING_TOOLS[1],
          riskTier: "L1_read_only",
          domainTags: ["profiling", "下钻", "毛利率", "异动", "归因"],
          allowedRoles: ["analyst", "ops_manager", "admin"],
          requiredScopes: [],
          abacRules: {
            enforceCallerTenant: true,
            fieldRules: { region: { in: ["east"] } },
          },
        },
        {
          descriptor: DATA_PROFILING_TOOLS[2],
          riskTier: "L1_read_only",
          domainTags: ["profiling", "下钻", "毛利率", "mcp_app", "交互探索"],
          uiResourceUri: "ui://data-explorer/metric-drilldown",
          allowedRoles: ["analyst", "ops_manager", "admin"],
          requiredScopes: [],
          abacRules: {
            enforceCallerTenant: true,
            fieldRules: { region: { in: ["east"] } },
          },
        },
      ],
    },
    {
      id: BUILTIN_MARKETING_SERVER_ID,
      slug: BUILTIN_MARKETING_SLUG,
      name: "营销投放与运维工单协同 MCP 服务",
      summary:
        "全渠道营销投放 ROI 只读查询，以及受参数级 ABAC 与持久人工审批保护的高风险预算调整与协同工单写操作。",
      scopeLevel: "tenant_shared",
      ownerTenantId: YUANSHAN_TENANT_ID,
      endpointPath: `${base}/internal/upstreams/omni-marketing-ops/mcp`,
      secret: BUILTIN_MARKETING_SECRET,
      tools: [
        {
          descriptor: marketingTools[0],
          riskTier: "L1_read_only",
          domainTags: ["marketing", "投放", "直播", "ROI"],
          allowedRoles: ["analyst", "ops_manager", "admin"],
          requiredScopes: [],
          abacRules: {
            enforceCallerTenant: true,
            fieldRules: { region: { in: ["east"] } },
          },
        },
        {
          descriptor: marketingTools[1],
          riskTier: "L3_hitl_write",
          domainTags: ["marketing", "预算", "调整", "高风险写"],
          allowedRoles: ["ops_manager", "admin"],
          requiredScopes: [],
          abacRules: {
            enforceCallerTenant: true,
            fieldRules: {
              region: { in: ["east"] },
              budget_delta: { maxAbs: 50000 },
            },
          },
        },
        {
          descriptor: marketingTools[2],
          riskTier: "L3_hitl_write",
          domainTags: ["ops", "工单", "协同", "高风险写"],
          allowedRoles: ["ops_manager", "admin"],
          requiredScopes: [],
          abacRules: {
            enforceCallerTenant: true,
            fieldRules: {
              priority: { in: ["P1", "P2"] },
            },
          },
        },
      ],
    },
  ];

  let seededServers = 0;
  let seededTools = 0;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const srv of presets) {
      const sealed = vault.sealSecret(srv.secret);
      const existing = await client.query("SELECT id FROM gateway.mcp_servers WHERE id = $1", [
        srv.id,
      ]);
      if (existing.rows.length === 0) {
        await client.query(
          `INSERT INTO gateway.mcp_servers (
             id, slug, name, summary, scope_level, owner_tenant_id,
             source_kind, endpoint, auth_type, credential_ciphertext,
             credential_hint, lifecycle_state, max_inflight, timeout_ms
           ) VALUES ($1,$2,$3,$4,$5,$6,'builtin_data',$7,'bearer',$8,$9,'published',8,15000)`,
          [
            srv.id,
            srv.slug,
            srv.name,
            srv.summary,
            srv.scopeLevel,
            srv.ownerTenantId,
            srv.endpointPath,
            sealed.ciphertext,
            sealed.hint,
          ],
        );
        await client.query(
          `INSERT INTO gateway.lifecycle_events (
             server_id, from_state, to_state, reason, operator_label
           ) VALUES ($1, NULL, 'published', '系统预置默认数据场景 MCP Server', 'seed')`,
          [srv.id],
        );
        seededServers += 1;
      } else {
        await client.query(
          `UPDATE gateway.mcp_servers
              SET endpoint = $2,
                  credential_ciphertext = $3,
                  credential_hint = $4,
                  updated_at = NOW()
            WHERE id = $1`,
          [srv.id, srv.endpointPath, sealed.ciphertext, sealed.hint],
        );
      }

      for (const t of srv.tools) {
        const quality = evaluateStaticToolQuality(t.descriptor);
        const namespacedName = buildSafeNamespacedToolName(srv.slug, t.descriptor.name);
        const existingTool = await client.query(
          "SELECT id FROM gateway.mcp_tools WHERE server_id = $1 AND remote_name = $2",
          [srv.id, t.descriptor.name],
        );
        if (existingTool.rows.length === 0) {
          const toolId = randomUUID();
          await client.query(
            `INSERT INTO gateway.mcp_tools (
               id, server_id, remote_name, namespaced_name, description,
               input_schema, output_schema, annotations_json, ui_resource_uri,
               domain_tags, risk_tier, lifecycle_state, approved_schema_hash,
               approved_snapshot_json, static_quality_score, poisoning_findings_json,
               quality_grade
             ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,'published',$12,$13::jsonb,$14,$15::jsonb,$16)`,
            [
              toolId,
              srv.id,
              t.descriptor.name,
              namespacedName,
              (t.descriptor.description ?? "").trim(),
              JSON.stringify(t.descriptor.inputSchema),
              t.descriptor.outputSchema ? JSON.stringify(t.descriptor.outputSchema) : null,
              JSON.stringify(t.descriptor.annotations ?? {}),
              t.uiResourceUri ?? null,
              t.domainTags,
              t.riskTier,
              quality.schemaHash,
              JSON.stringify(quality.canonicalSnapshot),
              quality.score,
              JSON.stringify(quality.findings),
              quality.qualityGrade,
            ],
          );
          seededTools += 1;
        }

        const policyTenant = srv.ownerTenantId ?? GLOBAL_POLICY_TENANT;
        await client.query(
          `INSERT INTO gateway.mcp_tool_policies (
             id, tenant_id, server_id, remote_name, allowed_roles, required_scopes, abac_rules_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
           ON CONFLICT (tenant_id, server_id, remote_name) DO NOTHING`,
          [
            randomUUID(),
            policyTenant,
            srv.id,
            t.descriptor.name,
            t.allowedRoles,
            t.requiredScopes,
            JSON.stringify(t.abacRules),
          ],
        );
      }

      for (const wsId of [YUANSHAN_ZWS_ID, YUANSHAN_EAST_WS_ID]) {
        await client.query(
          `INSERT INTO gateway.workspace_bindings (tenant_id, workspace_id, server_id, enabled, loading_mode)
           VALUES ($1, $2, $3, true, 'auto')
           ON CONFLICT (tenant_id, workspace_id, server_id) DO NOTHING`,
          [YUANSHAN_TENANT_ID, wsId, srv.id],
        );
      }
    }
    await client.query("COMMIT");
    return { seededServers, seededTools };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
