#!/bin/sh
# Starts the dev image (Dockerfile.dev) like scripts/start.sh starts the
# production one, but runs each app's `dev` script (ecosystem.dev.config.js).
set -e
cd "$(dirname "$0")/.."
PATH="$PWD/node_modules/.bin:$PATH"

prisma db push
prisma db seed
exec pm2-runtime start ecosystem.dev.config.js --formatted
