-- +goose Up
-- M8 T10: a group's icon (M8-D6), the blob in its profile record. Written by
-- putIcon and deleteIcon, which rewrite the record; NULL when it has none.
ALTER TABLE groups ADD COLUMN icon_cid text, ADD COLUMN icon_mime text, ADD COLUMN icon_size bigint;

-- +goose Down
ALTER TABLE groups DROP COLUMN icon_cid, DROP COLUMN icon_mime, DROP COLUMN icon_size;
