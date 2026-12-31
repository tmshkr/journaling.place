#!/usr/bin/env bash
# Runs the tests that need a real Postgres against a throwaway one in Docker.
# Arguments go to Vitest, and VITEST_CONFIG names another config than its own.
set -euo pipefail
cd "$(dirname "$0")/.."

name=jp-test-postgres
port=25432

# Created before it's started, so that the trap also removes one that fails to
# start. If the name is taken, this fails and the other container is left alone.
# The data is in memory, so no volumes are left behind. Its time zone isn't UTC,
# to show that the app doesn't depend on that.
docker create --name "$name" --publish "127.0.0.1:$port:5432" \
  --tmpfs /var/lib/postgresql --env POSTGRES_PASSWORD=test-only \
  postgres:19 -c timezone=Asia/Tokyo -c fsync=off -c max_connections=300 \
  >/dev/null
trap 'docker rm --force "$name" >/dev/null' EXIT
docker start "$name" >/dev/null

wait_until_ready() {
  for _ in $(seq 1 60); do
    # Over TCP, which the server only takes once it has set itself up.
    if docker exec "$name" pg_isready -q -h 127.0.0.1 -U postgres; then return; fi
    sleep 0.5
  done
  echo "Postgres wasn't ready within 30 seconds" >&2
  docker logs --tail 20 "$name" >&2
  exit 1
}
wait_until_ready

TEST_DATABASE_URL="postgresql://postgres:test-only@127.0.0.1:$port/postgres" \
  pnpm exec vitest run --config "${VITEST_CONFIG:-vitest.postgres.config.mts}" "$@"
