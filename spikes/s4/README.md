# S4 spike: membership changes on a live Space

Throwaway code for M2 spike S4 (see `docs/M2.md` for the results). It drives
the test space `at:space/<s1a>/social.bspoke.group/s4-test` on the production
PDS with the S1 test accounts: s1a owns the space, s1b joins and leaves.

## Run

```sh
ip=$(ssh hetzner 'docker inspect bspoke-sync-7i4cnxyxcglo3e623nh7v3za --format "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}"')
ssh -f -N -L 127.0.0.1:3002:$ip:3002 hetzner

GOWORK=off go build -o s4 .
./s4 setup                 # create the space, s1a as member
./s4 sync -grant a         # consume it through the sync service (owner's grant)
./s4 member add b          # putMembers; also: readonly, remove (removeMembers)
./s4 write b "hello"       # write as s1b
./s4 authorize b           # can s1b get a read credential now?
./s4 stale                 # does a credential issued before removal keep working?
./s4 removewriter b
```

`GOWORK=off` because the repo's `go.work` doesn't include spikes. Credentials
come from `~/.config/bspoke/test-accounts.env` and `broker-token`.
