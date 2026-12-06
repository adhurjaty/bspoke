-- +goose Up
-- M4: push tokens, reports, blocks and takedowns.

-- One row per device: a token belongs to whoever registered it last.
CREATE TABLE push_tokens (
    token      text PRIMARY KEY, -- ExponentPushToken[...]
    did        text NOT NULL,
    platform   text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_tokens_did ON push_tokens (did);

-- Blocks are private to the blocker (T5): nothing is written to any repo.
CREATE TABLE blocks (
    blocker_did text NOT NULL,
    subject_did text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (blocker_did, subject_did)
);
CREATE INDEX blocks_subject ON blocks (subject_did);

-- Reports to a group's owner (T4). One per reporter and message; reporting
-- again reopens and replaces it.
CREATE TABLE reports (
    id           text PRIMARY KEY, -- TID
    group_id     text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    message_uri  text NOT NULL REFERENCES messages (uri) ON DELETE CASCADE,
    reporter_did text NOT NULL,
    reason       text NOT NULL CHECK (reason IN ('spam', 'harassment', 'other')),
    note         text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'takendown')),
    resolved_by  text,
    resolved_at  timestamptz,
    UNIQUE (message_uri, reporter_did)
);
CREATE INDEX reports_open ON reports (group_id, created_at DESC) WHERE status = 'open';

-- A takedown hides a message in bspoke (M4-D2). The indexer never clears
-- these columns, so an edit after a takedown stays hidden.
ALTER TABLE messages
    ADD COLUMN taken_down_at timestamptz,
    ADD COLUMN taken_down_by text;

-- +goose Down
ALTER TABLE messages DROP COLUMN taken_down_at, DROP COLUMN taken_down_by;
DROP TABLE reports;
DROP TABLE blocks;
DROP TABLE push_tokens;
