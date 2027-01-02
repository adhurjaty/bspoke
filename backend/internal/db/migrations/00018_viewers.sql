-- +goose Up
-- M12 T2: viewers published as social.bspoke.viewer records (M12-D2), each
-- version kept by CID so pinned installs keep working after the author
-- publishes again or deletes the record; installs (M12-D3); the takedown
-- list and reports (M12-D7).

-- One row per viewer record bspoke has seen: its newest known version.
CREATE TABLE viewers (
    uri         text PRIMARY KEY,
    author_did  text NOT NULL,
    latest_cid  text NOT NULL,
    checked_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX viewers_author ON viewers (author_did);

-- Every version served, kept for good: the record as written and its HTML.
CREATE TABLE viewer_versions (
    uri         text NOT NULL REFERENCES viewers (uri) ON DELETE CASCADE,
    cid         text NOT NULL,
    record      jsonb NOT NULL,
    html        bytea NOT NULL,
    fetched_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (uri, cid)
);

-- Private to each account: the viewers it installed, each pinned to a version.
CREATE TABLE viewer_installs (
    did          text NOT NULL,
    uri          text NOT NULL,
    cid          text NOT NULL,
    installed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (did, uri),
    FOREIGN KEY (uri, cid) REFERENCES viewer_versions (uri, cid) ON DELETE CASCADE
);

-- Viewers bspoke took down: one version (cid) or every version (cid NULL).
-- Added by hand for now (M12-D7).
CREATE TABLE viewer_takedowns (
    uri        text NOT NULL,
    cid        text,
    note       text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX viewer_takedowns_one ON viewer_takedowns (uri, coalesce(cid, ''));

-- Reports of a viewer version, to bspoke; one per reporter and viewer.
CREATE TABLE viewer_reports (
    reporter_did text NOT NULL,
    uri          text NOT NULL,
    cid          text NOT NULL,
    reason       text NOT NULL,
    note         text NOT NULL DEFAULT '',
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (reporter_did, uri)
);

-- +goose Down
DROP TABLE viewer_reports;
DROP TABLE viewer_takedowns;
DROP TABLE viewer_installs;
DROP TABLE viewer_versions;
DROP TABLE viewers;
