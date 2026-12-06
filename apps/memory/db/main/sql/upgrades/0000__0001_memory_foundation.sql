-- memory/main | Feature 964 | 0000 -> 0001_memory_foundation | PostgreSQL 17 + pgvector
BEGIN;

CREATE TABLE alembic_version (
    version_num VARCHAR(32) NOT NULL,
    CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);

-- Running upgrade  -> 0001_memory_foundation

CREATE TABLE memory_items (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id varchar(128) NOT NULL,
            workspace_id varchar(128) NOT NULL,
            user_id varchar(128) NOT NULL,
            scope_level text NOT NULL CHECK (scope_level IN ('user', 'workspace')),
            memory_tier text NOT NULL CHECK (memory_tier IN ('mid_term', 'long_term')),
            memory_type text NOT NULL,
            status text NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'expired', 'deleted')),
            content text NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 500),
            entity_tags jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(entity_tags) = 'array'
                AND jsonb_array_length(entity_tags) <= 8),
            source_run_id varchar(128),
            valid_from timestamptz NOT NULL DEFAULT now(),
            valid_to timestamptz,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            embedding vector(1536),
            CHECK (valid_to IS NULL OR valid_to > valid_from),
            CHECK ((memory_tier = 'mid_term' AND valid_to IS NOT NULL
                    AND memory_type IN ('business_exception', 'action_tracking'))
                OR (memory_tier = 'long_term' AND memory_type IN
                    ('user_preference', 'decision_trace', 'analytical_heuristic', 'entity_alias')))
        );

CREATE INDEX memory_active_scope ON memory_items
        (tenant_id, workspace_id, created_at DESC, id DESC) WHERE status = 'active';

GRANT SELECT, INSERT, UPDATE(status, updated_at) ON memory_items TO compass_memory_runtime;

GRANT SELECT ON alembic_version TO compass_memory_runtime;

INSERT INTO alembic_version (version_num) VALUES ('0001_memory_foundation') RETURNING alembic_version.version_num;

COMMENT ON TABLE alembic_version IS 'compass:memory/main@f9681403a392838432f79b730ee62b6f4ac4ec796236427a5ec3601881330f44';

COMMIT;

