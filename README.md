# bspoke

Group chat on atproto Spaces. Planning and progress: `docs/M0.md` to `docs/M4.md`. Outside services and where they are managed: `docs/SERVICES.md`.

| Path | What |
|---|---|
| `app/` | Expo (React Native) app, iOS and Android |
| `backend/` | Go API (`api.bspoke.social`) |
| `lexicons/` | `social.bspoke.*` schemas and generated TS + Go types |
| `deploy/` | Production on Coolify: PDS + backups, website, backend (`deploy/api`) |
| `dev/` | Local-stack helpers |
| `spikes/` | Throwaway M0 spike code |

npm workspaces: `app`, `lexicons`. Go workspace (`go.work`): `backend`, `lexicons`.

## Local development

```sh
npm install                          # JS deps; generates the lexicon TS types
docker compose up -d --wait --build  # Postgres, PLC directory, PDS, backend
./dev/smoke.sh                       # account + space write against the local PDS
```

Local services (all on 127.0.0.1): backend `:8080` (as `did:web:localhost%3A8080`), PDS `:2583` (handles
`*.test`, admin password `dev-admin-password`), PLC directory `:2582`,
Postgres `:5432` (`bspoke`/`bspoke`, databases `bspoke` and `plc`). Accounts
made here only exist in the local PLC directory.

Checks:

```sh
npm run check                            # lexicon tests, app typecheck + lint
go test ./backend/... ./lexicons/...     # Go unit tests (./... at the root doesn't cross modules)
./dev/go-test.sh                         # Go tests incl. integration tests against the compose stack
```

App on a device (dev client): see `app/README.md`.
