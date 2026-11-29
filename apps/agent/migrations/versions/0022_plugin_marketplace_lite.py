"""Lightweight plugin marketplace catalog and personal MCP quality-gate columns (Feature 969)."""

from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE plugin_catalog_item (
            id UUID NOT NULL,
            slug VARCHAR(40) NOT NULL,
            asset_type VARCHAR(24) NOT NULL,
            source VARCHAR(24) NOT NULL,
            visibility VARCHAR(24) NOT NULL,
            owner_tenant_id UUID,
            name VARCHAR(80) NOT NULL,
            summary VARCHAR(300) NOT NULL,
            endpoint VARCHAR(2048) NOT NULL,
            auth_type VARCHAR(12) NOT NULL,
            status VARCHAR(24) NOT NULL,
            discovered_tools_json JSONB NOT NULL,
            last_check_json JSONB,
            review_comment TEXT,
            revision INTEGER NOT NULL,
            created_by_user_id UUID,
            reviewed_by_user_id UUID,
            created_at TIMESTAMP WITH TIME ZONE NOT NULL,
            updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
            PRIMARY KEY (id),
            CONSTRAINT ck_plugin_cat_slug CHECK (slug ~ '^[a-z][a-z0-9_]{2,39}$'),
            CONSTRAINT ck_plugin_cat_asset_type CHECK (asset_type IN ('mcp_remote')),
            CONSTRAINT ck_plugin_cat_source CHECK (source IN ('builtin_preset', 'submitted')),
            CONSTRAINT ck_plugin_cat_visibility
                CHECK (visibility IN ('tenant_private', 'platform_public')),
            CONSTRAINT ck_plugin_cat_auth CHECK (auth_type IN ('none', 'bearer')),
            CONSTRAINT ck_plugin_cat_status
                CHECK (status IN ('draft', 'pending_review', 'published', 'disabled')),
            CONSTRAINT ck_plugin_cat_revision CHECK (revision >= 1)
        );
        CREATE UNIQUE INDEX uq_plugin_catalog_public_slug
            ON plugin_catalog_item (slug)
            WHERE visibility = 'platform_public';
        CREATE UNIQUE INDEX uq_plugin_catalog_tenant_slug
            ON plugin_catalog_item (owner_tenant_id, slug)
            WHERE visibility = 'tenant_private';
        CREATE INDEX ix_plugin_catalog_status_vis
            ON plugin_catalog_item (status, visibility, updated_at);

        ALTER TABLE mcp_connection
            ADD COLUMN catalog_item_id UUID,
            ADD COLUMN source VARCHAR(24) NOT NULL DEFAULT 'custom',
            ADD COLUMN loading_mode VARCHAR(16) NOT NULL DEFAULT 'auto',
            ADD COLUMN check_status VARCHAR(16) NOT NULL DEFAULT 'passed',
            ADD COLUMN last_check_json JSONB;
        ALTER TABLE mcp_connection
            ALTER COLUMN source DROP DEFAULT,
            ALTER COLUMN loading_mode DROP DEFAULT,
            ALTER COLUMN check_status DROP DEFAULT,
            ADD CONSTRAINT fk_mcp_connection_catalog_item
                FOREIGN KEY (catalog_item_id) REFERENCES plugin_catalog_item(id)
                ON DELETE SET NULL,
            ADD CONSTRAINT ck_mcp_source CHECK (source IN ('catalog', 'custom')),
            ADD CONSTRAINT ck_mcp_loading_mode
                CHECK (loading_mode IN ('deferred', 'always_load', 'auto')),
            ADD CONSTRAINT ck_mcp_check_status
                CHECK (check_status IN ('unverified', 'passed', 'failed'));
        CREATE INDEX ix_mcp_connection_catalog
            ON mcp_connection (catalog_item_id)
            WHERE catalog_item_id IS NOT NULL;

        UPDATE agent_runtime_control SET policy_sha256 = NULL WHERE key = 'execution';
    """)


def downgrade() -> None:
    raise RuntimeError("Restore the verified pre-upgrade Agent backup into a separate database")
