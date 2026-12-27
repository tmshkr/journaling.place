import { createHash } from "node:crypto";

import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";

import { Cluster } from "../lib/cluster.ts";
import { clusterConfig, config } from "../lib/config.ts";

/** The image's Caddy listens here, in front of Next.js and the tRPC server. */
const CADDY_PORT = 8080;
const NEXT_PORT = 3000;
const TRPC_PORT = 3333;

/**
 * One environment of journaling.place: what the `k8s/app` Helm chart rendered,
 * plus the Ingress `deploy.sh` applied with envsubst.
 *
 * One stack per environment (`staging`, `production`), and every object is
 * named `jp-<stack>`. Helm made a new `jp-<version>` release for each build and
 * repointed the Ingress at it, leaving the old releases behind; here a new
 * version is a rolling update of the one Deployment, gated by its readiness
 * probe.
 *
 * The image is not built here. CI builds and pushes it to Docker Hub, and the
 * stack is told which tag to run with `versionLabel`.
 *
 * The database is not managed here either: `mongoUri` is a connection string,
 * so this stack depends on no other.
 */
export class AppStack {
  config = AppStack.getConfig();
  outputs: Record<string, pulumi.Output<unknown>>;

  constructor() {
    const cfg = this.config;

    const cluster = new Cluster(cfg.cluster);
    const { namespace, opts } = cluster;

    const name = `jp-${pulumi.getStack()}`;
    const labels = {
      "app.kubernetes.io/name": "journaling-place",
      "app.kubernetes.io/instance": name,
    };
    const image = `${cfg.imageRepository}:${cfg.versionLabel}`;

    const env = {
      EMAIL_FROM: cfg.emailFrom,
      BETTER_AUTH_URL: cfg.betterAuthUrl,
      PRISMA_QUERY_ENGINE_LIBRARY: cfg.prismaQueryEngineLibrary,
      TEST_USER_EMAIL: cfg.testUserEmail,
      // Served by /api/info; the e2e setup polls it to know the rollout is done.
      VERSION_LABEL: cfg.versionLabel,
      // Left out when off, so stacks without the setting keep their checksum.
      ...(cfg.followUpQuestions ? { USE_WEBLLM: "1" } : {}),
    };
    const secretEnv = {
      EMAIL_SECRET: cfg.emailSecret,
      EMAIL_SERVER: cfg.emailServer,
      MONGO_URI: cfg.mongoUri,
      BETTER_AUTH_SECRET: cfg.betterAuthSecret,
    };

    const configMap = new k8s.core.v1.ConfigMap(
      `${name}-config`,
      { metadata: { name: `${name}-config`, namespace, labels }, data: env },
      opts,
    );

    const secret = new k8s.core.v1.Secret(
      `${name}-secrets`,
      {
        metadata: { name: `${name}-secrets`, namespace, labels },
        type: "Opaque",
        stringData: secretEnv,
      },
      opts,
    );

    // The ConfigMap and the Secret keep their names when their contents
    // change, so nothing in the pod template would. This rolls the pods anyway.
    // It is a digest of secret values, not the values, so it is safe to show.
    const checksum = pulumi.unsecret(
      pulumi
        .all([env, secretEnv])
        .apply((parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")),
    );

    const envFrom = [
      { configMapRef: { name: configMap.metadata.name } },
      { secretRef: { name: secret.metadata.name } },
    ];

    const deployment = new k8s.apps.v1.Deployment(
      name,
      {
        metadata: { name, namespace, labels },
        spec: {
          replicas: cfg.replicas,
          selector: { matchLabels: labels },
          template: {
            metadata: { labels, annotations: { "checksum/config": checksum } },
            spec: {
              // Nothing in the pod talks to the Kubernetes API.
              automountServiceAccountToken: false,
              containers: [
                {
                  name: "nextjs",
                  image,
                  imagePullPolicy: "IfNotPresent",
                  // The image's CMD: `prisma db push`, `prisma db seed`, then
                  // pm2-runtime runs the apps and Caddy (pm2/ecosystem.config.js) as PID 1,
                  // so it gets the pod's SIGTERM.
                  command: ["./scripts/start.sh"],
                  ports: [
                    { name: "caddy-http", containerPort: CADDY_PORT, protocol: "TCP" },
                    { name: "nextjs", containerPort: NEXT_PORT, protocol: "TCP" },
                    { name: "trpc", containerPort: TRPC_PORT, protocol: "TCP" },
                  ],
                  envFrom,
                  // Through Caddy, like the Service, so they cover it and Next.js.
                  livenessProbe: { httpGet: { path: "/", port: "caddy-http" } },
                  readinessProbe: { httpGet: { path: "/", port: "caddy-http" } },
                },
              ],
            },
          },
        },
      },
      opts,
    );

    if (cfg.promptOfTheDayEmail) {
      const jobName = `${name}-prompt-of-the-day`;
      // Not the app's labels: the Service would send web requests to its pods.
      const jobLabels = {
        "app.kubernetes.io/name": "prompt-of-the-day",
        "app.kubernetes.io/instance": name,
      };
      new k8s.batch.v1.CronJob(
        jobName,
        {
          metadata: { name: jobName, namespace, labels: jobLabels },
          spec: {
            schedule: "0 5 * * *",
            timeZone: "America/Los_Angeles",
            concurrencyPolicy: "Forbid",
            // If the cluster is down at 5 AM, still send it up to an hour late.
            startingDeadlineSeconds: 60 * 60,
            jobTemplate: {
              spec: {
                // Never retried: that would email everyone again.
                backoffLimit: 0,
                // A run that hangs would block the next day's.
                activeDeadlineSeconds: 60 * 60,
                template: {
                  metadata: { labels: jobLabels },
                  spec: {
                    automountServiceAccountToken: false,
                    restartPolicy: "Never",
                    containers: [
                      {
                        name: "prompt-of-the-day",
                        image,
                        imagePullPolicy: "IfNotPresent",
                        workingDir: "/app/apps/mailer",
                        // A script in its package.json. The image has no pnpm.
                        command: ["node", "--run", "prompt-of-the-day"],
                        envFrom,
                      },
                    ],
                  },
                },
              },
            },
          },
        },
        // The new version has to be running first: it updates the database schema.
        { ...opts, dependsOn: [deployment] },
      );
    }

    const service = new k8s.core.v1.Service(
      name,
      {
        metadata: { name, namespace, labels },
        spec: {
          type: "ClusterIP",
          ports: [
            { name: "caddy-http", port: CADDY_PORT, targetPort: "caddy-http", protocol: "TCP" },
          ],
          selector: labels,
        },
      },
      { ...opts, dependsOn: [deployment] },
    );

    const backend = {
      service: { name: service.metadata.name, port: { number: CADDY_PORT } },
    };
    const tailscale = cfg.ingressClassName === "tailscale";
    // Named after its host, as cf-ingress.template.yaml named it. Only one
    // stack may hold a given domain. The Tailscale operator names a Service
    // after the Ingress, which can't have dots, so there it is `jp-<stack>`.
    const ingressName = tailscale ? name : cfg.domain;
    const ingress = cfg.ingressEnabled
      ? new k8s.networking.v1.Ingress(
          ingressName,
          {
            metadata: { name: ingressName, namespace, labels },
            spec: {
              ingressClassName: cfg.ingressClassName,
              ...(tailscale
                ? {
                    // The operator takes the machine name from `tls` and serves
                    // https://<machine>.<tailnet>.ts.net.
                    defaultBackend: backend,
                    tls: [{ hosts: [cfg.domain.split(".")[0]] }],
                  }
                : {
                    rules: [
                      {
                        host: cfg.domain,
                        http: { paths: [{ path: "/", pathType: "Prefix", backend }] },
                      },
                    ],
                  }),
            },
          },
          opts,
        )
      : undefined;

    this.outputs = {
      image: pulumi.output(image),
      versionLabel: pulumi.output(cfg.versionLabel),
      namespace,
      deploymentName: deployment.metadata.name,
      serviceName: service.metadata.name,
      host: pulumi.output(cfg.domain),
      url: pulumi.output(cfg.betterAuthUrl),
      ingressName: ingress ? ingress.metadata.name : pulumi.output(null),
    };
  }

  static getConfig() {
    const domain = config.require("domain");

    return {
      cluster: clusterConfig(),

      // --- release ---
      /** Docker Hub repository CI pushes to. Public, so no pull secret. */
      imageRepository: config.get("imageRepository") ?? "tmshkr/journaling.place",
      /** The image tag to run, `<branch>-<sha>` from scripts/turbo-sha.mjs. */
      versionLabel: config.require("versionLabel"),
      replicas: config.getNumber("replicas") ?? 1,

      // --- routing ---
      /** The host this environment serves. One stack per domain. */
      domain,
      ingressEnabled: config.getBoolean("ingressEnabled") ?? true,
      ingressClassName: config.get("ingressClassName") ?? "cloudflare-tunnel",

      // --- app ---
      betterAuthUrl: config.get("betterAuthUrl") ?? `https://${domain}`,
      betterAuthSecret: config.requireSecret("betterAuthSecret"),
      mongoUri: config.requireSecret("mongoUri"),
      emailFrom: config.require("emailFrom"),
      emailSecret: config.requireSecret("emailSecret"),
      emailServer: config.requireSecret("emailServer"),
      testUserEmail: config.require("testUserEmail"),
      /** Shows the follow-up question button (WebLLM) in the editor. */
      followUpQuestions: config.getBoolean("followUpQuestions") ?? false,
      /** Emails the prompt of the day to the users who subscribed to it. */
      promptOfTheDayEmail: config.getBoolean("promptOfTheDayEmail") ?? true,
      /** Matches the image: built for arm64 against OpenSSL 3. */
      prismaQueryEngineLibrary:
        config.get("prismaQueryEngineLibrary") ??
        "/app/node_modules/@prisma/engines/libquery_engine-linux-arm64-openssl-3.0.x.so.node",
    };
  }
}
