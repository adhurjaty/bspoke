#!/bin/sh
# Back up the bspoke PDS to the restic repository in $RESTIC_REPOSITORY.
#
# Runs in the backup sidecar (see compose.yaml) with the PDS volume at /pds.
# SQLite databases are copied with the online backup API, so the PDS keeps
# running and each copy is internally consistent. (Copies of different
# databases are taken a few milliseconds apart, not atomically.)
#
# Snapshot contents:
#   pds/        every *.sqlite (consistent copy), per-account key and kem_key
#               files, and blobs (blocks/)
#   secrets.env PDS_JWT_SECRET, PDS_ADMIN_PASSWORD and
#               PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX; the rotation key is
#               the only way to recover control of every account's DID
#
# restic encrypts everything with $RESTIC_PASSWORD. Keep a copy of that
# password off the server, or the backups can't be read after a server loss.
set -eu

stage=/tmp/pds-backup
rm -rf "$stage"
mkdir -p "$stage/pds"
trap 'rm -rf "$stage"' EXIT

log() { echo "$(date -u +%FT%TZ) backup: $*"; }

log "staging"
cd /pds
# Consistent copies of every SQLite database (skip -wal/-shm; .backup folds
# the WAL in).
find . -name '*.sqlite' -type f | while read -r db; do
  mkdir -p "$stage/pds/$(dirname "$db")"
  sqlite3 "$db" ".backup '$stage/pds/$db'"
done
# Per-account signing and KEM keys.
find . \( -name key -o -name kem_key \) -type f | while read -r k; do
  mkdir -p "$stage/pds/$(dirname "$k")"
  cp -p "$k" "$stage/pds/$k"
done
# Blobs (content-addressed, never modified in place).
if [ -d blocks ]; then
  cp -a blocks "$stage/pds/blocks"
fi

umask 077
{
  echo "PDS_JWT_SECRET=$PDS_JWT_SECRET"
  echo "PDS_ADMIN_PASSWORD=$PDS_ADMIN_PASSWORD"
  echo "PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX"
} > "$stage/secrets.env"

dbs=$(find "$stage/pds" -name '*.sqlite' | wc -l)
keys=$(find "$stage/pds" -name key | wc -l)
log "staged $dbs databases, $keys account keys"

# Create the repository on first run.
if ! restic cat config >/dev/null 2>&1; then
  log "initializing repository"
  restic init
fi

cd "$stage"
restic backup --host bspoke-pds --tag pds --no-scan .
restic forget --host bspoke-pds --tag pds --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
# Verify a sample of the stored data each run.
restic check --read-data-subset=5%
log "done"
