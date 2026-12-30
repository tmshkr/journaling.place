#!/usr/bin/env bash
# Runs the tests of scripts/migrate-to-postgres against a throwaway MongoDB and
# Postgres in Docker. Arguments go to Vitest.
set -euo pipefail
cd "$(dirname "$0")/.."

name=jp-test-mongo
port=27028

# As in test-postgres.sh, which starts the Postgres.
docker create --name "$name" --publish "127.0.0.1:$port:27017" \
  --tmpfs /data/db --tmpfs /data/configdb mongo:8 >/dev/null
trap 'docker rm --force "$name" >/dev/null' EXIT
docker start "$name" >/dev/null

# The driver waits until it's ready.
TEST_MONGO_URI="mongodb://127.0.0.1:$port/" \
  VITEST_CONFIG=vitest.migration.config.mts \
  scripts/test-postgres.sh "$@"
