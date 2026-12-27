FROM caddy:2 AS caddy
# cp drops the file capability for ports below 1024: the image's Caddy listens
# on 8080, and rootless Docker can refuse to run a binary that has one.
RUN cp /usr/bin/caddy /caddy

FROM node:22-slim AS base
# pm2 needs ps, from procps, to stop an app's child processes too.
RUN apt-get update -y && apt-get install -y openssl curl jq git procps
RUN groupadd -r docker && useradd -m -r -g docker docker
WORKDIR /app

# The AI models' runtime files. In a stage of their own, so that a build only
# downloads them again when they change.
FROM base AS webllm-runtime
COPY apps/web/src/services/webllmRuntime.json apps/web/src/services/
COPY scripts/download-webllm-runtime.mjs scripts/
RUN node scripts/download-webllm-runtime.mjs

FROM base AS deps

# pnpm switches to the version package.json pins. Only some workspaces are
# installed here, so it must not check for the others before running a script.
RUN npm install -g pnpm@12
ENV pnpm_config_verify_deps_before_run=false

#START pnpm deps
COPY apps/prompt-of-the-day/package.json apps/prompt-of-the-day/package.json
COPY apps/trpc-server/package.json apps/trpc-server/package.json
COPY apps/web/package.json apps/web/package.json
COPY package.json package.json
COPY packages/common/package.json packages/common/package.json
COPY packages/env/package.json packages/env/package.json
COPY packages/eslint-config-custom/package.json packages/eslint-config-custom/package.json
COPY packages/mailer/package.json packages/mailer/package.json
COPY packages/tsconfig/package.json packages/tsconfig/package.json
COPY pnpm-lock.yaml pnpm-lock.yaml
COPY pnpm-workspace.yaml pnpm-workspace.yaml
#END pnpm deps

RUN PUPPETEER_SKIP_DOWNLOAD=true pnpm install --frozen-lockfile

FROM deps AS builder

COPY ./ ./
RUN pnpm exec prisma generate

ARG CDN_PREFIX

RUN pnpm run test
RUN pnpm run build
RUN ./scripts/copy-build-output.sh
RUN mkdir -p build_output/.turbo/cache

# Only the turbo cache, for k8s-deploy.yaml to export and reuse in later builds.
FROM scratch AS turbo-cache
COPY --from=builder /app/.turbo /

FROM base AS runner
# pm2-runtime runs the apps (pm2/ecosystem.config.js) as PID 1.
# https://pm2.keymetrics.io/docs/usage/docker-pm2-nodejs/
RUN npm install -g pm2@7
COPY --from=caddy /caddy /usr/local/bin/caddy
# Straight to where the built web app looks, which keeps them out of the turbo cache.
COPY --from=webllm-runtime --chown=docker:docker /app/apps/web/public/webllm/ apps/web/.next/standalone/apps/web/public/webllm/
COPY --from=builder --chown=docker:docker /app/build_output/ ./
USER docker
ENV ROOT_DIR=/app
CMD ["./scripts/start.sh"]
