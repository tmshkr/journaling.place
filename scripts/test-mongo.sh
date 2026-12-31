#!/usr/bin/env bash
# Runs the tests that need MongoDB against a throwaway one in Docker.
# Arguments go to Vitest.
set -euo pipefail
cd "$(dirname "$0")/.."

name=jp-test-mongo
port=27028

# Created before it's started, so that the trap also removes one that fails to
# start. If the name is taken, this fails and the other container is left alone.
# The data is in memory, so no volumes are left behind.
docker create --name "$name" --publish "127.0.0.1:$port:27017" \
  --tmpfs /data/db --tmpfs /data/configdb mongo:8 --replSet rs0 >/dev/null
trap 'docker rm --force "$name" >/dev/null' EXIT
docker start "$name" >/dev/null

mongo_eval() {
  docker exec "$name" mongosh --quiet --eval "$1"
}

wait_until() {
  for _ in $(seq 1 60); do
    if [[ "$(mongo_eval "$1" 2>/dev/null)" == *true* ]]; then return; fi
    sleep 0.5
  done
  echo "MongoDB wasn't ready within 30 seconds" >&2
  docker logs --tail 20 "$name" >&2
  exit 1
}

wait_until 'db.runCommand({ ping: 1 }).ok === 1'
mongo_eval 'rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "127.0.0.1:27017" }] })' >/dev/null
# Transactions need a primary.
wait_until 'db.hello().isWritablePrimary'

# directConnection, because the replica set knows itself by the container's port.
TEST_MONGO_URI="mongodb://127.0.0.1:$port/?directConnection=true" \
  pnpm exec vitest run --config vitest.mongo.config.mts "$@"
