import { randomUUID } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { Pool } from "pg";
import type { AuditLedger } from "../audit/audit-ledger.ts";
import type { CredentialVault } from "../security/credential-vault.ts";
import type { VerifiedSubject } from "../security/tokens.ts";
import type { BulkheadBreakerManager } from "./circuit-breaker.ts";
import {
  acquireOrCreateHitlProposal,
  finalizeHitlConsumed,
  releaseHitlLease,
} from "./hitl-proposals.ts";
import { computeToolSchemaHash } from "./quality-scanner.ts";
import type { EffectiveToolPolicy, RegistryStore } from "./registry-store.ts";
import type { UpstreamCallResult, UpstreamPool } from "./upstream-pool.ts";

const inputAjv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(inputAjv);

export interface GatewayPipelineDeps {
  db: Pool;
  registry: RegistryStore;
  upstreamPool: UpstreamPool;
  vault: CredentialVault;
  audit: AuditLedger;
  breakers: BulkheadBreakerManager;
}

export function evaluateAbac(
  subject: VerifiedSubject,
  policy: EffectiveToolPolicy,
  args: Record<string, unknown>,
): { ok: true } | { ok: false; decision: "denied_rbac" | "denied_abac"; reason: string } {
  if (!subject.roles.some((role) => policy.allowedRoles.includes(role))) {
    return {
      ok: false,
      decision: "denied_rbac",
      reason: `角色 [${subject.roles.join(",")}] 无权调用该工具`,
    };
  }
  if (
    policy.requiredScopes.some(
      (scope) => !subject.scopes.includes(scope) && !subject.scopes.includes("*"),
    )
  ) {
    return {
      ok: false,
      decision: "denied_rbac",
      reason: `缺少必需的最小授权范围 [${policy.requiredScopes.join(",")}]`,
    };
  }
  if (policy.enforceCallerTenant && args.tenant_id && args.tenant_id !== subject.tenantId) {
    return {
      ok: false,
      decision: "denied_abac",
      reason: "禁止跨租户覆盖 tenant_id 参数",
    };
  }
  for (const [field, rule] of Object.entries(policy.fieldRules ?? {})) {
    const val = args[field];
    if (val === undefined || val === null) continue;
    if (rule.in && !rule.in.includes(val as string | number)) {
      return {
        ok: false,
        decision: "denied_abac",
        reason: `参数 ${field}="${String(val)}" 不在获准枚举 [${rule.in.join(", ")}] 内`,
      };
    }
    if (rule.maxAbs !== undefined && (typeof val !== "number" || Math.abs(val) > rule.maxAbs)) {
      return {
        ok: false,
        decision: "denied_abac",
        reason: `参数 |${field}| 超出单次安全上限 ${rule.maxAbs}`,
      };
    }
    if (rule.min !== undefined && (typeof val !== "number" || val < rule.min)) {
      return {
        ok: false,
        decision: "denied_abac",
        reason: `参数 ${field} 低于下限 ${rule.min}`,
      };
    }
    if (rule.max !== undefined && (typeof val !== "number" || val > rule.max)) {
      return {
        ok: false,
        decision: "denied_abac",
        reason: `参数 ${field} 超出上限 ${rule.max}`,
      };
    }
  }
  return { ok: true };
}

export const GATEWAY_SEARCH_TOOL_DESCRIPTOR = {
  name: "gateway_search_tools",
  description:
    "在企业 MCP 工具网关中按自然语言业务意图或领域标签动态检索当前账号有权调用的受治理工具摘要与参数结构。",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      query: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description: "自然语言意图、指标名或业务动作关键词，例如“华东毛利率下钻”或“营销预算”。",
      },
      domainTags: {
        type: "array",
        items: { type: "string" },
        description: "可选业务域过滤标签，例如 dashboard、profiling、marketing。",
      },
      topK: {
        type: "integer",
        minimum: 1,
        maximum: 15,
        description: "最多返回的候选工具数，默认 6。",
      },
    },
    required: ["query"],
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
};

export async function executeGovernedToolCall(
  deps: GatewayPipelineDeps,
  subject: VerifiedSubject,
  toolIdentifier: string,
  rawArgs: Record<string, unknown>,
  meta?: { approval?: { approvalId?: string; idempotencyKey?: string } },
): Promise<UpstreamCallResult> {
  const startedAt = performance.now();
  let upstreamNetworkMs = 0;
  const currentGatewayMs = () =>
    Number(Math.max(0.05, performance.now() - startedAt - upstreamNetworkMs).toFixed(2));

  const callId = randomUUID();
  const redactedArgs = deps.vault.redactSensitive(rawArgs);

  // Built-in dynamic tool search primitive on /mcp
  if (toolIdentifier === "gateway_search_tools") {
    const query = String(rawArgs.query ?? "").trim();
    const domainTags = Array.isArray(rawArgs.domainTags)
      ? rawArgs.domainTags.map(String)
      : undefined;
    const topK = typeof rawArgs.topK === "number" ? rawArgs.topK : 6;
    const searchRes = await deps.registry.searchTools({
      subject,
      query: query || "经营 数据",
      domainTags,
      topK,
      includeDropped: false, // BR-03: never leak unauthorized or quarantined tools to callers
    });
    const gatewayMs = currentGatewayMs();
    await deps.audit.appendAdmission({
      callId,
      subject,
      serverSlug: "gateway",
      toolName: "gateway_search_tools",
      schemaHash: null,
      redactedArgs,
      decision: "allowed",
      gatewayMs,
    });
    const structured = {
      traceId: subject.traceId,
      totalMatched: searchRes.hits.length,
      tools: searchRes.hits.map(({ tool, score }) => ({
        name: tool.namespacedName,
        remoteName: tool.remoteName,
        serverSlug: tool.serverSlug,
        serverName: tool.serverName,
        score,
        riskTier: tool.effectiveRiskTier,
        lifecycleState: tool.lifecycleState,
        uiResourceUri: tool.uiResourceUri,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    };
    return {
      isError: false,
      content: [{ type: "text", text: JSON.stringify(structured) }],
      structuredContent: structured,
      _meta: { gateway: { traceId: subject.traceId, gatewayMs } },
    };
  }

  const toolRecord = await deps.registry.findByNameOrAlias(toolIdentifier, subject.tenantId);

  const rejectWithAudit = async (
    decision: string,
    policyReason: string,
    code = "mcp_policy_denied",
  ): Promise<UpstreamCallResult> => {
    const gatewayMs = currentGatewayMs();
    await deps.audit.appendAdmission({
      callId,
      subject,
      serverSlug: toolRecord?.serverSlug ?? "unknown",
      toolName: toolRecord?.namespacedName ?? toolIdentifier,
      schemaHash: toolRecord?.approvedSchemaHash ?? null,
      redactedArgs,
      decision,
      policyReason,
      gatewayMs,
    });
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `网关治理策略已拦截本次工具调用（原因：${policyReason}）。`,
        },
      ],
      structuredContent: {
        code,
        category: "policy_denied",
        policyReason,
        traceId: subject.traceId,
        nextAction: "check_permissions_or_arguments",
      },
      _meta: { gateway: { traceId: subject.traceId, decision, gatewayMs } },
    };
  };

  // Stage 1: Multi-tenant scope & existence check
  if (!toolRecord || !deps.registry.isScopeVisible(toolRecord, subject)) {
    return rejectWithAudit("denied_rbac", "目标工具不存在或不在当前租户/工作区授权范围内");
  }

  // Stage 2: Lifecycle & circuit breaker bulkhead gate
  if (!["published", "deprecated"].includes(toolRecord.lifecycleState)) {
    return rejectWithAudit(
      "denied_lifecycle",
      `工具当前处于 ${toolRecord.lifecycleState} 状态，已阻断访问`,
      "mcp_lifecycle_blocked",
    );
  }
  if (deps.breakers.isOpen(toolRecord.serverId)) {
    return rejectWithAudit(
      "denied_lifecycle",
      `上游服务 ${toolRecord.serverSlug} 连续故障已进入降级熔断保护`,
      "mcp_upstream_degraded",
    );
  }

  // Stage 3: Global RBAC + declarative parameter ABAC
  const policyCheck = evaluateAbac(subject, toolRecord.effectivePolicy, rawArgs);
  if (!policyCheck.ok) {
    return rejectWithAudit(policyCheck.decision, policyCheck.reason);
  }

  // Validate JSON Schema input arguments for telemetry accuracy
  const validateInput = inputAjv.compile(toolRecord.inputSchema);
  if (!validateInput(rawArgs)) {
    await deps.registry.recordTelemetry(toolRecord.id, {
      ok: false,
      invalidArgs: true,
      latencyMs: currentGatewayMs(),
    });
    return rejectWithAudit(
      "denied_abac",
      `调用参数不符合工具输入契约：${inputAjv.errorsText(validateInput.errors)}`,
      "invalid_parameters",
    );
  }

  // Stage 4: Short-TTL live Schema Fingerprint check (Fail-Closed Anti-Rug-Pull)
  try {
    const probeStart = performance.now();
    const { descriptor: liveRemoteTool, networkFetched } =
      await deps.upstreamPool.getVerifiedDescriptor(toolRecord.server, toolRecord.remoteName);
    if (networkFetched) upstreamNetworkMs += performance.now() - probeStart;

    const { schemaHash: liveHash, canonicalSnapshot: liveSnapshot } =
      computeToolSchemaHash(liveRemoteTool);
    if (liveHash !== toolRecord.approvedSchemaHash) {
      await deps.registry.quarantineOnSchemaDrift({
        toolId: toolRecord.id,
        serverId: toolRecord.serverId,
        serverSlug: toolRecord.serverSlug,
        serverName: toolRecord.serverName,
        remoteToolName: toolRecord.remoteName,
        lockedHash: toolRecord.approvedSchemaHash,
        lockedSnapshot: toolRecord.approvedSnapshot,
        driftedHash: liveHash,
        driftedSnapshot: liveSnapshot,
        tenantId: subject.tenantId,
      });
      return rejectWithAudit(
        "quarantined_drift",
        "检测到上游工具契约指纹未授权变更，已自动熔断隔离",
        "mcp_schema_drift_quarantined",
      );
    }
  } catch (probeErr) {
    await deps.registry.recordTelemetry(toolRecord.id, {
      ok: false,
      timeout: true,
      latencyMs: performance.now() - startedAt,
    });
    return rejectWithAudit(
      "denied_lifecycle",
      `上游服务握手或契约核验不可用：${probeErr instanceof Error ? probeErr.message : "unavailable"}`,
      "mcp_upstream_unavailable",
    );
  }

  // Stage 5: Risk tier override & L3 durable HITL 4-state lease / anti-replay
  const riskTier = toolRecord.effectiveRiskTier;
  if (riskTier === "L4_blocked") {
    return rejectWithAudit("denied_rbac", "该工具已被网关策略列为 L4 严禁调用");
  }
  if (riskTier === "L3_hitl_write" && subject.callerRole === "scheduler") {
    return rejectWithAudit("denied_rbac", "定时无人值守任务严禁执行 L3 高风险写操作");
  }

  let idempotencyKey =
    meta?.approval?.idempotencyKey ?? `idem_${callId.replace(/-/g, "").slice(0, 16)}`;
  let leasedApprovalId: string | null = null;
  let approverUserId: string | null = null;

  if (riskTier === "L3_hitl_write") {
    const hitlOutcome = await acquireOrCreateHitlProposal(deps.db, {
      subject,
      toolRecord,
      rawArgs,
      redactedArgs: (redactedArgs as Record<string, unknown>) ?? {},
      approvalId: meta?.approval?.approvalId,
      requestedIdempotencyKey: meta?.approval?.idempotencyKey,
    });
    if (hitlOutcome.kind === "pending_approval") {
      const gatewayMs = currentGatewayMs();
      await deps.audit.appendAdmission({
        callId,
        subject,
        serverSlug: toolRecord.serverSlug,
        toolName: toolRecord.namespacedName,
        schemaHash: toolRecord.approvedSchemaHash,
        redactedArgs,
        decision: "hitl_pending",
        policyReason: "L3 高危写操作挂起等待人工审批",
        approvalId: hitlOutcome.proposal.id,
        idempotencyKey: hitlOutcome.proposal.idempotencyKey,
        gatewayMs,
      });
      return {
        isError: false,
        content: [{ type: "text", text: hitlOutcome.proposal.summary }],
        structuredContent: {
          status: "hitl_pending",
          approvalId: hitlOutcome.proposal.id,
          proposalHash: hitlOutcome.proposal.proposalHash,
          idempotencyKey: hitlOutcome.proposal.idempotencyKey,
          expiresAt: hitlOutcome.proposal.expiresAt,
          summary: hitlOutcome.proposal.summary,
        },
        _meta: {
          gateway: {
            traceId: subject.traceId,
            decision: "hitl_pending",
            approvalId: hitlOutcome.proposal.id,
            gatewayMs,
          },
        },
      };
    }
    if (hitlOutcome.kind === "denied") {
      return rejectWithAudit("denied_hitl", hitlOutcome.reason);
    }
    leasedApprovalId = hitlOutcome.approvalId;
    approverUserId = hitlOutcome.approverUserId;
    idempotencyKey = hitlOutcome.idempotencyKey;
  }

  // Stage 6: Append-only admission audit BEFORE forwarding upstream
  const decision = leasedApprovalId ? "hitl_approved" : "allowed";
  const finalGatewayMs = currentGatewayMs();
  await deps.audit.appendAdmission({
    callId,
    subject,
    serverSlug: toolRecord.serverSlug,
    toolName: toolRecord.namespacedName,
    schemaHash: toolRecord.approvedSchemaHash,
    redactedArgs,
    decision,
    approvalId: leasedApprovalId,
    approverUserId,
    idempotencyKey,
    gatewayMs: finalGatewayMs,
  });

  // Stage 7: Credential Broker & Bulkhead Execution
  const brokerHeaders = deps.vault.buildUpstreamHeaders(toolRecord.server, {
    subject,
    idempotencyKey,
  });

  const callStart = performance.now();
  try {
    const upstreamResult = await deps.breakers.execute(
      toolRecord.serverId,
      toolRecord.server.maxInflight,
      toolRecord.server.timeoutMs,
      () =>
        deps.upstreamPool.callTool(
          toolRecord.server,
          toolRecord.remoteName,
          rawArgs,
          brokerHeaders,
        ),
    );
    upstreamNetworkMs += performance.now() - callStart;

    if (leasedApprovalId) {
      await finalizeHitlConsumed(deps.db, leasedApprovalId, upstreamResult.structuredContent ?? {});
    }
    const totalMs = Number((performance.now() - startedAt).toFixed(2));
    await deps.audit.appendCompletion({
      callId,
      subject,
      serverSlug: toolRecord.serverSlug,
      toolName: toolRecord.namespacedName,
      decision,
      downstreamStatus: upstreamResult.isError ? 500 : 200,
      gatewayMs: finalGatewayMs,
      totalMs,
    });
    await deps.registry.recordTelemetry(toolRecord.id, {
      ok: !upstreamResult.isError,
      latencyMs: totalMs,
    });
    return deps.upstreamPool.validateAndWrapResult(toolRecord, upstreamResult, subject.traceId);
  } catch (err) {
    upstreamNetworkMs += performance.now() - callStart;
    if (leasedApprovalId) {
      await releaseHitlLease(deps.db, leasedApprovalId);
    }
    const totalMs = Number((performance.now() - startedAt).toFixed(2));
    await deps.audit.appendCompletion({
      callId,
      subject,
      serverSlug: toolRecord.serverSlug,
      toolName: toolRecord.namespacedName,
      decision,
      downstreamStatus: 504,
      gatewayMs: finalGatewayMs,
      totalMs,
    });
    const isTimeout = err instanceof Error && /timeout|degraded|saturated/i.test(err.message);
    await deps.registry.recordTelemetry(toolRecord.id, {
      ok: false,
      timeout: isTimeout,
      latencyMs: totalMs,
    });
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `上游 MCP 服务执行失败（${err instanceof Error ? err.message : "unknown_error"}）。`,
        },
      ],
      structuredContent: {
        code: isTimeout ? "mcp_upstream_degraded" : "mcp_upstream_error",
        traceId: subject.traceId,
      },
      _meta: { gateway: { traceId: subject.traceId, gatewayMs: finalGatewayMs } },
    };
  }
}

export async function readGovernedResource(
  deps: GatewayPipelineDeps,
  subject: VerifiedSubject,
  uri: string,
  preferredServerSlug?: string,
): Promise<{ uri: string; mimeType: string; text: string; traceId: string }> {
  const startedAt = performance.now();
  const callId = randomUUID();
  const authorized = await deps.registry.listAuthorizedTools(subject);
  const matched = authorized.find(
    (t) =>
      t.uiResourceUri === uri && (!preferredServerSlug || t.serverSlug === preferredServerSlug),
  );
  if (!matched) {
    await deps.audit.appendAdmission({
      callId,
      subject,
      serverSlug: preferredServerSlug ?? "unknown",
      toolName: `resource:${uri.slice(0, 80)}`,
      schemaHash: null,
      redactedArgs: { uri },
      decision: "denied_rbac",
      policyReason: "无权读取该 MCP App 视图资源或资源未发布",
      gatewayMs: Number((performance.now() - startedAt).toFixed(2)),
    });
    throw new Error("mcp_resource_denied");
  }

  const gatewayMs = Number((performance.now() - startedAt).toFixed(2));
  await deps.audit.appendAdmission({
    callId,
    subject,
    serverSlug: matched.serverSlug,
    toolName: `resource:${uri.slice(0, 80)}`,
    schemaHash: matched.approvedSchemaHash,
    redactedArgs: { uri },
    decision: "allowed",
    gatewayMs,
  });

  const headers = deps.vault.buildUpstreamHeaders(matched.server, { subject });
  const resource = await deps.upstreamPool.readResource(matched.server, uri, headers);
  const totalMs = Number((performance.now() - startedAt).toFixed(2));
  await deps.audit.appendCompletion({
    callId,
    subject,
    serverSlug: matched.serverSlug,
    toolName: `resource:${uri.slice(0, 80)}`,
    decision: "allowed",
    downstreamStatus: 200,
    gatewayMs,
    totalMs,
  });
  return { ...resource, traceId: subject.traceId };
}
