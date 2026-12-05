#!/bin/sh
# All Go tests, including the integration tests that need the compose stack
# (docker compose up -d --wait first).
set -eu
cd "$(dirname "$0")/.."
export TEST_DATABASE_URL='postgres://bspoke:bspoke@localhost:5432/bspoke?sslmode=disable'
export TEST_PDS_URL=http://localhost:2583 TEST_PLC_URL=http://localhost:2582 TEST_PDS_ADMIN_PASSWORD=dev-admin-password
go test "$@" ./backend/... ./lexicons/...
