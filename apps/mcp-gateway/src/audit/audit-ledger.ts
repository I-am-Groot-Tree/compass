import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { VerifiedSubject } from "../security/tokens.ts";

export interface AuditAdmissionInput {
  callId: string;
  subject: VerifiedSubject;
  serverSlug: string;
  toolName: string;
  schemaHash: string | null;
  redactedArgs: unknown;
  decision: string;
  policyReason?: string | null;
  approvalId?: string | null;
  approverUserId?: string | null;
  idempotencyKey?: string | null;
  gatewayMs: number;
}

export interface AuditCompletionInput {
  callId: string;
  subject: VerifiedSubject;
  serverSlug: string;
  toolName: string;
  decision: string;
  downstreamStatus: number;
  gatewayMs: number;
  totalMs: number;
}

export interface AuditQueryFilters {
  tenantId: string;
  workspaceId?: string;
  sourceKind?: string;
  decision?: string;
  query?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  // Prevent spreadsheet formula injection while preserving content readability
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export class AuditLedger {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async appendAdmission(input: AuditAdmissionInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO gateway.tool_audit_log (
         call_id, phase, trace_id, run_id, session_id, source_kind,
         tenant_id, workspace_id, actor_user_id, actor_label, actor_roles,
         server_slug, tool_name, schema_hash, redacted_args_json,
         decision, policy_reason, approval_id, approver_user_id,
         idempotency_key, gateway_ms
       ) VALUES (
         $1, 'admission', $2, $3, $4, $5,
         $6, $7, $8, $9, $10,
         $11, $12, $13, $14::jsonb,
         $15, $16, $17, $18,
         $19, $20
       )`,
      [
        input.callId,
        input.subject.traceId,
        input.subject.runId ?? null,
        input.subject.sessionId ?? null,
        input.subject.sourceKind,
        input.subject.tenantId,
        input.subject.workspaceId || null,
        input.subject.userId || null,
        input.subject.actorLabel,
        input.subject.roles,
        input.serverSlug,
        input.toolName,
        input.schemaHash,
        JSON.stringify(input.redactedArgs ?? {}),
        input.decision,
        input.policyReason ?? null,
        input.approvalId ?? null,
        input.approverUserId ?? null,
        input.idempotencyKey ?? null,
        input.gatewayMs,
      ],
    );
  }

  async appendCompletion(input: AuditCompletionInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO gateway.tool_audit_log (
         call_id, phase, trace_id, run_id, session_id, source_kind,
         tenant_id, workspace_id, actor_user_id, actor_label, actor_roles,
         server_slug, tool_name, decision, downstream_status, gateway_ms, total_ms
       ) VALUES (
         $1, 'completion', $2, $3, $4, $5,
         $6, $7, $8, $9, $10,
         $11, $12, $13, $14, $15, $16
       )`,
      [
        input.callId,
        input.subject.traceId,
        input.subject.runId ?? null,
        input.subject.sessionId ?? null,
        input.subject.sourceKind,
        input.subject.tenantId,
        input.subject.workspaceId || null,
        input.subject.userId || null,
        input.subject.actorLabel,
        input.subject.roles,
        input.serverSlug,
        input.toolName,
        input.decision,
        input.downstreamStatus,
        input.gatewayMs,
        input.totalMs,
      ],
    );
  }

  async appendExportEvent(params: {
    tenantId: string;
    workspaceId?: string;
    actorUserId: string;
    actorLabel: string;
    actorRoles: readonly string[];
    filters: Record<string, unknown>;
  }): Promise<string> {
    const traceId = `tr_exp_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    await this.pool.query(
      `INSERT INTO gateway.tool_audit_log (
         call_id, phase, trace_id, source_kind, tenant_id, workspace_id,
         actor_user_id, actor_label, actor_roles, server_slug, tool_name,
         redacted_args_json, decision, gateway_ms
       ) VALUES (
         $1, 'export', $2, 'admin_console', $3, $4,
         $5, $6, $7, 'gateway', 'audit.export_csv',
         $8::jsonb, 'audit_exported', 0.5
       )`,
      [
        randomUUID(),
        traceId,
        params.tenantId,
        params.workspaceId ?? null,
        params.actorUserId,
        params.actorLabel,
        params.actorRoles,
        JSON.stringify(params.filters),
      ],
    );
    return traceId;
  }

  async listEntries(filters: AuditQueryFilters) {
    const limit = Math.min(200, Math.max(1, filters.limit ?? 50));
    const values: unknown[] = [filters.tenantId];
    const predicates: string[] = ["a.tenant_id = $1", "a.phase IN ('admission', 'export')"];

    if (filters.workspaceId) {
      values.push(filters.workspaceId);
      predicates.push(`a.workspace_id = $${values.length}`);
    }
    if (filters.sourceKind) {
      values.push(filters.sourceKind);
      predicates.push(`a.source_kind = $${values.length}`);
    }
    if (filters.decision) {
      values.push(filters.decision);
      predicates.push(`a.decision = $${values.length}`);
    }
    if (filters.query && filters.query.trim()) {
      values.push(`%${filters.query.trim()}%`);
      const idx = values.length;
      predicates.push(
        `(a.trace_id ILIKE $${idx} OR a.tool_name ILIKE $${idx} OR a.actor_label ILIKE $${idx} OR a.server_slug ILIKE $${idx})`,
      );
    }
    if (filters.from) {
      values.push(filters.from);
      predicates.push(`a.occurred_at >= $${values.length}::timestamptz`);
    }
    if (filters.to) {
      values.push(filters.to);
      predicates.push(`a.occurred_at <= $${values.length}::timestamptz`);
    }
    if (filters.cursor && /^\d+$/.test(filters.cursor)) {
      values.push(Number(filters.cursor));
      predicates.push(`a.id < $${values.length}`);
    }

    const whereClause = predicates.join(" AND ");
    const countRes = await this.pool.query(
      `SELECT count(*)::int AS total FROM gateway.tool_audit_log a WHERE ${whereClause}`,
      values,
    );
    values.push(limit + 1);
    const { rows } = await this.pool.query(
      `SELECT a.id, a.call_id, a.phase, a.trace_id, a.run_id, a.session_id,
              a.source_kind, a.tenant_id, a.workspace_id, a.actor_user_id,
              a.actor_label, a.actor_roles, a.server_slug, a.tool_name,
              a.schema_hash, a.redacted_args_json, a.decision, a.policy_reason,
              a.approval_id, a.approver_user_id, a.idempotency_key,
              COALESCE(c.downstream_status, a.downstream_status) AS downstream_status,
              a.gateway_ms,
              COALESCE(c.total_ms, a.total_ms, a.gateway_ms) AS total_ms,
              a.occurred_at
         FROM gateway.tool_audit_log a
         LEFT JOIN LATERAL (
           SELECT downstream_status, total_ms
             FROM gateway.tool_audit_log c2
            WHERE c2.call_id = a.call_id AND c2.phase = 'completion'
            ORDER BY c2.id DESC
            LIMIT 1
         ) c ON true
        WHERE ${whereClause}
        ORDER BY a.id DESC
        LIMIT $${values.length}`,
      values,
    );

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const items = sliced.map((r) => ({
      id: String(r.id),
      callId: r.call_id as string,
      traceId: r.trace_id as string,
      runId: (r.run_id as string | null) ?? null,
      sessionId: (r.session_id as string | null) ?? null,
      sourceKind: r.source_kind as string,
      tenantId: r.tenant_id as string,
      workspaceId: (r.workspace_id as string | null) ?? null,
      actorUserId: (r.actor_user_id as string | null) ?? null,
      actorLabel: r.actor_label as string,
      actorRoles: (r.actor_roles as string[]) ?? [],
      serverSlug: r.server_slug as string,
      toolName: r.tool_name as string,
      schemaHash: (r.schema_hash as string | null) ?? null,
      redactedArgs: (r.redacted_args_json as Record<string, unknown>) ?? {},
      decision: r.decision as string,
      policyReason: (r.policy_reason as string | null) ?? null,
      approvalId: (r.approval_id as string | null) ?? null,
      approverUserId: (r.approver_user_id as string | null) ?? null,
      idempotencyKey: (r.idempotency_key as string | null) ?? null,
      downstreamStatus: (r.downstream_status as number | null) ?? null,
      gatewayMs: Number(r.gateway_ms ?? 0),
      totalMs: Number(r.total_ms ?? r.gateway_ms ?? 0),
      occurredAt: new Date(r.occurred_at as string).toISOString(),
    }));

    return {
      items,
      total: Number(countRes.rows[0]?.total ?? items.length),
      nextCursor: hasMore ? String(sliced.at(-1)?.id) : null,
    };
  }

  async exportCsv(
    filters: AuditQueryFilters,
    actor: { userId: string; label: string; roles: readonly string[] },
  ): Promise<string> {
    // BR-07 & AC-07: commit export audit event BEFORE returning CSV payload
    await this.appendExportEvent({
      tenantId: filters.tenantId,
      workspaceId: filters.workspaceId,
      actorUserId: actor.userId,
      actorLabel: actor.label,
      actorRoles: actor.roles,
      filters: {
        sourceKind: filters.sourceKind ?? null,
        decision: filters.decision ?? null,
        query: filters.query ?? null,
        from: filters.from ?? null,
        to: filters.to ?? null,
      },
    });
    const page = await this.listEntries({ ...filters, limit: 200 });
    const headers = [
      "occurred_at",
      "trace_id",
      "call_id",
      "source_kind",
      "workspace_id",
      "actor_label",
      "actor_roles",
      "server_slug",
      "tool_name",
      "schema_hash",
      "decision",
      "policy_reason",
      "approval_id",
      "idempotency_key",
      "downstream_status",
      "gateway_ms",
      "total_ms",
      "redacted_args_json",
    ];
    const lines = [headers.join(",")];
    for (const item of page.items) {
      lines.push(
        [
          item.occurredAt,
          item.traceId,
          item.callId,
          item.sourceKind,
          item.workspaceId ?? "",
          item.actorLabel,
          item.actorRoles.join("|"),
          item.serverSlug,
          item.toolName,
          item.schemaHash ?? "",
          item.decision,
          item.policyReason ?? "",
          item.approvalId ?? "",
          item.idempotencyKey ?? "",
          item.downstreamStatus ?? "",
          item.gatewayMs,
          item.totalMs,
          JSON.stringify(item.redactedArgs),
        ]
          .map(csvCell)
          .join(","),
      );
    }
    return lines.join("\n") + "\n";
  }

  async summary24h(tenantId?: string) {
    const values: unknown[] = [];
    const tenantFilter = tenantId ? "AND tenant_id = $1" : "";
    if (tenantId) values.push(tenantId);
    const { rows } = await this.pool.query(
      `SELECT count(*) FILTER (WHERE phase = 'admission')::int AS total_calls,
              count(*) FILTER (WHERE phase = 'admission' AND decision NOT IN ('allowed', 'hitl_approved', 'hitl_pending'))::int AS blocked_calls,
              COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY gateway_ms) FILTER (WHERE phase = 'admission'), 0)::numeric(8,2) AS p95_gateway_ms
         FROM gateway.tool_audit_log
        WHERE occurred_at >= NOW() - INTERVAL '24 hours' ${tenantFilter}`,
      values,
    );
    const row = rows[0] ?? {};
    const totalCalls = Number(row.total_calls ?? 0);
    const blockedCalls = Number(row.blocked_calls ?? 0);
    return {
      totalCalls,
      blockedCalls,
      p95GatewayMs: Number(row.p95_gateway_ms ?? 0),
    };
  }
}
