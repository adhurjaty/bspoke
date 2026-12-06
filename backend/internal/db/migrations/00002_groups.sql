-- +goose Up
-- Top-level groups. A row is inserted before anything is created on the PDS
-- (status 'creating') so a retried createGroup with the same client key
-- resumes the same group; it becomes 'ready' once the account, space,
-- records and member list exist.
CREATE TABLE groups (
    id            text PRIMARY KEY, -- TID; also names the group's account
    owner_did     text NOT NULL,
    client_key    text NOT NULL,
    name          text NOT NULL,
    description   text,
    authority_did text UNIQUE,      -- the group's account, once created
    space_uri     text UNIQUE,      -- the group's space, once created
    status        text NOT NULL DEFAULT 'creating' CHECK (status IN ('creating', 'ready')),
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_did, client_key)
);

CREATE TABLE group_members (
    group_id  text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    did       text NOT NULL,
    joined_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, did)
);
CREATE INDEX group_members_did ON group_members (did);

-- +goose Down
DROP TABLE group_members;
DROP TABLE groups;
