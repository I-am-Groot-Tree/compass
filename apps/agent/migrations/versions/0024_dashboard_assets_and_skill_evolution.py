"""Precomputed dashboards, report assets, workspace skill evolution and refresh targets."""

from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE dashboard_asset (
            id UUID PRIMARY KEY, tenant_id UUID NOT NULL, workspace_id UUID NOT NULL,
            category VARCHAR(32) NOT NULL, status VARCHAR(16) NOT NULL, title VARCHAR(160) NOT NULL,
            spec_json JSONB NOT NULL, spec_revision INTEGER NOT NULL DEFAULT 1,
            bindings_json JSONB NOT NULL, query_revision INTEGER NOT NULL DEFAULT 1,
            summary_json JSONB NOT NULL, refresh_health VARCHAR(24) NOT NULL DEFAULT 'healthy',
            validation_warnings_json JSONB NOT NULL, source_session_id UUID NOT NULL,
            source_run_id UUID NOT NULL, skill_name VARCHAR(64) NOT NULL,
            skill_version VARCHAR(32) NOT NULL, learned_version_id UUID, created_by_user_id UUID NOT
                NULL,
            published_at TIMESTAMPTZ, refreshed_at TIMESTAMPTZ, expires_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
            CONSTRAINT ck_dashboard_asset_status CHECK(status IN ('draft','published','archived'))
        );
        CREATE INDEX idx_dashboard_asset_scope_cat ON dashboard_asset
            (tenant_id, workspace_id, category, status, published_at);
        CREATE TABLE dashboard_dataset_point (
            id BIGSERIAL PRIMARY KEY, dashboard_id UUID NOT NULL REFERENCES dashboard_asset(id) ON
                DELETE CASCADE,
            dataset_id VARCHAR(64) NOT NULL, stat_date DATE NOT NULL, dims_json JSONB NOT NULL,
            dims_hash CHAR(32) NOT NULL, metrics_json JSONB NOT NULL, updated_at TIMESTAMPTZ NOT
                NULL,
            CONSTRAINT uq_dashboard_point_key UNIQUE(dashboard_id, dataset_id, stat_date, dims_hash)
        );
        CREATE INDEX idx_dashboard_point_range ON
            dashboard_dataset_point(dashboard_id,dataset_id,stat_date);
        CREATE INDEX idx_dashboard_point_dims_gin ON dashboard_dataset_point USING GIN(dims_json
            jsonb_path_ops);
        CREATE TABLE dashboard_dataset_snapshot (
            id UUID PRIMARY KEY, dashboard_id UUID NOT NULL REFERENCES dashboard_asset(id) ON DELETE
                CASCADE,
            dataset_id VARCHAR(64) NOT NULL, as_of_date DATE NOT NULL, schema_json JSONB NOT NULL,
            rows_json JSONB NOT NULL, row_count INTEGER NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
            CONSTRAINT uq_dashboard_snapshot_key UNIQUE(dashboard_id,dataset_id,as_of_date)
        );
        CREATE TABLE report_asset (
            id UUID PRIMARY KEY, tenant_id UUID NOT NULL, workspace_id UUID NOT NULL,
            dashboard_id UUID NOT NULL REFERENCES dashboard_asset(id) ON DELETE CASCADE, status
                VARCHAR(16) NOT NULL,
            title VARCHAR(160) NOT NULL, excerpt VARCHAR(300) NOT NULL, markdown_body TEXT NOT NULL,
            source_session_id UUID NOT NULL, source_run_id UUID NOT NULL, learned_version_id UUID,
            created_by_user_id UUID NOT NULL, published_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT
                NULL,
            updated_at TIMESTAMPTZ NOT NULL
        );
        CREATE INDEX idx_report_asset_scope ON
            report_asset(tenant_id,workspace_id,status,published_at);
        CREATE TABLE skill_learned_version (
            id UUID PRIMARY KEY, tenant_id UUID NOT NULL, workspace_id UUID NOT NULL,
            skill_name VARCHAR(64) NOT NULL, file_key VARCHAR(64) NOT NULL, version_no INTEGER NOT
                NULL,
            parent_version_id UUID, is_active BOOLEAN NOT NULL DEFAULT FALSE, content TEXT NOT NULL,
            content_sha256 VARCHAR(64) NOT NULL, token_count INTEGER NOT NULL, diff_unified TEXT NOT
                NULL,
            signal_source VARCHAR(24) NOT NULL, source_run_id UUID, actor_user_id UUID, created_at
                TIMESTAMPTZ NOT NULL,
            CONSTRAINT uq_skill_learned_ver UNIQUE (tenant_id, workspace_id, skill_name, file_key,
                version_no)
        );
        CREATE UNIQUE INDEX uq_skill_learned_active ON skill_learned_version
            (tenant_id,workspace_id,skill_name,file_key) WHERE is_active;
        CREATE TABLE skill_evolution_job (
            id UUID PRIMARY KEY, tenant_id UUID NOT NULL, workspace_id UUID NOT NULL, skill_name
                VARCHAR(64) NOT NULL,
            source_run_id UUID NOT NULL, source_trace_id VARCHAR(64), signal_source VARCHAR(24) NOT
                NULL,
            signal_hash VARCHAR(64) NOT NULL, payload_json JSONB NOT NULL, status VARCHAR(16) NOT
                NULL,
            attempts INTEGER NOT NULL DEFAULT 0, lease_owner VARCHAR(64), lease_until TIMESTAMPTZ,
            last_error TEXT, created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
            CONSTRAINT uq_skill_evo_job_dedup
                UNIQUE(tenant_id,workspace_id,skill_name,source_run_id,signal_hash)
        );
        ALTER TABLE agent_schedule ADD COLUMN target_kind VARCHAR(24) NOT NULL DEFAULT 'agent_run',
            ADD COLUMN target_asset_kind VARCHAR(32), ADD COLUMN target_asset_id UUID;
        ALTER TABLE agent_schedule_trigger ADD COLUMN asset_refresh_id UUID,
            ADD CONSTRAINT uq_agent_trigger_asset_refresh UNIQUE(asset_refresh_id),
            DROP CONSTRAINT ck_agent_trigger_state,
            ADD CONSTRAINT ck_agent_trigger_state CHECK(
                delivery_status IN ('pending','dispatching','retry_wait','reconcile_pending',
                                    'submitted','delivery_failed','skipped')
                AND delivery_attempts BETWEEN 0 AND 8
                AND ((delivery_status = 'submitted') = (run_id IS NOT NULL OR asset_refresh_id IS
                    NOT NULL))
                AND (run_id IS NULL OR asset_refresh_id IS NULL)
                AND ((delivery_status = 'submitted') = (accepted_at IS NOT NULL))
            );
        UPDATE agent_runtime_control SET policy_sha256=NULL WHERE key='execution';
    """)


def downgrade() -> None:
    raise RuntimeError("Restore the verified pre-upgrade Agent backup into a separate database")
