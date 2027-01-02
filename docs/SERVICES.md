# Services

Every outside service bspoke depends on: what it's for, where it's managed,
where its credentials live and what breaks without it. This repo is public:
**no secrets here**, only where they're kept. Credential files are on the Mac
in `~/.config/bspoke/` (mode 600) unless noted.

Last reviewed 2026-12-10.

## At a glance

| Service | Used for | Cost | If it's down |
|---|---|---|---|
| [Hetzner Cloud](#hetzner-cloud) | The one server | Monthly (see the Hetzner console) | Everything |
| [Coolify](#coolify) | Runs and deploys every server-side piece | Free (self-hosted) | No deploys; running apps keep running |
| [Cloudflare](#cloudflare) | Domain, DNS, backup storage (R2) | Domain renews yearly; R2 within the free tier | DNS: everything. R2: no new backups |
| [GitHub](#github) | Code, CI, deploy trigger | Free | No CI or deploys |
| [Expo / EAS](#expo--eas) | App builds, signing keys, push relay | Free tier | No pushes, no new builds |
| [Firebase](#firebase) | Android push delivery (FCM) | Free | No Android pushes |
| [Google Cloud](#google-cloud-oauth) | "Continue with Google" | Free | No Google sign-in |
| [PLC directory](#plc-directory) | Resolves every `did:plc` | Free, public | Accounts can't be resolved by other services |
| [UptimeRobot](#uptimerobot) | Alerts when the site or the API is down | Free plan | No alerts |
| [Container registries](#container-registries) | PDS and sync-service images | Free, public | Can't redeploy those two |
| Google Play Console | Android store releases | $25 once | Account only; no app yet (M4 T7) |
| [Apple Developer Program](#apple-developer-program) | iOS builds, the App Store, TestFlight, push, Sign in with Apple | $99/year | No iOS builds, updates or pushes |

## Hetzner Cloud

- **What:** one VM, `5.78.111.152` (Ubuntu 24.04, 4 GB RAM, 75 GB disk,
  Hillsboro), plus 4 GB swap.
- **Runs:** everything through Coolify: the PDS, backend API, Postgres, sync
  service, the bspoke.social website and the backup sidecars. It also hosts
  unrelated apps (pulse-check, bakeoff).
- **Access:** `ssh hetzner`; details, keys and firewall notes in
  `~/src/hetzner/README.md` (outside this repo). Only ports 22, 80 and 443
  are reachable from outside.
- **Backups:** no Hetzner snapshots. The data that matters (PDS, Postgres)
  goes to R2 nightly; see [Cloudflare](#cloudflare).
- **Single point of failure:** losing the server means restoring from R2 onto
  a new one (`deploy/pds/RESTORE.md`, `deploy/postgres-backup/RESTORE.md`).

## Coolify

- **What:** self-hosted deploy platform on the Hetzner server (version 4.5 at
  last check). Its Caddy proxy terminates TLS (Let's Encrypt) for every host.
- **Dashboard:** https://admin.5.78.111.152.sslip.io. API token for scripts:
  `~/.config/coolify/token`.
- **Project `bspoke`:**

  | Piece | Coolify UUID | Config in this repo |
  |---|---|---|
  | PDS + its backup sidecar | `dmdvrzgd8z1dgvxeb6ar6j3n` | `deploy/pds/` |
  | Backend API | `di3vgev6qgzdx57eyuk9m2ge` | `deploy/api/README.md` |
  | Postgres | `gjplf0hzcuaufmnaryjqyjte` | `deploy/api/README.md` |
  | Postgres backup sidecar | `evon6qrhkgjp53uuna5vekbh` | `deploy/postgres-backup/` |
  | Sync service (jetstream-spaces) | `7i4cnxyxcglo3e623nh7v3za` | `deploy/sync/` |
  | Website (bspoke.social) | `hmkwhjsr5crsqkussewxcohf` | `deploy/web/` |

- **Secrets held only in Coolify env vars** (plus the copies listed):
  - PDS: JWT secret, admin password, PLC rotation key. All three are also in
    every encrypted R2 backup. Losing the rotation key means losing control
    of every account's DID.
  - API: `GROUP_ACCOUNT_SECRET` (copy: `group-account-secret`),
    `BRIDGE_SECRET` (copy: `bridge-secret`), `BROKER_SECRET` (copy:
    `broker-token`), the PDS admin password, the database URL (password copy:
    `postgres-password`). Changing the group or bridge secret locks the
    backend out of existing accounts; see `deploy/api/README.md`.
  - Backup sidecars: R2 keys and the restic password.

## Cloudflare

- **Registrar:** `bspoke.social`, bought 2026-12-05. Renews yearly.
- **DNS:** A records (DNS only, never proxied) for `@`, `pds`, `api`, `*`
  (handles) and `*.pds`, all to the Hetzner server. TXT records
  `_lexicon.bspoke.social`, `_lexicon.{actor,auth,chat,feed,group,moderation,notification,viewers}.bspoke.social`
  = `did=did:plc:u6c3rhoqg4ggaintjgbuahc7` (the lexicon publisher). A new
  lexicon namespace needs its own TXT record before publishing.
- **Email Routing:** `privacy@bspoke.social` forwards to the owner's inbox
  (set up 2026-12-10; the destination is set in the dashboard, not here).
  Cloudflare added its MX records (`route1-3.mx.cloudflare.net`), an SPF
  TXT at the root and a DKIM TXT at `cf2024-1._domainkey`. Receive only:
  nothing sends mail as bspoke.social.
- **R2:** bucket `bspoke-backups`, two encrypted restic repositories:
  `pds` (nightly 10:00 UTC) and `postgres` (nightly 10:15 UTC). Retention 7
  daily, 4 weekly, 6 monthly. Keys: `r2.env`; restic password:
  `restic-password`.
- **Restic password:** on the Mac, in Coolify, and in the password manager
  (2026-12-07). Without it the backups can't be read.
- **Restore drill:** 2026-12-07 (M5 T4); both repositories restored and
  checked in 18 s.

## GitHub

- **Repo:** https://github.com/adhurjaty/bspoke (public).
- **CI:** `.github/workflows/ci.yml` on PRs and pushes to `main` (JS, Go,
  embedded deploy files, integration stack).
- **Deploys:** a push webhook to Coolify redeploys the API on changes under
  `backend/` or `lexicons/`. Webhook secret copy: `coolify-webhook-secret`.
  Coolify deploys even if CI fails.

## Expo / EAS

- **Account / project:** `@adhurjaty/bspoke`, project ID
  `d21bfc42-e935-405a-9c69-c2580dbfe9b5`. Log in with `npx eas-cli login`.
- **Builds:** profiles in `app/eas.json`. `preview` makes the shareable
  Android APK; build artifact links expire after about two weeks.
- **Signing:** EAS generated and holds the Android keystore. Its SHA-1 is
  registered with Google sign-in and its SHA-256 in
  `deploy/web/public/.well-known/assetlinks.json` (App Links). Losing it
  means friends must uninstall and reinstall.
- **Push relay:** the backend sends to `exp.host`, which forwards to FCM
  and APNs. Expo's optional push access token ("enhanced security")
  is not enabled, so the push tokens themselves are what must stay private.
- **Env:** `GOOGLE_SERVICES_JSON` (file variable, sensitive) for the
  `preview`/`production` environments. Local copy: `google-services.json`.

## Firebase

- **Project:** `bspoke-58412` (a Google Cloud project of its own), Android app
  `social.bspoke`. Used only for FCM.
- **Credentials:** the FCM V1 service-account key is uploaded to EAS
  credentials (local copy: `fcm-service-account.json`); the app's
  `google-services.json` comes from here. `web-push-key` is the Web Push (VAPID)
  certificate (unused so far).

## Google Cloud (OAuth)

- **What:** OAuth clients for "Continue with Google", in a separate Google
  Cloud project (number `708171874870`): a web client (the backend checks ID
  tokens against it), an iOS client (both IDs in `app/src/lib/google.ts`), and
  Android clients for the debug key and the EAS key (`bspoke-android-eas`).
- **To do before Play releases:** a third Android client with Play's
  app-signing SHA-1 (M1).

## Apple Developer Program

- **Account:** individual, team `5TTW32BTLD` (the same ID the free personal
  team had). Enrolled 2026-12; renews yearly.
- **App:** bundle ID `social.bspoke` with Push Notifications and Sign in with
  Apple. App Store Connect record "bspoke social" ("bspoke" was taken; the
  home-screen name stays bspoke), app ID in `app/eas.json`.
- **App Store Connect API key** (Admin role), used by EAS and `altool`:
  `asc-api-key.p8`, with its key and issuer IDs in `asc-api.env`. `altool`
  finds the key through a link in `~/.appstoreconnect/private_keys/`.
- **APNs key** ("bspoke APNs", sandbox and production): `apns-key.p8`,
  uploaded to EAS credentials on expo.dev. Expo's push relay uses it.
- **Sign in with Apple key** (primary App ID `social.bspoke`): `siwa-key.p8`.
  The API signs its client secret with it to revoke a deleted account's Apple
  sign-in (M5 T9). Held in the API's Coolify env vars `APPLE_TEAM_ID`,
  `APPLE_SIGNIN_KEY_ID` and `APPLE_SIGNIN_KEY` (the file's contents); without
  them deletions still work but don't revoke.
- **Signing:** EAS holds the distribution certificate and the App Store
  provisioning profile (both to 2027-12-10).
- **Building and uploading** (`app/`), with `asc-api.env` loaded:
  1. `EXPO_NO_CAPABILITY_SYNC=1 npx eas-cli build -p ios --profile production`.
     EAS's capability sync fails on Sign in with Apple (Apple's API rejects
     the setting it sends), so the capabilities were turned on through the App
     Store Connect API instead and syncing stays off.
  2. Download the `.ipa` and upload it with
     `xcrun altool --upload-app -f <ipa> -t ios --apiKey <key ID> --apiIssuer <issuer ID>`.
     `eas submit` needs an interactive prompt to take the key.
- **TestFlight:** internal group "Team (Expo)" gets every build. External
  testing (the friends) needs a beta review for the first build.
- **App Store:** 1.0.0 live since 2026-12-26, 1.1.0 since 2026-12-27, at
  https://apps.apple.com/app/id6845842525 (listed). The invite page and home
  page link to it. Each new version needs its own build number and App
  Review; release is manual. The review account is `appreviewer` (password in
  `test-accounts.env`), in the "Book club" demo group.

## PLC directory

- **What:** https://plc.directory, the public registry run by Bluesky that
  maps `did:plc` identifiers to their PDS and keys. Our PDS writes to it when
  accounts are created or change handle; the PDS's rotation key (see
  [Coolify](#coolify)) controls our entries.
- **Accounts that matter:** `lexicons.bspoke.social`
  (`did:plc:u6c3rhoqg4ggaintjgbuahc7`, publishes the lexicons; password in
  `test-accounts.env`), every group account (passwords derived from
  `GROUP_ACCOUNT_SECRET`), and every user.

## UptimeRobot

- **Account:** the owner's email; alerts go to the same address.
- **Monitors** (every 5 minutes, alert on down and on recovery):
  `https://bspoke.social` and `https://api.bspoke.social/health`. `/health`
  answers 503 when the database is down, the indexer stream has been down
  for 5 minutes, or the reconciler has stopped running (M5 T3).
- **API key:** `~/.config/bspoke/uptimerobot` on the owner's Mac (the
  monitors were made through the API).

## Container registries

- `ghcr.io/bluesky-social/pds:0.4` (the PDS), public.
- `ghcr.io/adhurjaty/bspoke-sync` (the sync service): upstream
  `jetstream-spaces` at the commit we pin, plus the patches in
  `deploy/sync/patches/`. Built from `deploy/sync/Dockerfile` by the
  `sync image` workflow on pushes to `main` that touch it, and published under
  the tag in `deploy/sync/IMAGE_TAG`; the workflow never overwrites a tag and
  checks that `deploy/sync/compose.yaml` uses it. To change the image: edit the
  Dockerfile or a patch, bump `IMAGE_TAG` and the compose tag together, push,
  then apply the compose through the Coolify API and restart the service. The
  local stack builds the same Dockerfile (`dev/sync.compose.yaml`).
  - `repo-not-found-is-deleted.patch`: our PDS answers `getRepoStatus` for a
    deleted account with `RepoNotFound`, and the DID still resolves to it, so
    upstream never confirms the deletion and retries without end (the
    2026-12-11 incident below). With the PDS's origin listed in
    `JETSTREAM_SPACES_REPO_NOT_FOUND_IS_DELETED`, that answer counts as
    deleted. Reproduced and fixed on the local stack (2026-12-23).
  - Not patched: when a group is deleted (its last member leaves, or an
    account deletion takes a group nobody else is in), the sync service keeps
    asking for the space until its next catalogue check (up to a minute; our
    API answers `SpaceNotManaged`, and it logs "space authorization stopped"
    about once a second), withdraws it, then exits with code 0. Docker's
    restart policy brings it back `steady` in about 7 s and the indexer
    resumes from its cursor, so a group deletion costs about 10 s of indexing
    delay. Seen on production and reproduced on the local stack (2026-12-23).
- Other images come from Docker Hub (`postgres`, `caddy`, `alpine`, `busybox`).

## Incidents

### 2026-12-11 to 2026-12-13: nothing indexed for about 2½ days

- **What users saw:** messages sent from 2026-12-11 06:04 UTC on stayed on
  "Sent" and never appeared for anyone else. They were safe on the PDS the
  whole time; only indexing had stopped. Found 2026-12-13 ~21:10 UTC while
  testing M7 on an iPhone; fixed by 22:15.
- **Cause:** a test account was deleted (our PDS) at 06:00. The PDS marked
  it removed in its two group spaces' writer lists, correctly. The sync
  service (jetstream-spaces) still tried to finish with it: it checked the
  account's status (`getRepoStatus`) and handle about 45 times a second,
  got `RepoNotFound` each time, and treated it as temporary. Two effects:
  - **Rate limit.** The sync service and the API reach the PDS through the
    proxy from the same Docker gateway address, so they share one per-IP
    limit (3,000 requests per 5 minutes). The sync loop used it up, and the
    API's sign-ins and delegations for the sync service got 429s.
  - **A feedback loop in the API.** The sync service asks again as soon as a
    delegation is refused, and the API asked the PDS every time: about 15
    failed calls a second, 45,000 in three days. It used up the group
    accounts' own sign-in allowances too.
  - **No live stream.** The sync service never finished catching up, so it
    later refused the indexer's live connection (503).
- **Why nothing alerted:** `/health` stayed `ok`. The stream counted as
  connected (it just carried no events), and the reconciler kept running;
  its per-space errors don't fail `/health`.
- **Fixes, in order:**
  1. API: after a failed delegation, refuse that space from memory and
     retry after 5 seconds, doubling up to 5 minutes; log once
     (`5172d6b`).
  2. PDS restarted to clear its in-memory rate-limit counts (it has no
     Redis), then `PDS_RATE_LIMIT_BYPASS_IPS` set so our own services skip
     the per-IP limit (`bde430d`, applied through the Coolify API, two more
     restarts of ~15 s). The address they arrive as was found in the PDS's
     request logs (`x-forwarded-for`); the PDS matches exact addresses only.
     From then the reconciler indexed the missed messages.
  3. Sync service reset: stopped, `/data/jetstream-spaces` moved aside to
     `/data/jetstream-spaces.bak-20261213` in its volume, started. It rebuilt
     in under a minute, seeing the deleted account as removed from the
     start; the indexer replayed the new archive from the beginning. PDS
     traffic fell from ~2,900 requests a minute to ~20, and a test message
     was indexed in 0.4 s.
- **Follow-ups:**
  - `/health` should fail when the reconciler can't check any space for
    a while, or when no event has arrived despite writes on the PDS.
  - Deleting an account set off the sync service's loop. Fixed by patching
    the sync service (Container registries above).
  - The `.bak-20261213` folder was deleted on 2026-12-23, after ten healthy
    days (it was in the sync service's volume, not on the host's `/data`).

## Not set up yet

- **Google Play Console** (personal account, $25): the account exists, but
  publishing needs a physical Android device first. The friends will use a
  closed testing track rather than production (M5 D5), so the 12-tester,
  14-day rule doesn't apply. Until then friends install the EAS preview APK.
