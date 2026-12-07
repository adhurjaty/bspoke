-- +goose Up
-- M5 T1: the reconciler's progress per writer in each space. rev is the
-- writer's repo revision up to which their messages in the space have been
-- compared with ours; the next run reads only what changed after it.
CREATE TABLE reconcile_writers (
    space      text NOT NULL,
    author_did text NOT NULL,
    rev        text NOT NULL,
    checked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (space, author_did)
);

-- +goose Down
DROP TABLE reconcile_writers;
