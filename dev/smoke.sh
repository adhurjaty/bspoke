#!/bin/sh
# Smoke test for the local stack (docker compose up -d --wait first):
# creates an account on the local PDS, checks its DID is in the local PLC
# directory, creates a group space and writes a chat message to it.
set -eu
PDS=http://localhost:2583 PLC=http://localhost:2582 API=http://localhost:8080
ADMIN="admin:dev-admin-password"
j() { python3 -c "import sys,json; print(json.load(sys.stdin)$1)"; }

curl -sS --fail-with-body $API/health >/dev/null
code=$(curl -sS --fail-with-body -u "$ADMIN" -H 'content-type: application/json' -d '{"useCount":1}' \
  $PDS/xrpc/com.atproto.server.createInviteCode | j "['code']")
name="smoke$(date +%s)"
session=$(curl -sS --fail-with-body -H 'content-type: application/json' \
  -d "{\"handle\":\"$name.test\",\"email\":\"$name@example.test\",\"password\":\"smoke-pass\",\"inviteCode\":\"$code\"}" \
  $PDS/xrpc/com.atproto.server.createAccount)
did=$(echo "$session" | j "['did']"); token=$(echo "$session" | j "['accessJwt']")
curl -sS --fail-with-body $PLC/$did >/dev/null
echo "account $name.test ($did) is in the local PLC"

space=$(curl -sS --fail-with-body -H "authorization: Bearer $token" -H 'content-type: application/json' \
  -d '{"spaceType":"social.bspoke.group","skey":"smoke","policy":{"$type":"com.atproto.memberspace.policy","publicRead":false,"publicWrite":false}}' \
  $PDS/xrpc/com.atproto.space.createSpace | j "['space']")
curl -sS --fail-with-body -H "authorization: Bearer $token" -H 'content-type: application/json' \
  -d "{\"space\":\"$space\",\"members\":[{\"did\":\"$did\",\"read\":true,\"write\":true}]}" \
  $PDS/xrpc/com.atproto.memberspace.putMembers >/dev/null
uri=$(curl -sS --fail-with-body -H "authorization: Bearer $token" -H 'content-type: application/json' \
  -d "{\"space\":\"$space\",\"repo\":\"$did\",\"collection\":\"social.bspoke.chat.message\",\"record\":{\"\$type\":\"social.bspoke.chat.message\",\"text\":\"hello\",\"topic\":\"general\",\"createdAt\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\"}}" \
  $PDS/xrpc/com.atproto.space.createRecord | j "['uri']")
echo "space write OK: $uri"

# Create a group through the backend with a service-auth token, then list it.
AUD='did:web:localhost%253A8080%23bspoke_api' # did:web:localhost%3A8080#bspoke_api, URL-encoded
sa() { curl -sS --fail-with-body -H "authorization: Bearer $token" \
  "$PDS/xrpc/com.atproto.server.getServiceAuth?aud=$AUD&lxm=$1" | j "['token']"; }
group=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.createGroup)" -H 'content-type: application/json' \
  -d "{\"name\":\"Smoke group\",\"clientKey\":\"$name-group\"}" $API/xrpc/social.bspoke.group.createGroup | j "['space']")
listed=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.getGroups)" \
  $API/xrpc/social.bspoke.group.getGroups | j "['groups'][0]['space']")
[ "$listed" = "$group" ] || { echo "getGroups returned $listed, want $group"; exit 1; }
echo "group created and listed: $group"

# The owner's invite link: stable until reset.
q=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=''))" "$group")
link() { curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.getInviteLink)" \
  "$API/xrpc/social.bspoke.group.getInviteLink?space=$q" | j "['url']"; }
first=$(link); [ "$(link)" = "$first" ] || { echo "getInviteLink changed without a reset"; exit 1; }
reset=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.resetInviteLink)" -H 'content-type: application/json' \
  -d "{\"space\":\"$group\"}" $API/xrpc/social.bspoke.group.resetInviteLink | j "['url']")
[ "$reset" != "$first" ] && [ "$(link)" = "$reset" ] || { echo "resetInviteLink didn't replace the link"; exit 1; }
echo "invite link fetched and reset: ${reset%/*}/…"

# The public preview: the group's name for the current code, InvalidInvite for the old one.
preview() { curl -sS -o /dev/null -w '%{http_code}' "$API/xrpc/social.bspoke.group.getInvitePreview?code=${1##*/}"; }
gname=$(curl -sS --fail-with-body "$API/xrpc/social.bspoke.group.getInvitePreview?code=${reset##*/}" | j "['name']")
[ "$gname" = "Smoke group" ] && [ "$(preview "$first")" = 404 ] || { echo "preview: got '$gname', old link $(preview "$first")"; exit 1; }
echo "invite preview shows the name; the old link is invalid"

# A second account joins with the link and then lists the group.
code=$(curl -sS --fail-with-body -u "$ADMIN" -H 'content-type: application/json' -d '{"useCount":1}' \
  $PDS/xrpc/com.atproto.server.createInviteCode | j "['code']")
token=$(curl -sS --fail-with-body -H 'content-type: application/json' \
  -d "{\"handle\":\"${name}b.test\",\"email\":\"${name}b@example.test\",\"password\":\"smoke-pass\",\"inviteCode\":\"$code\"}" \
  $PDS/xrpc/com.atproto.server.createAccount | j "['accessJwt']")
joined=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.joinGroup)" -H 'content-type: application/json' \
  -d "{\"code\":\"${reset##*/}\"}" $API/xrpc/social.bspoke.group.joinGroup | j "['space']")
listed=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.getGroups)" \
  $API/xrpc/social.bspoke.group.getGroups | j "['groups'][0]['space']")
[ "$joined" = "$group" ] && [ "$listed" = "$group" ] || { echo "join: joined $joined, listed $listed, want $group"; exit 1; }
echo "second account ${name}b.test joined with the link and lists the group"

q=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=''))" "$group")
# No indexer locally (no sync service), so history is empty; this checks the
# route, service auth and membership check.
msgs=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.chat.getMessages)" \
  "$API/xrpc/social.bspoke.chat.getMessages?space=$q&topic=general" | j "['messages'].__len__()")
[ "$msgs" = 0 ] || { echo "messages: $msgs (want 0)"; exit 1; }
feed=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.feed.getHome)" \
  "$API/xrpc/social.bspoke.feed.getHome?limit=10" | j "['feed'].__len__()")
[ "$feed" = 0 ] || { echo "home feed: $feed (want 0)"; exit 1; }
# The second account makes a subgroup with the first: a second space under
# the same group account, listed (not secret) and nested in getGroups.
sub=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.createSubgroup)" -H 'content-type: application/json' \
  -d "{\"parent\":\"$group\",\"name\":\"Smoke subgroup\",\"members\":[\"$did\"],\"clientKey\":\"$name-sub\"}" \
  $API/xrpc/social.bspoke.group.createSubgroup | j "['space']")
nested=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.getGroups)" \
  $API/xrpc/social.bspoke.group.getGroups | j "['groups'][0]['subgroups'][0]['space']")
[ "$nested" = "$sub" ] && [ "${sub%/*/*}" = "${group%/*/*}" ] || { echo "subgroup $sub, nested $nested; want it under $group's account"; exit 1; }
echo "subgroup created under the group's account and nested in getGroups"
count=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.getMembers)" \
  "$API/xrpc/social.bspoke.group.getMembers?space=$q" | j "['members'].__len__()")
curl -sS --fail-with-body -o /dev/null -H "authorization: Bearer $(sa social.bspoke.group.leaveGroup)" -H 'content-type: application/json' \
  -d "{\"space\":\"$group\"}" $API/xrpc/social.bspoke.group.leaveGroup
left=$(curl -sS --fail-with-body -H "authorization: Bearer $(sa social.bspoke.group.getGroups)" \
  $API/xrpc/social.bspoke.group.getGroups | j "['groups'].__len__()")
[ "$count" = 2 ] && [ "$left" = 0 ] || { echo "members: $count (want 2); groups after leaving: $left (want 0)"; exit 1; }
echo "member list has both accounts; ${name}b.test left the group"
