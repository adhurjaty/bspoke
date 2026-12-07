#!/bin/sh
# Throwaway harness for M5 spike S1 (docs/M5.md): where the indexer can miss
# messages, and what a reconciler can compare Postgres against.
# Runs against the local stack with the sync service:
#
#   docker compose -f compose.yaml -f dev/sync.compose.yaml up -d
#
#   s1.sh setup               two new accounts (a owns a new group, b joins it)
#   s1.sh send <a|b> <n> <tag>  n messages "<tag> i/n" into the group
#   s1.sh count <tag>         messages with that tag: in Postgres vs on the PDS
#   s1.sh writers             listWriters for the group's space
#   s1.sh status              sync service phase, archiveId and the indexer cursor
#
# State (local dev accounts, throwaway passwords) goes in ./state.env.
set -eu
cd "$(dirname "$0")"
PDS=http://localhost:2583 API=http://localhost:8080
ADMIN="admin:dev-admin-password" PASS=s1-local-pass
AUD='did:web:localhost%253A8080%23bspoke_api'
j() { python3 -c "import sys,json; print(json.load(sys.stdin)$1)"; }
psql() { docker exec bspoke-postgres-1 psql -U bspoke -d bspoke -tAc "$1"; }
[ -f state.env ] && . ./state.env

account() { # name -> "did token"
  code=$(curl -sS --fail-with-body -u "$ADMIN" -H 'content-type: application/json' -d '{"useCount":1}' \
    $PDS/xrpc/com.atproto.server.createInviteCode | j "['code']")
  curl -sS --fail-with-body -H 'content-type: application/json' \
    -d "{\"handle\":\"$1.test\",\"email\":\"$1@example.test\",\"password\":\"$PASS\",\"inviteCode\":\"$code\"}" \
    $PDS/xrpc/com.atproto.server.createAccount | j "['did']"
}
token() { # a|b -> access token
  h=$(eval echo "\$${1}_HANDLE")
  curl -sS --fail-with-body -H 'content-type: application/json' \
    -d "{\"identifier\":\"$h\",\"password\":\"$PASS\"}" $PDS/xrpc/com.atproto.server.createSession | j "['accessJwt']"
}
sa() { # token lxm -> service-auth token
  curl -sS --fail-with-body -H "authorization: Bearer $1" \
    "$PDS/xrpc/com.atproto.server.getServiceAuth?aud=$AUD&lxm=$2" | j "['token']"
}
q() { python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=''))" "$1"; }

case "${1:-}" in
setup)
  n="m5s1$(date +%s)"
  a_did=$(account "${n}a"); b_did=$(account "${n}b")
  cat > state.env <<EOF
a_HANDLE=${n}a.test
a_DID=$a_did
b_HANDLE=${n}b.test
b_DID=$b_did
EOF
  . ./state.env
  ta=$(token a); tb=$(token b)
  SPACE=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa "$ta" social.bspoke.group.createGroup)" -H 'content-type: application/json' \
    -d "{\"name\":\"S1 group\",\"clientKey\":\"$n\"}" $API/xrpc/social.bspoke.group.createGroup | j "['space']")
  link=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa "$ta" social.bspoke.group.getInviteLink)" \
    "$API/xrpc/social.bspoke.group.getInviteLink?space=$(q "$SPACE")" | j "['url']")
  curl -sS --fail-with-body -o /dev/null -H "authorization: Bearer $(sa "$tb" social.bspoke.group.joinGroup)" -H 'content-type: application/json' \
    -d "{\"code\":\"${link##*/}\"}" $API/xrpc/social.bspoke.group.joinGroup
  echo "SPACE=$SPACE" >> state.env
  echo "group $SPACE: a=${n}a.test (owner), b=${n}b.test"
  ;;
send)
  who=$2 n=$3 tag=$4 did=$(eval echo "\$${2}_DID") tok=$(token "$2") i=1
  while [ $i -le "$n" ]; do
    curl -sS --fail-with-body -o /dev/null -H "authorization: Bearer $tok" -H 'content-type: application/json' \
      -d "{\"space\":\"$SPACE\",\"repo\":\"$did\",\"collection\":\"social.bspoke.chat.message\",\"record\":{\"\$type\":\"social.bspoke.chat.message\",\"text\":\"$tag $i/$n\",\"topic\":\"general\",\"createdAt\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\"}}" \
      $PDS/xrpc/com.atproto.space.createRecord
    i=$((i + 1))
  done
  echo "sent $n as $who: \"$tag 1/$n\" .. \"$tag $n/$n\""
  ;;
count)
  tag=$2
  db=$(psql "select count(*) from messages where space = '$SPACE' and text like '$tag %' and deleted_at is null")
  pds=0
  for who in a b; do
    did=$(eval echo "\$${who}_DID") tok=$(token $who) cursor=""
    while :; do
      page=$(curl -sS --fail-with-body -H "authorization: Bearer $tok" \
        "$PDS/xrpc/com.atproto.space.listRecords?space=$(q "$SPACE")&repo=$did&collection=social.bspoke.chat.message&limit=100${cursor:+&cursor=$cursor}")
      c=$(echo "$page" | python3 -c "import sys,json; r=json.load(sys.stdin)['records']; print(sum(1 for x in r if x['value']['text'].startswith(sys.argv[1]+' ')))" "$tag")
      pds=$((pds + c))
      cursor=$(echo "$page" | j ".get('cursor','')")
      [ -n "$cursor" ] || break
    done
  done
  echo "$tag: postgres=$db pds=$pds"
  ;;
writers)
  curl -sS --fail-with-body -H "authorization: Bearer $(token a)" \
    "$PDS/xrpc/com.atproto.space.listWriters?space=$(q "$SPACE")&limit=100" | python3 -m json.tool
  ;;
status)
  docker exec bspoke-pds-1 wget -qO- http://127.0.0.1:3002/xrpc/network.bsky.jetstream.spaces.getStatus |
    python3 -c "import sys,json; j=json.load(sys.stdin); print('phase', j['phase'], 'archiveId', j['archiveId'], 'spaces', j['completedSpaces'], '/', j['knownSpaces'])"
  echo "indexer cursor: $(psql "select seq from sync_cursors where name = 'chat'")"
  ;;
*) sed -n '2,14p' "$0"; exit 1 ;;
esac
