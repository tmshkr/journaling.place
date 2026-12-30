#!/bin/sh
# Starts the production image (Dockerfile): migrates the database, seeds the
# journaling prompts, then hands over to pm2-runtime, which runs the apps
# in pm2/ecosystem.config.js. `exec` makes pm2-runtime PID 1, so it receives the
# container's SIGTERM and stops the apps cleanly.
# https://pm2.keymetrics.io/docs/usage/docker-pm2-nodejs/
set -e
cd "$(dirname "$0")/.."
PATH="$PWD/node_modules/.bin:$PATH"

# Loading the config validates the environment (packages/env). Do it before the
# database is changed, and because pm2-runtime exits with 0 if it fails there.
node pm2/ecosystem.config.js

prisma migrate deploy
prisma db seed
# --formatted prefixes each log line with its app, as turbo did.
exec pm2-runtime start pm2/ecosystem.config.js --formatted
