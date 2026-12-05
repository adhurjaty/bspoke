# S1 spike: Spaces on our PDS

Throwaway code for M0 spike S1 (see `docs/M0.md`). It acts as the app side of
`jetstream-spaces`: serves the catalogue and authorization over the control
WebSocket, and consumes the private event stream, printing each event and
saving its cursor.

## Run

```sh
# private sync listener is only on the server's container network
ip=$(ssh hetzner 'docker inspect bspoke-sync-7i4cnxyxcglo3e623nh7v3za --format "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}"')
ssh -N -L 127.0.0.1:3002:$ip:3002 hetzner &

go build -o s1 .
./s1 sync                      # authority (s1a) password session as the grant
./s1 write a "hello"           # write as s1a (b = s1b)
./s1 login adhurjaty.bsky.social   # OAuth (browser) for the reader test
./s1 sync -grant me -extra-spaces <ref>,<ref>   # sync using the reader's grant
```

Credentials come from `~/.config/bspoke/test-accounts.env` and
`~/.config/bspoke/broker-token` (never in the repo).

`lexicons/` holds the spike schemas published from `lexicons.bspoke.social`.
T6 owns the real lexicons.
