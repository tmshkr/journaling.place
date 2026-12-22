// The apps pm2-runtime runs in the production image (Dockerfile), started by
// scripts/start.sh. Each runs from its own workspace with the command its
// `start` script used, so paths resolve as they did under `turbo run start`.
import type { Ecosystem } from "./ecosystem.types.ts";

const ecosystem: Ecosystem = {
  apps: [
    {
      name: "web",
      cwd: "apps/web",
      script: ".next/standalone/apps/web/server.js",
      env: { PORT: "3000", HOSTNAME: "0.0.0.0" },
    },
    {
      name: "trpc-server",
      cwd: "apps/trpc-server",
      script: "dist/index.js",
    },
    {
      name: "agenda-worker",
      cwd: "apps/agenda-worker",
      script: "dist/index.js",
    },
    {
      // Puts web and trpc-server on one port, 8080.
      name: "caddy",
      cwd: ".",
      script: "/usr/local/bin/caddy",
      args: "run --config caddy/Caddyfile --adapter caddyfile",
      interpreter: "none",
    },
  ],
};

export default ecosystem;
