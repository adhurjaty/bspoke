# Restoring the bspoke PDS from backup

Backups: nightly at 10:00 UTC by the `backup` sidecar in `compose.yaml`, into
an encrypted restic repository on Cloudflare R2 (bucket `bspoke-backups`,
path `pds`). Retention: 7 daily, 4 weekly, 6 monthly snapshots.

You need, all off the server:

- `~/.config/bspoke/r2.env`: `R2_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`
- the restic password: `~/.config/bspoke/restic-password`, and a copy in a
  password manager. **Without it the backups can't be decrypted.**
- Docker

Each snapshot holds `pds/` (every SQLite database, each account's `key` and
`kem_key`, and `blocks/`) and `secrets.env` (`PDS_JWT_SECRET`,
`PDS_ADMIN_PASSWORD`, `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX`).

## 1. Fetch a snapshot

```sh
set -a; . ~/.config/bspoke/r2.env; set +a
mkdir -p restore && docker run --rm \
  -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
  -e RESTIC_REPOSITORY="s3:${R2_ENDPOINT%/}/bspoke-backups/pds" \
  -e RESTIC_PASSWORD_FILE=/pw -v ~/.config/bspoke/restic-password:/pw:ro \
  -v "$PWD/restore":/out alpine:3.22 sh -c \
  "apk add -q restic && restic snapshots && restic restore latest --target /out && chown -R $(id -u):$(id -g) /out"
```

Files land at `restore/pds/...` and `restore/secrets.env` (restic restores
relative to the snapshot root). Use a snapshot ID instead of `latest` to go
back further. `restore/secrets.env` holds the rotation key: delete `restore/`
when done.

## 2. Put it back into service

On the server (or a replacement server with Coolify):

1. Stop the Coolify `pds` service.
2. Copy `restore/pds/.` into the service's data volume
   (`dmdvrzgd8z1dgvxeb6ar6j3n_pds-data`), replacing its contents, e.g.
   `docker run --rm -v "$PWD/restore/pds":/src:ro -v <volume>:/pds alpine:3.22 sh -c 'rm -rf /pds/* && cp -a /src/. /pds/'`.
3. Make sure the service's Coolify env vars match `restore/secrets.env`. They
   must be the same values, especially the rotation key.
4. Start the service and check `https://pds.bspoke.social/xrpc/_health`.

On a new server, also redeploy from `compose.yaml`, point DNS at it, and
fix the container name in the Caddy labels (it includes the Coolify service
UUID).

## Test restores without touching production

Start a scratch PDS from the restored data, isolated from the network's
side effects (no crawler announcements, KEM-key publishing off, no proxy):

```sh
docker volume create pds-restore-test
docker run --rm -v "$PWD/restore/pds":/src:ro -v pds-restore-test:/pds alpine:3.22 sh -c "cp -a /src/. /pds/"
docker run -d --name pds-restore-test -v pds-restore-test:/pds --env-file restore/secrets.env \
  -e PDS_HOSTNAME=pds.bspoke.social -e PDS_SERVICE_HANDLE_DOMAINS=.bspoke.social -e PDS_PORT=3000 \
  -e PDS_DATA_DIRECTORY=/pds -e PDS_BLOBSTORE_DISK_LOCATION=/pds/blocks -e PDS_DID_PLC_URL=https://plc.directory \
  -e PDS_CRAWLERS= -e PDS_SPACES_MIGRATION=disabled -e PDS_INVITE_REQUIRED=true \
  -e PDS_BSKY_APP_VIEW_URL=https://api.bsky.app -e PDS_BSKY_APP_VIEW_DID=did:web:api.bsky.app \
  -e PDS_REPORT_SERVICE_URL=https://mod.bsky.app -e PDS_REPORT_SERVICE_DID=did:plc:ar7c4by46qjdydhdevvrndac \
  ghcr.io/bluesky-social/pds:0.4
docker exec pds-restore-test wget -qO- http://127.0.0.1:3000/xrpc/_health
```

Then log in to a known account with `com.atproto.server.createSession`
inside the container and list its records. Clean up with
`docker rm -f pds-restore-test && docker volume rm pds-restore-test && rm -rf restore`.
