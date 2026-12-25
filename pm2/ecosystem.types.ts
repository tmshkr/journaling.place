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
  /** Added to what filter_env lets through. */
  env?: Record<string, string>;
  /**
   * true keeps the container's variables from the app, other than basics such as
   * PATH and HOME. Without it, pm2 passes on all of them.
   */
  filter_env: true;
}

export interface Ecosystem {
  apps: App[];
}
