-- +goose Up
-- M11 T9: which viewer each account chose for a channel (M11-D1). Private to
-- the account; no row means the default viewer.
CREATE TABLE viewer_choices (
    did        text NOT NULL,
    space      text NOT NULL,
    topic      text NOT NULL,
    viewer     text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (did, space, topic)
);

-- +goose Down
DROP TABLE viewer_choices;
