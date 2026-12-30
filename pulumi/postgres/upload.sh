#!/bin/sh
# Uploads the dump that dump.sh made. S3 encrypts it, and the bucket's lifecycle
# rule deletes it after 30 days, so this needs no permission to delete anything.
set -eu
key="$BACKUP_PREFIX/$(date -u +%Y-%m-%dT%H%M%SZ).dump"
aws s3 cp --only-show-errors --sse AES256 /backup/jp.dump "s3://$BACKUP_BUCKET/$key"
echo "Uploaded $key"
