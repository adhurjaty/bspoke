-- +goose Up
-- Invite links. Each group has at most one active link; resetting it revokes
-- the row and adds the next generation. The code itself is derived from the
-- group secret and (group, generation), so only its hash is stored: a copy of
-- the database alone can't produce working links.
CREATE TABLE invites (
    group_id   text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    generation integer NOT NULL,
    code_hash  bytea NOT NULL UNIQUE, -- sha256 of the code
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    use_count  integer NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, generation)
);
CREATE UNIQUE INDEX invites_active ON invites (group_id) WHERE revoked_at IS NULL;

-- +goose Down
DROP TABLE invites;
