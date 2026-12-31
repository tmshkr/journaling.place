#! /bin/bash -e

BASE_URL=$(echo $NGROK_TUNNELS | jq -r '.[] | select(.name == "web") | .public_url')
database_url=$(echo $NGROK_TUNNELS | jq -r '.[] | select(.name == "postgres") | .public_url')

# parse tcp url
hostname=$(echo $database_url | cut -d'/' -f3 | cut -d':' -f1)
port=$(echo $database_url | cut -d':' -f3)
DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$hostname:$port/jp"

gh workflow run playwright.yaml \
  -f BASE_URL=$BASE_URL \
  -f DATABASE_URL=$DATABASE_URL \
  -f SSH_HOSTNAME=$SSH_HOSTNAME \
  -f SSH_USER=$SSH_USER \
  -f SSH_PORT=$SSH_PORT \
  -f SSH_HOST_PUBLIC_KEY="$SSH_HOST_PUBLIC_KEY" \
  --ref $GITHUB_REF_NAME

# Set Output
echo "BASE_URL=$BASE_URL" >>$GITHUB_OUTPUT
