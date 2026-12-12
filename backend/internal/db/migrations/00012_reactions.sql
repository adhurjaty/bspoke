-- +goose Up
-- M7 T2: emoji reactions (social.bspoke.chat.reaction), indexed from the
-- sync service like messages. A deleted reaction keeps its row so a replay
-- of its create can't bring it back; every write carries the stream seq it
-- came from and only a later seq replaces it.
CREATE TABLE reactions (
    uri         text PRIMARY KEY,     -- at:space/<authority>/<type>/<skey>/<reactor>/<collection>/<rkey>
    space       text NOT NULL,
    reactor_did text NOT NULL,
    rkey        text NOT NULL,        -- a TID: sent_at comes from it
    subject_uri text NOT NULL,        -- the message reacted to, in the same space
    emoji       text NOT NULL,
    cid         text,
    created_at  timestamptz NOT NULL, -- the record's createdAt (the reactor's claim)
    sent_at     timestamptz NOT NULL, -- from the rkey (set by the reactor's PDS)
    indexed_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz,
    seq         bigint NOT NULL       -- sync stream seq of the last event applied
);
CREATE INDEX reactions_subject ON reactions (subject_uri, sent_at) WHERE deleted_at IS NULL;
CREATE INDEX reactions_space ON reactions (space, indexed_at);

-- +goose Down
DROP TABLE reactions;
