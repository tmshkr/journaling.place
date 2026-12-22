#!/bin/bash
# Settles the root password, then hands over to the official entrypoint: the
# one in MONGO_INITDB_ROOT_PASSWORD, or a random one if that is empty. It is
# left in a file for the healthcheck and, through a volume, for the app.
set -euo pipefail
file=/secrets/mongo-password

stored=$(cat "$file" 2>/dev/null || true)
password=${MONGO_INITDB_ROOT_PASSWORD:-${stored:-$(openssl rand -hex 24)}}

if [[ ! $password =~ ^[A-Za-z0-9._~-]+$ ]]; then
  echo "The Mongo password goes into a connection string: use only letters, digits and . _ ~ -" >&2
  exit 1
fi
# Mongo sets the password only when it creates its data.
if [[ -n $stored && $password != "$stored" ]]; then
  echo "This database was created with another password. Use that one, or delete the volumes to start over." >&2
  exit 1
fi

if [[ -z $stored ]]; then
  mkdir -p "$(dirname "$file")"
  printf %s "$password" >"$file"
  chmod 444 "$file" # The app doesn't run as root.
fi

export MONGO_INITDB_ROOT_PASSWORD=$password
exec docker-entrypoint.sh "$@"
