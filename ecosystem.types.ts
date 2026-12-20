// The subset of PM2's app options the ecosystem files use. PM2 is installed
// globally in the images, not as a dependency, so its own types aren't
// available to import.
// https://pm2.keymetrics.io/docs/usage/application-declaration/
export interface App {
  name: string;
  cwd: string;
  script: string;
  args?: string;
  interpreter?: string;
  env?: Record<string, string>;
}

export interface Ecosystem {
  apps: App[];
}
