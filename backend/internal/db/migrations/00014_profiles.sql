-- +goose Up
-- M8 T10: an account's alias (M8-D5), shown instead of its handle to the
-- members of its groups. Kept by bspoke only; no row when none is set.
CREATE TABLE profiles (
    did          text PRIMARY KEY,
    display_name text NOT NULL,
    updated_at   timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE profiles;
