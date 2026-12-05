-- +goose Up
-- Every atproto account known to the backend. T9 links Apple/Google sign-ins
-- to rows here.
CREATE TABLE accounts (
    did        text PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE accounts;
