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
