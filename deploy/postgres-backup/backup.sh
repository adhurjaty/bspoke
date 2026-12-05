#!/bin/sh
# Back up the bspoke backend's Postgres database to the restic repository in
# $RESTIC_REPOSITORY (a separate repository from the PDS's, so the two nightly
# jobs never contend for restic's lock).
#
# Runs in the postgres-backup sidecar (see compose.yaml). pg_dump takes a
# consistent snapshot while the backend keeps running. Connection settings
# come from the standard PGHOST / PGUSER / PGPASSWORD / PGDATABASE variables.
#
# Snapshot contents:
#   bspoke.dump   pg_dump custom format (restore with pg_restore)
#
# restic encrypts everything with $RESTIC_PASSWORD (the same password as the
# PDS backups). Keep a copy of it off the server.
set -eu

stage=/tmp/pg-backup
rm -rf "$stage"
mkdir -p "$stage"
trap 'rm -rf "$stage"' EXIT

log() { echo "$(date -u +%FT%TZ) backup: $*"; }

log "dumping $PGDATABASE"
pg_dump --format=custom --no-owner --file="$stage/$PGDATABASE.dump"
# Fail now, not at restore time, if the dump is unreadable.
tables=$(pg_restore --list "$stage/$PGDATABASE.dump" | grep -c " TABLE DATA " || true)
log "dumped $(du -h "$stage/$PGDATABASE.dump" | cut -f1), data for $tables tables"

# Create the repository on first run.
if ! restic cat config >/dev/null 2>&1; then
  log "initializing repository"
  restic init
fi

cd "$stage"
restic backup --host bspoke-postgres --tag postgres --no-scan .
restic forget --host bspoke-postgres --tag postgres --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
restic check --read-data-subset=5%
log "done"
