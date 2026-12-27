// The apps pm2-runtime runs in the production image (Dockerfile), started by
// scripts/start.sh. Each runs from its own workspace with the command its
// `start` script used, so paths resolve as they did under `turbo run start`.
// appEnv validates each app's variables, so a bad one stops the container here.
// With filter_env, an app gets only the variables listed for it.
// Paths are relative to the repo root, where the start script runs pm2.
import type { Ecosystem } from "./ecosystem.types.ts";
import { appEnv } from "../packages/env/index.ts";

const ecosystem: Ecosystem = {
  apps: [
    {
      name: "web",
      cwd: "apps/web",
      script: ".next/standalone/apps/web/server.js",
      env: { ...appEnv("web"), PORT: "3000", HOSTNAME: "0.0.0.0" },
      filter_env: true,
    },
    {
      name: "trpc-server",
      cwd: "apps/trpc-server",
      script: "dist/index.js",
      env: appEnv("trpc-server"),
      filter_env: true,
    },
    {
      // Puts web and trpc-server on one port, 8080.
      name: "caddy",
      cwd: ".",
      script: "/usr/local/bin/caddy",
      args: "run --config caddy/Caddyfile --adapter caddyfile",
      interpreter: "none",
      filter_env: true,
    },
  ],
};

export default ecosystem;
