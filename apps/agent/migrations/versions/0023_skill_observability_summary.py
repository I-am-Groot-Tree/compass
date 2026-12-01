"""ContextOps skill observability summary columns and index (Feature 967, Lesson 29)."""

from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE context_decision_summary
            ADD COLUMN skill_trigger_mode VARCHAR(24) NOT NULL DEFAULT 'none',
            ADD COLUMN active_skill_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
            ADD COLUMN skill_tokens INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE context_decision_summary
            ALTER COLUMN skill_trigger_mode DROP DEFAULT,
            ALTER COLUMN active_skill_ids DROP DEFAULT,
            ALTER COLUMN skill_tokens DROP DEFAULT,
            ADD CONSTRAINT ck_ctx_summary_skill_mode
                CHECK (
                    skill_trigger_mode IN ('none', 'slash_manual', 'scene_hinted', 'model_auto')
                );
        CREATE INDEX idx_ctx_summary_tenant_skill
            ON context_decision_summary (tenant_id, workspace_id, created_at, skill_trigger_mode);

        UPDATE agent_runtime_control SET policy_sha256 = NULL WHERE key = 'execution';
    """)


def downgrade() -> None:
    raise RuntimeError("Restore the verified pre-upgrade Agent backup into a separate database")
