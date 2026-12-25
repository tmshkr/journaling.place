// The apps pm2-runtime runs in the dev image (Dockerfile.dev), started by
// scripts/start-dev.sh: each workspace's `dev` script, as `turbo run dev` ran
// them. `next dev` and `node --watch` watch for changes themselves, so PM2 doesn't
// (pm2-dev would also restart `next dev` on every edit, losing hot reload).
// appEnv validates each app's variables, so a bad one stops the container here.
// With filter_env, an app gets only the variables listed for it.
// Paths are relative to the repo root, where the start script runs pm2.
import type { App, Ecosystem } from "./ecosystem.types.ts";
import { appEnv } from "../packages/env/index.ts";

function devScript(name: "web" | "trpc-server"): App {
  return {
    name,
    cwd: `apps/${name}`,
    script: "pnpm",
    args: "run dev",
    interpreter: "none",
    env: {
      ...appEnv(name),
      // Set in Dockerfile.dev, which says why.
      pnpm_config_verify_deps_before_run: "false",
    },
    filter_env: true,
  };
}

const ecosystem: Ecosystem = {
  apps: [
    devScript("web"),
    devScript("trpc-server"),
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
