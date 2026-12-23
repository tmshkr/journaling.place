FROM node:22-slim AS base
RUN apt-get update -y && apt-get install -y openssl curl jq git
RUN groupadd -r docker && useradd -m -r -g docker docker
WORKDIR /app

FROM base AS deps

#START npm deps
COPY apps/agenda-worker/package.json apps/agenda-worker/package.json
COPY apps/trpc-server/package.json apps/trpc-server/package.json
COPY apps/web/package.json apps/web/package.json
COPY package-lock.json package-lock.json
COPY package.json package.json
COPY packages/common/package.json packages/common/package.json
COPY packages/eslint-config-custom/package.json packages/eslint-config-custom/package.json
COPY packages/mailer/package.json packages/mailer/package.json
COPY packages/tsconfig/package.json packages/tsconfig/package.json
#END npm deps

RUN PUPPETEER_SKIP_DOWNLOAD=true npm ci omit=optional

FROM base AS builder

COPY --from=deps /app/ ./
COPY ./ ./
RUN npx prisma generate

ARG CDN_PREFIX

RUN npm run jest
RUN npm run build
RUN ./scripts/copy-build-output.sh
RUN mkdir -p build_output/.turbo/cache

FROM base AS runner
# pm2-runtime runs the apps (ecosystem.config.js) as PID 1.
# https://pm2.keymetrics.io/docs/usage/docker-pm2-nodejs/
RUN npm install -g pm2@7
COPY --from=builder --chown=docker:docker /app/build_output/ ./
USER docker
ENV ROOT_DIR=/app
CMD ["./scripts/start.sh"]
