-- +goose Up
-- One row per membership period instead of one per member (M2 spike S4): a
-- member who leaves keeps their row with left_at set, and a rejoin adds a new
-- row. M3's indexer uses the periods to show "(removed)" and to ignore
-- messages written outside them.
ALTER TABLE group_members
    ADD COLUMN invited_by text,      -- who created the invite link they used
    ADD COLUMN left_at    timestamptz,
    ADD COLUMN removed_by text;      -- the owner, if removed; NULL if they left
ALTER TABLE group_members DROP CONSTRAINT group_members_pkey;
ALTER TABLE group_members ADD PRIMARY KEY (group_id, did, joined_at);
CREATE UNIQUE INDEX group_members_current ON group_members (group_id, did) WHERE left_at IS NULL;

-- +goose Down
DELETE FROM group_members WHERE left_at IS NOT NULL;
DROP INDEX group_members_current;
ALTER TABLE group_members DROP CONSTRAINT group_members_pkey;
ALTER TABLE group_members ADD PRIMARY KEY (group_id, did);
ALTER TABLE group_members DROP COLUMN invited_by, DROP COLUMN left_at, DROP COLUMN removed_by;
