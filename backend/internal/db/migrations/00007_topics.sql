-- +goose Up
-- Pinned topic channels (M3 T5). The group's account also writes each as a
-- social.bspoke.group.topic record (key = slug); this is the backend's copy.
-- Topics only seen in messages aren't stored here.
CREATE TABLE topics (
    group_id   text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    slug       text NOT NULL,
    name       text NOT NULL,
    position   int  NOT NULL,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, slug)
);

-- +goose Down
DROP TABLE topics;
