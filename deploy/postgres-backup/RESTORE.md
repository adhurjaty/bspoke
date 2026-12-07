# Restoring the backend's Postgres from backup

Backups: nightly at 10:15 UTC by the `postgres-backup` Coolify service
(`compose.yaml` here), into an encrypted restic repository on Cloudflare R2
(bucket `bspoke-backups`, path `postgres`). Retention: 7 daily, 4 weekly,
6 monthly snapshots. Each snapshot holds `bspoke.dump` (pg_dump custom format).

You need, all off the server: `~/.config/bspoke/r2.env`, the restic password
(`~/.config/bspoke/restic-password`, plus the password-manager copy; it's the
same one as the PDS backups), and Docker.

## 0. Take a fresh snapshot, if the server still runs

The nightly snapshot can be almost a day old. If the server is still up,
snapshot now (with the PDS one, `deploy/pds/RESTORE.md` step 0):

```sh
ssh hetzner docker exec backup-evon6qrhkgjp53uuna5vekbh sh /backup.sh
```

## 1. Fetch a snapshot

```sh
set -a; . ~/.config/bspoke/r2.env; set +a
mkdir -p restore-pg && docker run --rm \
  -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
  -e RESTIC_REPOSITORY="s3:${R2_ENDPOINT%/}/bspoke-backups/postgres" \
  -e RESTIC_PASSWORD_FILE=/pw -v ~/.config/bspoke/restic-password:/pw:ro \
  -v "$PWD/restore-pg":/out alpine:3.23 sh -c \
  "apk add -q restic && restic snapshots && restic restore latest --target /out && chown -R $(id -u):$(id -g) /out"
```

The dump lands at `restore-pg/bspoke.dump`. Use a snapshot ID instead of
`latest` to go back further.

## 2. Test it in a scratch database

```sh
docker run -d --name pg-restore-test -e POSTGRES_USER=bspoke -e POSTGRES_PASSWORD=scratch postgres:18-alpine
until docker exec pg-restore-test pg_isready -U bspoke >/dev/null 2>&1; do sleep 1; done
docker exec -i pg-restore-test pg_restore -U bspoke -d bspoke --no-owner < restore-pg/bspoke.dump
docker exec pg-restore-test psql -U bspoke -c '\dt' -c 'select count(*) from accounts'
```

The account count alone passes on a snapshot from before the history you
expect. Compare each group's messages with production (run the same query
there with `ssh hetzner docker exec -i gjplf0hzcuaufmnaryjqyjte psql -U bspoke -d bspoke`):

```sh
docker exec pg-restore-test psql -U bspoke -c "
  select g.name, count(m.uri) as messages, max(m.sent_at) as newest
  from groups g left join messages m on m.space = g.space_uri group by g.name"
docker rm -f pg-restore-test && rm -rf restore-pg
```

## 3. Put it back into service

1. Stop the Coolify `api` application so nothing writes during the restore.
2. Restore into the production database (Coolify Postgres
   `gjplf0hzcuaufmnaryjqyjte`), replacing what's there:
   `docker exec -i gjplf0hzcuaufmnaryjqyjte pg_restore -U bspoke -d bspoke --clean --if-exists --no-owner < bspoke.dump`
   (copy the dump to the server first). On a new server, create the Coolify
   database as in `deploy/api/README.md` and restore into the empty database.
3. Start `api` and check `https://api.bspoke.social/health`.
