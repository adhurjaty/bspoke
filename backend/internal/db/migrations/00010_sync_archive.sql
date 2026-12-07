-- +goose Up
-- A sync cursor is a position in one archive of the sync service. If the
-- service loses its data it starts a new archive with a new ID and numbers
-- from 1 again, so the cursor names the archive it belongs to (M5 S1).
-- NULL for a cursor saved before this column existed: the indexer adopts the
-- current archive's ID on its next start.
ALTER TABLE sync_cursors ADD COLUMN archive_id text;

-- +goose Down
ALTER TABLE sync_cursors DROP COLUMN archive_id;
