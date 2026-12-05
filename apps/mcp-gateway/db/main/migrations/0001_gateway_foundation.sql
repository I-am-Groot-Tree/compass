-- Owner: mcp-gateway/main; Feature: 965; PostgreSQL 17; empty -> 0001_gateway_foundation
-- Execute through db:migrate / db:apply-sql with target, lock and checksum checks.
-- One transaction. Recovery: restore a verified backup into a new owned database.
-- Up Migration
CREATE SCHEMA gateway AUTHORIZATION compass_gateway_owner;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA gateway FROM PUBLIC;
REVOKE ALL ON SCHEMA gateway_meta FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE compass_gateway_owner IN SCHEMA gateway REVOKE ALL ON TABLES FROM PUBLIC;

CREATE TABLE gateway_meta.migration_source (
  revision text PRIMARY KEY,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$')
);

CREATE TABLE gateway.mcp_servers (
  id uuid PRIMARY KEY,
  slug varchar(64) NOT NULL UNIQUE CHECK (slug ~ '^[a-z][a-z0-9_-]{1,62}$'),
  name varchar(120) NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  summary text NOT NULL DEFAULT '',
  scope_level varchar(24) NOT NULL CHECK (scope_level IN ('platform_public', 'tenant_shared', 'workspace_shared')),
  owner_tenant_id uuid,
  owner_workspace_id uuid,
  source_kind varchar(24) NOT NULL CHECK (source_kind IN ('builtin_data', 'custom_remote')),
  endpoint varchar(2048) NOT NULL,
  auth_type varchar(24) NOT NULL CHECK (auth_type IN ('none', 'bearer', 'hmac_obo')),
  credential_ciphertext text,
  credential_hint varchar(32),
  lifecycle_state varchar(24) NOT NULL CHECK (lifecycle_state IN ('draft', 'staging', 'published', 'deprecated', 'quarantined', 'retired')),
  max_inflight smallint NOT NULL DEFAULT 4 CHECK (max_inflight BETWEEN 1 AND 32),
  timeout_ms integer NOT NULL DEFAULT 15000 CHECK (timeout_ms BETWEEN 500 AND 120000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gateway.mcp_tools (
  id uuid PRIMARY KEY,
  server_id uuid NOT NULL REFERENCES gateway.mcp_servers(id) ON DELETE CASCADE,
  remote_name varchar(128) NOT NULL,
  namespaced_name varchar(64) NOT NULL UNIQUE CHECK (char_length(namespaced_name) <= 64),
  description text NOT NULL DEFAULT '',
  input_schema jsonb NOT NULL DEFAULT '{"type":"object"}'::jsonb,
  output_schema jsonb,
  annotations_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ui_resource_uri varchar(512),
  domain_tags text[] NOT NULL DEFAULT '{}',
  risk_tier varchar(24) NOT NULL CHECK (risk_tier IN ('L1_read_only', 'L2_governed_auto', 'L3_hitl_write', 'L4_blocked')),
  lifecycle_state varchar(24) NOT NULL CHECK (lifecycle_state IN ('draft', 'staging', 'published', 'deprecated', 'quarantined', 'retired')),
  replacement_tool varchar(64),
  approved_schema_hash char(64) NOT NULL CHECK (approved_schema_hash ~ '^[0-9a-f]{64}$'),
  approved_snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  drifted_schema_hash char(64),
  drifted_snapshot_json jsonb,
  static_quality_score smallint NOT NULL DEFAULT 80 CHECK (static_quality_score BETWEEN 0 AND 100),
  poisoning_findings_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  quality_grade varchar(16) NOT NULL CHECK (quality_grade IN ('healthy', 'warning', 'degraded', 'blocked')),
  telemetry_json jsonb NOT NULL DEFAULT '{"calls":0,"errors":0,"timeouts":0,"invalidArgs":0,"latenciesMs":[]}'::jsonb,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (server_id, remote_name)
);

CREATE TABLE gateway.mcp_tool_policies (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  server_id uuid NOT NULL REFERENCES gateway.mcp_servers(id) ON DELETE CASCADE,
  remote_name varchar(128) NOT NULL,
  allowed_roles text[] NOT NULL DEFAULT '{}',
  required_scopes text[] NOT NULL DEFAULT '{}',
  risk_tier_override varchar(24) CHECK (risk_tier_override IS NULL OR risk_tier_override IN ('L1_read_only', 'L2_governed_auto', 'L3_hitl_write', 'L4_blocked')),
  abac_rules_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by_user_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, server_id, remote_name)
);

CREATE TABLE gateway.workspace_bindings (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  server_id uuid NOT NULL REFERENCES gateway.mcp_servers(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  loading_mode varchar(16) NOT NULL DEFAULT 'auto' CHECK (loading_mode IN ('always_load', 'deferred', 'auto')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, workspace_id, server_id)
);

CREATE TABLE gateway.access_tokens (
  id uuid PRIMARY KEY,
  name varchar(120) NOT NULL,
  token_prefix varchar(36) NOT NULL,
  token_sha256 char(64) NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  bound_user_id uuid NOT NULL,
  actor_display_name varchar(120) NOT NULL,
  roles text[] NOT NULL DEFAULT '{}',
  scopes text[] NOT NULL DEFAULT '{}',
  client_kind varchar(32) NOT NULL DEFAULT 'external_ide' CHECK (client_kind IN ('compass_workspace', 'external_ide', 'collab_bot')),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gateway.approval_proposals (
  id uuid PRIMARY KEY,
  idempotency_key varchar(128) NOT NULL UNIQUE,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  run_id uuid,
  call_id varchar(128) NOT NULL DEFAULT '',
  server_slug varchar(64) NOT NULL,
  remote_tool_name varchar(128) NOT NULL,
  namespaced_tool_name varchar(64) NOT NULL,
  schema_hash char(64) NOT NULL,
  proposal_hash char(64) NOT NULL,
  redacted_args_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  initiator_user_id uuid NOT NULL,
  initiator_roles text[] NOT NULL DEFAULT '{}',
  status varchar(24) NOT NULL CHECK (status IN ('pending', 'approved', 'executing', 'rejected', 'expired', 'consumed')),
  lease_until timestamptz,
  decided_by_user_id uuid,
  decider_roles text[],
  decision_reason text,
  decided_at timestamptz,
  consumed_at timestamptz,
  downstream_result_json jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_gateway_proposals_scope ON gateway.approval_proposals(tenant_id, workspace_id, created_at DESC);

CREATE TABLE gateway.tool_audit_log (
  id bigserial PRIMARY KEY,
  call_id uuid NOT NULL,
  phase varchar(16) NOT NULL CHECK (phase IN ('admission', 'completion', 'export')),
  trace_id varchar(64) NOT NULL,
  run_id uuid,
  session_id uuid,
  source_kind varchar(32) NOT NULL CHECK (source_kind IN ('compass_run', 'mcp_app', 'external_harness', 'admin_console')),
  tenant_id uuid NOT NULL,
  workspace_id uuid,
  actor_user_id uuid,
  actor_label varchar(120) NOT NULL,
  actor_roles text[] NOT NULL DEFAULT '{}',
  server_slug varchar(64) NOT NULL,
  tool_name varchar(128) NOT NULL,
  schema_hash char(64),
  redacted_args_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  decision varchar(32) NOT NULL,
  policy_reason text,
  approval_id uuid,
  approver_user_id uuid,
  idempotency_key varchar(128),
  downstream_status integer,
  gateway_ms numeric(8, 2) NOT NULL DEFAULT 0,
  total_ms numeric(10, 2),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_gateway_audit_tenant_time ON gateway.tool_audit_log(tenant_id, occurred_at DESC, id DESC);
CREATE INDEX ix_gateway_audit_trace ON gateway.tool_audit_log(trace_id);
CREATE INDEX ix_gateway_audit_call_phase ON gateway.tool_audit_log(call_id, phase);

CREATE TABLE gateway.lifecycle_events (
  id bigserial PRIMARY KEY,
  server_id uuid NOT NULL REFERENCES gateway.mcp_servers(id) ON DELETE CASCADE,
  tool_id uuid REFERENCES gateway.mcp_tools(id) ON DELETE CASCADE,
  from_state varchar(24),
  to_state varchar(24) NOT NULL,
  prev_schema_hash char(64),
  next_schema_hash char(64),
  reason text NOT NULL DEFAULT '',
  operator_user_id uuid,
  operator_label varchar(120) NOT NULL DEFAULT 'system',
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_gateway_lifecycle_server ON gateway.lifecycle_events(server_id, occurred_at DESC);

CREATE TABLE gateway.security_alerts (
  id uuid PRIMARY KEY,
  tenant_id uuid,
  server_id uuid REFERENCES gateway.mcp_servers(id) ON DELETE CASCADE,
  tool_id uuid REFERENCES gateway.mcp_tools(id) ON DELETE CASCADE,
  server_slug varchar(64) NOT NULL,
  tool_name varchar(128) NOT NULL,
  alert_kind varchar(32) NOT NULL CHECK (alert_kind IN ('rug_pull_drift', 'quality_degraded', 'policy_spike')),
  severity varchar(16) NOT NULL CHECK (severity IN ('critical', 'warning')),
  message text NOT NULL,
  diff_payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolved_by_user_id uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_gateway_alerts_status ON gateway.security_alerts(status, created_at DESC);

CREATE TABLE gateway.marketing_campaigns_state (
  idempotency_key varchar(128) PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  campaign_id varchar(64) NOT NULL,
  region varchar(32) NOT NULL,
  budget_delta numeric(12, 2) NOT NULL,
  new_daily_budget numeric(12, 2) NOT NULL,
  actor_user_id uuid NOT NULL,
  result_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gateway.ops_tickets_state (
  idempotency_key varchar(128) PRIMARY KEY,
  ticket_no varchar(48) NOT NULL UNIQUE,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  priority varchar(8) NOT NULL,
  title varchar(200) NOT NULL,
  detail text NOT NULL,
  actor_user_id uuid NOT NULL,
  result_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT USAGE ON SCHEMA gateway, gateway_meta TO compass_gateway_runtime;
GRANT SELECT ON gateway_meta.pgmigrations, gateway_meta.migration_source TO compass_gateway_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  gateway.mcp_servers,
  gateway.mcp_tools,
  gateway.mcp_tool_policies,
  gateway.workspace_bindings,
  gateway.access_tokens,
  gateway.approval_proposals,
  gateway.security_alerts,
  gateway.marketing_campaigns_state,
  gateway.ops_tickets_state
TO compass_gateway_runtime;

REVOKE ALL ON gateway.tool_audit_log, gateway.lifecycle_events FROM compass_gateway_runtime;
GRANT SELECT, INSERT ON gateway.tool_audit_log, gateway.lifecycle_events TO compass_gateway_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA gateway TO compass_gateway_runtime;
-- Down Migration
-- Deliberately irreversible in-place: restore a verified backup into a new database.
