#!/bin/sh
# Runs a Docker Compose command on the dev stack, e.g. `scripts/docker-dev.sh up`.
# Its settings come from .env.docker, or from .env.example if there isn't one.
set -e
cd "$(dirname "$0")/.."

env_file=.env.docker
if [ ! -f "$env_file" ]; then
  env_file=.env.example
  echo "No .env.docker found, so using $env_file" >&2
fi

if [ "$1" = up ]; then
  # Here, not in the container, which can't write to the mounted source.
  node scripts/download-webllm-runtime.mjs --optional
fi

exec docker compose --env-file "$env_file" -f docker-compose.yml -f docker-compose.dev.yml "$@"
