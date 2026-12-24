# Backend deployment (api.bspoke.social)

Coolify builds and deploys the backend on every push to `main` that touches
`backend/` or `lexicons/`. The configuration lives in Coolify, not here; this
file records it.

- **Application** `api` (`di3vgev6qgzdx57eyuk9m2ge`), project bspoke /
  production. Source: public repo `adhurjaty/bspoke`, branch `main`,
  Dockerfile build pack, base directory `/`, Dockerfile `/backend/Dockerfile`,
  port 8080. Health check `GET /health` on 8080.
- **Watch paths:** `backend/**`, `lexicons/**`. Other pushes don't deploy.
- **Commit in `/health`:** "Include source commit in build" is on, so Coolify
  passes `SOURCE_COMMIT`, which the Dockerfile links into `main.version`.
- **Env (runtime only):** `DATABASE_URL` (the `postgres` database below),
  `PUBLIC_HOST=api.bspoke.social`, `PDS_ADMIN_PASSWORD` (same value as the
  PDS service's), `GROUP_ACCOUNT_SECRET` (copy in
  `~/.config/bspoke/group-account-secret`). The group secret derives every
  group account's password: changing it locks the backend out of existing
  groups. If it's lost, set a new one and reset each group account's password
  with the PDS admin API (`com.atproto.admin.updateAccountPassword`).
  `BRIDGE_SECRET` (copy in `~/.config/bspoke/bridge-secret`) does the same
  for Google (and later Apple) users' accounts, with the same warning.
  The group secret also derives invite codes (only their hashes are stored),
  so changing it breaks every outstanding invite link too.
  `SYNC_URL=http://bspoke-sync-7i4cnxyxcglo3e623nh7v3za:3002` and
  `BROKER_SECRET` (copy in `~/.config/bspoke/broker-token`) turn on the
  indexer (T1): the API dials the sync service's broker port over Coolify's
  shared `coolify` network, so the sync service needs "Connect to predefined
  network" (`connect_to_docker_network`) on. Unset `SYNC_URL` and the API runs
  without indexing. Only one broker connection works at a time: stop any spike
  consumer first. The cursor lives in `sync_cursors`, so restarts resume.
  Optional: `GOOGLE_CLIENT_IDS` overrides the accepted Google client IDs
  (default: the web client in `backend/cmd/api/main.go`); `INVITE_BASE_URL`
  (default `https://bspoke.social/i/`); `WEB_ORIGINS` (default
  `https://bspoke.social`), the origins allowed to fetch invite previews; `GROUP_CREATOR_DIDS`
  (default empty), DIDs that may create a group without already belonging
  to one (M2-D2). Unset in production: every existing owner is a member of
  their own group, and new people arrive through invites. Never set it to
  `*` here; that's for the local stack.
  `MODERATOR_DIDS` (default empty), DIDs that can review and act on reports
  in any group (take down, dismiss, remove the author) and get a push for
  each new report: the developer, who answers for reports within 24 hours
  (App Store guideline 1.2). Production: the owner's own account.
- **Client IPs:** the invite preview's rate limit keys on the rightmost
  `X-Forwarded-For` entry, which is only trustworthy because Caddy faces
  clients directly and replaces that header. If Cloudflare proxying is ever
  turned on for api.bspoke.social, switch the limiter to `CF-Connecting-IP`.
- **Database:** Coolify Postgres `postgres` (`gjplf0hzcuaufmnaryjqyjte`),
  `postgres:18-alpine`, user and database `bspoke`, reachable only on the
  `coolify` network. Password in `~/.config/bspoke/postgres-password` on the
  Mac. Migrations run when the backend starts.
  Backed up nightly by `deploy/postgres-backup/` (restore: `RESTORE.md` there).
- **Proxy labels** (custom labels, replacing Coolify's generated ones):

  ```
  caddy_0=https://api.bspoke.social
  caddy_0.tls.issuer=acme
  caddy_0.encode=zstd gzip
  caddy_0.header=-Server
  caddy_0.reverse_proxy={{upstreams 8080}}
  caddy_ingress_network=coolify
  ```

  `tls.issuer acme` is required: without its own TLS policy the host falls
  under the PDS's `*.bspoke.social` on-demand policy, which refuses it
  (TLS "internal error").
- **Deploy trigger:** GitHub webhook (push events) to
  `https://admin.5.78.111.152.sslip.io/webhooks/source/github/events/manual`,
  signed with the app's GitHub webhook secret (copy in
  `~/.config/bspoke/coolify-webhook-secret`).

Manual deploy: `POST /api/v1/deploy` with `{"uuid":"di3vgev6qgzdx57eyuk9m2ge"}`
(see `~/src/hetzner/README.md` for API access).

Note: Coolify deploys on push whether or not tests pass. Once CI exists (T7),
consider deploying from CI after tests instead.
