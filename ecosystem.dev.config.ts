// The apps pm2-runtime runs in the dev image (Dockerfile.dev), started by
// scripts/start-dev.sh: each workspace's `dev` script, as `turbo run dev` ran
// them. `next dev` and nodemon watch for changes themselves, so PM2 doesn't
// (pm2-dev would also restart `next dev` on every edit, losing hot reload).
import type { App, Ecosystem } from "./ecosystem.types.ts";

function devScript(name: string): App {
  return {
    name,
    cwd: `apps/${name}`,
    script: "pnpm",
    args: "run dev",
    interpreter: "none",
  };
}

const ecosystem: Ecosystem = {
  apps: [
    devScript("web"),
    devScript("trpc-server"),
    devScript("agenda-worker"),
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
