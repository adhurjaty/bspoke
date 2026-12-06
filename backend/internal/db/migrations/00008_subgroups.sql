-- +goose Up
-- Subgroups (M3 T6) are groups with a parent: their own space under the
-- parent's account, so they share its authority_did (no longer unique).
-- Only two levels: a parent is always a top-level group.
ALTER TABLE groups
    ADD COLUMN parent_id text REFERENCES groups (id) ON DELETE CASCADE,
    ADD COLUMN secret    boolean NOT NULL DEFAULT false;
ALTER TABLE groups DROP CONSTRAINT groups_authority_did_key;
CREATE INDEX groups_authority ON groups (authority_did);
CREATE INDEX groups_parent ON groups (parent_id) WHERE parent_id IS NOT NULL;

-- +goose Down
DROP INDEX groups_parent;
DROP INDEX groups_authority;
DELETE FROM groups WHERE parent_id IS NOT NULL;
ALTER TABLE groups ADD CONSTRAINT groups_authority_did_key UNIQUE (authority_did);
ALTER TABLE groups DROP COLUMN secret, DROP COLUMN parent_id;
