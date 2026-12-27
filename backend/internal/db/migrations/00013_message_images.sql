-- +goose Up
-- M8 T2: a message's images (its imageEmbeds), as the API's imageView
-- array plus each blob's size: [{cid, mimeType, alt?, aspectRatio?, size}].
-- Replaced whole when the message is edited, cleared when it's deleted.
-- NULL when the message has none.
ALTER TABLE messages ADD COLUMN images jsonb;

-- +goose Down
ALTER TABLE messages DROP COLUMN images;
