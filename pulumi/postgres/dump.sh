#!/bin/sh
# Dumps the app's database to /backup, for upload.sh. PG* variables say where it is.
set -eu
pg_dump --format=custom --no-owner --file=/backup/jp.dump
# Fails if the file can't be read back.
pg_restore --list /backup/jp.dump >/dev/null
