import { readFileSync } from "node:fs";

import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";

import { Cluster } from "../lib/cluster.ts";
import { clusterConfig, config } from "../lib/config.ts";

const PORT = 5432;
/** The user `postgres` in the official (Debian) image. */
const POSTGRES_UID = 999;

const { namespace, opts } = new Cluster(clusterConfig());
const name = "postgres";
const labels = { app: name };
const image = config.get("postgresImage") ?? "postgres:19";

/**
 * Postgres reads the passwords only when it first creates its data, so changing
 * them here later doesn't change them in the database.
 */
const superuserPassword = config.requireSecret("postgresPassword");
const appPassword = config.requireSecret("postgresAppPassword");

const script = (file: string) =>
  readFileSync(new URL(file, import.meta.url), "utf8");

const secret = new k8s.core.v1.Secret(
  name,
  {
    metadata: { name, namespace },
    type: "Opaque",
    stringData: { superuserPassword, appPassword },
  },
  opts,
);

const scripts = new k8s.core.v1.ConfigMap(
  `${name}-scripts`,
  {
    metadata: { name: `${name}-scripts`, namespace },
    data: Object.fromEntries(
      ["create-app-database.sh", "dump.sh", "upload.sh"].map((file) => [
        file,
        script(file),
      ]),
    ),
  },
  opts,
);

const service = new k8s.core.v1.Service(
  name,
  {
    metadata: { name, namespace },
    spec: {
      clusterIP: "None",
      selector: labels,
      ports: [{ port: PORT }],
    },
  },
  opts,
);

const host = pulumi.interpolate`${name}-0.${name}.${namespace}.svc.cluster.local`;

// For the browser tests, which GitHub's runners run over the tailnet. The
// tailnet's policy has to let them in.
const tailscaleHostname = config.get("tailscaleHostname");
if (tailscaleHostname) {
  new k8s.core.v1.Service(
    `${name}-tailscale`,
    {
      metadata: {
        name: `${name}-tailscale`,
        namespace,
        annotations: { "tailscale.com/hostname": tailscaleHostname },
      },
      spec: {
        type: "LoadBalancer",
        loadBalancerClass: "tailscale",
        selector: labels,
        ports: [{ port: PORT }],
      },
    },
    opts,
  );
}

const passwordFrom = (key: "superuserPassword" | "appPassword") => ({
  secretKeyRef: { name: secret.metadata.name, key },
});

// Destroying this keeps the volume claim, and so the data.
const statefulSet = new k8s.apps.v1.StatefulSet(
  name,
  {
    metadata: { name, namespace },
    spec: {
      serviceName: service.metadata.name,
      replicas: 1,
      selector: { matchLabels: labels },
      template: {
        metadata: { labels },
        spec: {
          automountServiceAccountToken: false,
          securityContext: {
            runAsNonRoot: true,
            runAsUser: POSTGRES_UID,
            runAsGroup: POSTGRES_UID,
            fsGroup: POSTGRES_UID,
          },
          // Time for it to write everything out when it's stopped.
          terminationGracePeriodSeconds: 120,
          containers: [
            {
              name,
              image,
              env: [
                { name: "POSTGRES_PASSWORD", valueFrom: passwordFrom("superuserPassword") },
                { name: "APP_PASSWORD", valueFrom: passwordFrom("appPassword") },
              ],
              ports: [{ containerPort: PORT }],
              volumeMounts: [
                // The image keeps its data in a folder in it, by major version.
                { name: "data", mountPath: "/var/lib/postgresql" },
                { name: "scripts", mountPath: "/docker-entrypoint-initdb.d", readOnly: true },
              ],
              // Over TCP, which it only takes once it has set itself up.
              readinessProbe: {
                exec: { command: ["pg_isready", "-q", "-h", "127.0.0.1", "-U", "jp", "-d", "jp"] },
                periodSeconds: 5,
                timeoutSeconds: 5,
              },
              resources: { requests: { memory: "256Mi" }, limits: { memory: "1Gi" } },
            },
          ],
          volumes: [
            {
              name: "scripts",
              configMap: {
                name: scripts.metadata.name,
                // Executable, or the image runs it as a part of its own script.
                items: [
                  {
                    key: "create-app-database.sh",
                    path: "create-app-database.sh",
                    mode: 0o755,
                  },
                ],
              },
            },
          ],
        },
      },
      volumeClaimTemplates: [
        {
          metadata: { name: "data" },
          spec: {
            accessModes: ["ReadWriteOnce"],
            resources: { requests: { storage: config.get("postgresStorageSize") ?? "5Gi" } },
          },
        },
      ],
    },
  },
  opts,
);

// Has to be turned off explicitly, so that nobody forgets the backups.
if (config.getBoolean("backups") ?? true) {
  const backupName = `${name}-backup`;
  const backupSecret = new k8s.core.v1.Secret(
    backupName,
    {
      metadata: { name: backupName, namespace },
      type: "Opaque",
      stringData: {
        AWS_ACCESS_KEY_ID: config.requireSecret("backupAccessKeyId"),
        AWS_SECRET_ACCESS_KEY: config.requireSecret("backupSecretAccessKey"),
      },
    },
    opts,
  );

  const volumeMounts = [
    { name: "backup", mountPath: "/backup" },
    { name: "scripts", mountPath: "/scripts", readOnly: true },
  ];

  new k8s.batch.v1.CronJob(
    backupName,
    {
      metadata: { name: backupName, namespace },
      spec: {
        schedule: config.get("backupSchedule") ?? "0 9 * * *",
        timeZone: "Etc/UTC",
        concurrencyPolicy: "Forbid",
        // If the cluster is down at that time, still make it later that day.
        startingDeadlineSeconds: 12 * 60 * 60,
        failedJobsHistoryLimit: 3,
        jobTemplate: {
          spec: {
            backoffLimit: 3,
            activeDeadlineSeconds: 2 * 60 * 60,
            template: {
              metadata: { labels: { app: backupName } },
              spec: {
                automountServiceAccountToken: false,
                restartPolicy: "Never",
                // Both containers share the file, so neither runs as root.
                securityContext: {
                  runAsNonRoot: true,
                  runAsUser: POSTGRES_UID,
                  runAsGroup: POSTGRES_UID,
                  fsGroup: POSTGRES_UID,
                },
                // The upload only starts if the dump is complete.
                initContainers: [
                  {
                    name: "dump",
                    image,
                    command: ["sh", "/scripts/dump.sh"],
                    env: [
                      { name: "PGHOST", value: host },
                      { name: "PGUSER", value: "jp" },
                      { name: "PGDATABASE", value: "jp" },
                      { name: "PGPASSWORD", valueFrom: passwordFrom("appPassword") },
                    ],
                    volumeMounts,
                  },
                ],
                containers: [
                  {
                    name: "upload",
                    image: config.get("awsCliImage") ?? "amazon/aws-cli:2.44.10",
                    command: ["sh", "/scripts/upload.sh"],
                    env: [
                      // The CLI wants a home that it can write to.
                      { name: "HOME", value: "/tmp" },
                      { name: "AWS_REGION", value: config.require("backupRegion") },
                      { name: "BACKUP_BUCKET", value: config.require("backupBucket") },
                      { name: "BACKUP_PREFIX", value: `postgres/${pulumi.getStack()}` },
                    ],
                    envFrom: [{ secretRef: { name: backupSecret.metadata.name } }],
                    volumeMounts,
                  },
                ],
                volumes: [
                  { name: "backup", emptyDir: {} },
                  {
                    name: "scripts",
                    configMap: {
                      name: scripts.metadata.name,
                      items: ["dump.sh", "upload.sh"].map((file) => ({ key: file, path: file })),
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
    { ...opts, dependsOn: [statefulSet] },
  );
}

/** The app's `databaseUrl`. */
export const databaseUrl = pulumi.secret(
  pulumi.interpolate`postgresql://jp:${appPassword.apply(encodeURIComponent)}@${host}:${PORT}/jp`,
);
