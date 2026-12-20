// The apps pm2-runtime runs in the dev image (Dockerfile.dev), started by
// scripts/start-dev.sh: each workspace's `dev` script, as `turbo run dev` ran
// them. `next dev` and nodemon watch for changes themselves, so PM2 doesn't
// (pm2-dev would also restart `next dev` on every edit, losing hot reload).
// https://pm2.keymetrics.io/docs/usage/application-declaration/
const devScript = (name) => ({
  name,
  cwd: `apps/${name}`,
  script: "npm",
  args: "run dev",
  interpreter: "none",
});

module.exports = {
  apps: [devScript("web"), devScript("trpc-server"), devScript("agenda-worker")],
};
