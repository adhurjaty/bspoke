-- +goose Up
-- M11 T10 (M11-D2): each message record as its author wrote it, served as
-- messageView.record. Filled when indexed; the reconciler's full run
-- backfills rows from before (NULL until then). Cleared with the text when
-- a message is deleted.
ALTER TABLE messages ADD COLUMN record jsonb;

-- +goose Down
ALTER TABLE messages DROP COLUMN record;
