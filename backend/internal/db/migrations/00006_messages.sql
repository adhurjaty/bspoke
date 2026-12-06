-- +goose Up
-- Chat messages, indexed from the sync service (M3 T1). The PDSes hold the
-- records; this is the backend's copy for history, the home feed and live
-- updates. A deleted message keeps its row (text cleared) so a replay that
-- re-delivers its create can't bring it back: every write carries the
-- stream seq it came from and only a later seq replaces it.
CREATE TABLE messages (
    uri        text PRIMARY KEY,     -- at:space/<authority>/<type>/<skey>/<author>/<collection>/<rkey>
    space      text NOT NULL,
    author_did text NOT NULL,
    rkey       text NOT NULL,        -- a TID: sent_at comes from it
    topic      text NOT NULL,
    text       text NOT NULL,
    cid        text,
    created_at timestamptz NOT NULL, -- the record's createdAt (the author's claim)
    sent_at    timestamptz NOT NULL, -- from the rkey (set by the author's PDS)
    indexed_at timestamptz NOT NULL DEFAULT now(),
    edited_at  timestamptz,
    deleted_at timestamptz,
    seq        bigint NOT NULL       -- sync stream seq of the last event applied
);
CREATE INDEX messages_space_topic ON messages (space, topic, sent_at DESC, uri DESC);
CREATE INDEX messages_space ON messages (space, sent_at DESC, uri DESC);

-- Where each sync subscription resumes.
CREATE TABLE sync_cursors (
    name       text PRIMARY KEY,
    seq        bigint NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE sync_cursors;
DROP TABLE messages;
