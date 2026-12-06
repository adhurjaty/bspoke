-- +goose Up
-- Apple/Google sign-ins, mapped to the account the backend created for them
-- on our PDS. The row is written (with the handle about to be tried) before
-- the account is created, so a retry after a failure reuses that account.
CREATE TABLE identities (
    provider   text NOT NULL CHECK (provider IN ('google', 'apple')),
    subject    text NOT NULL, -- the provider's stable user ID ("sub")
    handle     text,          -- handle being created, or created
    did        text UNIQUE,   -- set once the account exists
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, subject)
);

-- +goose Down
DROP TABLE identities;
