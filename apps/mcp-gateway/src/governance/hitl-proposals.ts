import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { canonicalJson } from "./quality-scanner.ts";

export interface ProposalSummaryView {
  id: string;
  proposalHash: string;
  idempotencyKey: string;
  expiresAt: string;
  summary: string;
  status: string;
}

export function computeProposalHash(input: {
  tenantId: string;
  workspaceId: string;
  serverSlug: string;
  remoteName: string;
  schemaHash: string;
  args: Record<string, unknown>;
}): string {
  return createHash("sha256").update(canonicalJson(input), "utf8").digest("hex");
}

export async function createOrReusePendingProposal(
  pool: Pool,
  params: {
    subject: {
      tenantId: string;
      workspaceId: string;
      userId: string;
      roles: readonly string[];
      runId?: string;
      callId?: string;
    };
    toolRecord: {
      serverSlug: string;
      serverName: string;
      remoteName: string;
      namespacedName: string;
      approvedSchemaHash: string;
    };
    rawArgs: Record<string, unknown>;
    redactedArgs: Record<string, unknown>;
    requestedIdempotencyKey?: string;
  },
): Promise<ProposalSummaryView> {
  const proposalHash = computeProposalHash({
    tenantId: params.subject.tenantId,
    workspaceId: params.subject.workspaceId,
    serverSlug: params.toolRecord.serverSlug,
    remoteName: params.toolRecord.remoteName,
    schemaHash: params.toolRecord.approvedSchemaHash,
    args: params.rawArgs,
  });

  if (params.requestedIdempotencyKey) {
    const existing = await pool.query(
      `SELECT id, proposal_hash, idempotency_key, expires_at, status
         FROM gateway.approval_proposals
        WHERE idempotency_key = $1 AND tenant_id = $2 AND workspace_id = $3`,
      [params.requestedIdempotencyKey, params.subject.tenantId, params.subject.workspaceId],
    );
    if (existing.rows[0]) {
      const row = existing.rows[0];
      return {
        id: row.id as string,
        proposalHash: row.proposal_hash as string,
        idempotencyKey: row.idempotency_key as string,
        expiresAt: new Date(row.expires_at as string).toISOString(),
        status: row.status as string,
        summary: `待审批高风险网关操作：${params.toolRecord.serverName} · ${params.toolRecord.remoteName}（参数摘要：${JSON.stringify(params.redactedArgs)}，指纹：${String(row.proposal_hash).slice(0, 12)}）`,
      };
    }
  }

  const id = randomUUID();
  const idempotencyKey =
    params.requestedIdempotencyKey ?? `idem_${id.replace(/-/g, "").slice(0, 16)}`;
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  await pool.query(
    `INSERT INTO gateway.approval_proposals (
       id, idempotency_key, tenant_id, workspace_id, run_id, call_id, server_slug,
       remote_tool_name, namespaced_tool_name, schema_hash, proposal_hash,
       redacted_args_json, initiator_user_id, initiator_roles, status, expires_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,'pending',$15)`,
    [
      id,
      idempotencyKey,
      params.subject.tenantId,
      params.subject.workspaceId,
      params.subject.runId ?? null,
      params.subject.callId ?? "",
      params.toolRecord.serverSlug,
      params.toolRecord.remoteName,
      params.toolRecord.namespacedName,
      params.toolRecord.approvedSchemaHash,
      proposalHash,
      JSON.stringify(params.redactedArgs),
      params.subject.userId,
      params.subject.roles,
      expiresAt,
    ],
  );
  return {
    id,
    proposalHash,
    idempotencyKey,
    expiresAt,
    status: "pending",
    summary: `待审批高风险网关操作：${params.toolRecord.serverName} · ${params.toolRecord.remoteName}（参数摘要：${JSON.stringify(params.redactedArgs)}，指纹：${proposalHash.slice(0, 12)}）`,
  };
}

export async function decideHitlProposal(
  pool: Pool,
  params: {
    approvalId: string;
    tenantId: string;
    workspaceId?: string;
    decision: "approved" | "rejected";
    deciderUserId: string;
    deciderRoles: readonly string[];
    reason?: string;
  },
): Promise<{ ok: true; status: string; idempotencyKey: string } | { ok: false; reason: string }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT id, tenant_id, workspace_id, status, expires_at, idempotency_key
         FROM gateway.approval_proposals
        WHERE id = $1
        FOR UPDATE`,
      [params.approvalId],
    );
    const row = rows[0];
    if (!row || row.tenant_id !== params.tenantId) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "审批提案不存在或租户不匹配" };
    }
    if (params.workspaceId && row.workspace_id !== params.workspaceId) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "审批提案不属于当前工作区" };
    }
    if (row.status === "consumed") {
      await client.query("ROLLBACK");
      return { ok: false, reason: "审批提案已执行完毕，不可再次变更状态" };
    }
    if (new Date(row.expires_at as string).getTime() <= Date.now()) {
      await client.query(`UPDATE gateway.approval_proposals SET status = 'expired' WHERE id = $1`, [
        row.id,
      ]);
      await client.query("COMMIT");
      return { ok: false, reason: "审批提案已过期" };
    }
    if (
      params.decision === "approved" &&
      !params.deciderRoles.some((r) => r === "admin" || r === "ops_manager")
    ) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "当前操作人角色无权批准高风险写操作" };
    }
    if (row.status === params.decision) {
      await client.query("COMMIT");
      return {
        ok: true,
        status: row.status as string,
        idempotencyKey: row.idempotency_key as string,
      };
    }
    await client.query(
      `UPDATE gateway.approval_proposals
          SET status = $2,
              decided_by_user_id = $3,
              decider_roles = $4,
              decision_reason = $5,
              decided_at = NOW()
        WHERE id = $1`,
      [row.id, params.decision, params.deciderUserId, params.deciderRoles, params.reason ?? null],
    );
    await client.query("COMMIT");
    return {
      ok: true,
      status: params.decision,
      idempotencyKey: row.idempotency_key as string,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function acquireOrCreateHitlProposal(
  pool: Pool,
  params: {
    subject: {
      tenantId: string;
      workspaceId: string;
      userId: string;
      roles: readonly string[];
      runId?: string;
    };
    toolRecord: {
      serverSlug: string;
      serverName: string;
      remoteName: string;
      namespacedName: string;
      approvedSchemaHash: string;
      effectivePolicy: { allowedRoles: readonly string[] };
    };
    rawArgs: Record<string, unknown>;
    redactedArgs: Record<string, unknown>;
    approvalId?: string;
    requestedIdempotencyKey?: string;
  },
) {
  if (!params.approvalId) {
    const proposal = await createOrReusePendingProposal(pool, params);
    return { kind: "pending_approval" as const, proposal };
  }

  const proposalHash = computeProposalHash({
    tenantId: params.subject.tenantId,
    workspaceId: params.subject.workspaceId,
    serverSlug: params.toolRecord.serverSlug,
    remoteName: params.toolRecord.remoteName,
    schemaHash: params.toolRecord.approvedSchemaHash,
    args: params.rawArgs,
  });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT id, tenant_id, workspace_id, initiator_user_id, proposal_hash, status, lease_until,
              decided_by_user_id, decider_roles, idempotency_key, expires_at, consumed_at
         FROM gateway.approval_proposals
        WHERE id = $1
        FOR UPDATE`,
      [params.approvalId],
    );
    const row = rows[0];
    if (
      !row ||
      row.tenant_id !== params.subject.tenantId ||
      row.workspace_id !== params.subject.workspaceId
    ) {
      await client.query("ROLLBACK");
      return { kind: "denied" as const, reason: "审批提案不存在或跨工作区越权访问" };
    }
    if (row.initiator_user_id && row.initiator_user_id !== params.subject.userId) {
      await client.query("ROLLBACK");
      return { kind: "denied" as const, reason: "审批提案发起人与当前执行主体不一致" };
    }
    if (row.consumed_at !== null || row.status === "consumed") {
      await client.query("ROLLBACK");
      return { kind: "denied" as const, reason: "审批提案已被消费，禁止重复重放执行" };
    }
    const leaseExpired =
      row.status === "executing" &&
      Boolean(row.lease_until) &&
      new Date(row.lease_until as string).getTime() <= Date.now();
    if (row.status === "executing" && !leaseExpired) {
      await client.query("ROLLBACK");
      return { kind: "denied" as const, reason: "审批提案正在执行中，禁止并发重复提交" };
    }
    if (row.status !== "approved" && !leaseExpired) {
      await client.query("ROLLBACK");
      return { kind: "denied" as const, reason: `审批提案状态为 ${row.status}，未获批准` };
    }
    if (new Date(row.expires_at as string).getTime() <= Date.now()) {
      await client.query(
        `UPDATE gateway.approval_proposals SET status = 'expired', lease_until = NULL WHERE id = $1`,
        [row.id],
      );
      await client.query("COMMIT");
      return { kind: "denied" as const, reason: "审批提案已过期" };
    }
    if (row.proposal_hash !== proposalHash) {
      await client.query("ROLLBACK");
      return {
        kind: "denied" as const,
        reason: "执行参数摘要与已批准 proposal_hash 不一致，阻断参数篡改",
      };
    }
    const allowed = params.toolRecord.effectivePolicy.allowedRoles;
    const deciderRoles = (row.decider_roles as string[] | null) ?? [];
    if (!deciderRoles.some((r) => allowed.includes(r) || r === "admin")) {
      await client.query("ROLLBACK");
      return { kind: "denied" as const, reason: "审批人当前不具备有效批准权限" };
    }

    await client.query(
      `UPDATE gateway.approval_proposals
          SET status = 'executing', lease_until = NOW() + INTERVAL '30 seconds'
        WHERE id = $1`,
      [row.id],
    );
    await client.query("COMMIT");
    return {
      kind: "leased_once" as const,
      approvalId: row.id as string,
      approverUserId: row.decided_by_user_id as string,
      idempotencyKey: row.idempotency_key as string,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function finalizeHitlConsumed(
  pool: Pool,
  approvalId: string,
  downstreamResult: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `UPDATE gateway.approval_proposals
        SET status = 'consumed',
            consumed_at = NOW(),
            lease_until = NULL,
            downstream_result_json = $2::jsonb
      WHERE id = $1`,
    [approvalId, JSON.stringify(downstreamResult)],
  );
}

export async function releaseHitlLease(pool: Pool, approvalId: string): Promise<void> {
  await pool.query(
    `UPDATE gateway.approval_proposals
        SET status = 'approved', lease_until = NULL
      WHERE id = $1 AND status = 'executing' AND consumed_at IS NULL`,
    [approvalId],
  );
}
