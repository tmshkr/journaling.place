#!/bin/sh
# Starts the dev image (Dockerfile.dev) like scripts/start.sh starts the
# production one, but runs each app's `dev` script (pm2/ecosystem.dev.config.js).
set -e
cd "$(dirname "$0")/.."
PATH="$PWD/node_modules/.bin:$PATH"

# Loading the config validates the environment (packages/env). Do it before the
# database is changed, and because pm2-runtime exits with 0 if it fails there.
node pm2/ecosystem.dev.config.js

prisma migrate deploy
prisma db seed

# Prints the site's address once it answers, after the apps' own startup logs.
(
  until curl -fs -o /dev/null http://localhost:8080/api/info; do sleep 1; done
  printf '\n🚀  Ready at %s\n\n' "$BETTER_AUTH_URL"
) &

exec pm2-runtime start pm2/ecosystem.dev.config.js --formatted
