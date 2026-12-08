#!/usr/bin/env bash
# Download a Supabase database to script/dumps/<prod|test>-<date>.dump
# Read-only on the server: pg_dump only reads.
#
#   script/areas/dump.sh prod
#   script/areas/dump.sh test
#
# Connection strings go in script/areas/.env (never committed); see .env.example.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
case "${1:-}" in
  prod) var=PROD_DB_URL ;;
  test) var=TEST_DB_URL ;;
  *) echo "Usage: $0 prod|test" >&2; exit 1 ;;
esac

[ -f "$here/.env" ] || { echo "Missing $here/.env: copy .env.example to .env and fill it in." >&2; exit 1; }
set -a; . "$here/.env"; set +a
url="${!var:-}"
[ -n "$url" ] || { echo "$var is empty in $here/.env" >&2; exit 1; }

dumps="$(cd "$here/.." && pwd)/dumps"
mkdir -p "$dumps"
out="$dumps/$1-$(TZ=Asia/Dhaka date +%Y-%m-%d-%H%M).dump"
host="$(printf '%s' "$url" | sed -E 's#^[^@]*@([^:/?]+).*#\1#')"
user="$(printf '%s' "$url" | sed -E 's#^[a-z]+://([^:@]+).*#\1#')"

echo "Database : $1"
echo "User     : $user      (postgres.<project ref>: check it is the $1 project)"
echo "Host     : $host"
echo "File     : $out"
pg_dump "$url" -Fc --no-owner --no-privileges -f "$out"
echo "Done     : $(du -h "$out" | cut -f1)"
echo
echo "Next: node script/areas/areas.mjs review $out"
