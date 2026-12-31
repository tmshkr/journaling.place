#!/bin/sh
# Creates the app's user and its database. Postgres's image runs it once, when it
# creates its data. The user owns its database, so that it can migrate it, but
# isn't a superuser.
set -eu
psql -v ON_ERROR_STOP=1 --username postgres --set app_password="$APP_PASSWORD" <<'SQL'
CREATE ROLE jp LOGIN PASSWORD :'app_password';
CREATE DATABASE jp OWNER jp;
SQL
