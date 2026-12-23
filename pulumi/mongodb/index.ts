import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";

import { Cluster } from "../lib/cluster.ts";
import { clusterConfig, config } from "../lib/config.ts";

const PORT = 27017;

const { namespace, opts } = new Cluster(clusterConfig());
const name = "mongodb";
const labels = { app: name };

/**
 * The root password. MongoDB reads it only when it first creates its data, so
 * changing it here later doesn't change it in the database.
 */
const password = config.requireSecret("mongoPassword");
/** Shared by replica set members, which must have one when auth is on. */
const keyfile = config.requireSecret("mongoKeyfile");

const secret = new k8s.core.v1.Secret(
  name,
  { metadata: { name, namespace }, type: "Opaque", stringData: { password, keyfile } },
  opts,
);

const service = new k8s.core.v1.Service(
  name,
  {
    metadata: { name, namespace },
    spec: {
      clusterIP: "None",
      // The replica set is initiated by name before the pod is ready.
      publishNotReadyAddresses: true,
      selector: labels,
      ports: [{ port: PORT }],
    },
  },
  opts,
);

const host = pulumi.interpolate`${name}-0.${name}.${namespace}.svc.cluster.local:${PORT}`;

// Destroying this keeps the volume claim, and so the data.
new k8s.apps.v1.StatefulSet(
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
          containers: [
            {
              name: "mongod",
              image: config.get("mongoImage") ?? "mongo:8",
              // mongod wants a keyfile it owns, which a mounted Secret isn't.
              command: [
                "bash",
                "-c",
                [
                  "install -m 400 -o mongodb -g mongodb /secrets/keyfile /tmp/keyfile",
                  "exec docker-entrypoint.sh mongod --bind_ip_all --replSet rs0 --keyFile /tmp/keyfile --wiredTigerCacheSizeGB 0.25",
                  "",
                ].join("\n"),
              ],
              env: [
                { name: "MONGO_INITDB_ROOT_USERNAME", value: "root" },
                {
                  name: "MONGO_INITDB_ROOT_PASSWORD",
                  valueFrom: { secretKeyRef: { name: secret.metadata.name, key: "password" } },
                },
              ],
              ports: [{ containerPort: PORT }],
              volumeMounts: [
                { name: "data", mountPath: "/data/db" },
                { name: "secrets", mountPath: "/secrets", readOnly: true },
              ],
              // Initiates the replica set the first time; ready once it is primary.
              readinessProbe: {
                exec: {
                  command: [
                    "bash",
                    "-c",
                    pulumi.interpolate`mongosh --quiet -u root -p "$MONGO_INITDB_ROOT_PASSWORD" --eval '
  try { rs.status() } catch (e) {
    if (e.codeName !== "NotYetInitialized") throw e;
    rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "${host}" }] });
  }
  if (!db.hello().isWritablePrimary) quit(1)'`,
                  ],
                },
                initialDelaySeconds: 10,
                periodSeconds: 10,
                timeoutSeconds: 10,
              },
              resources: { requests: { memory: "256Mi" }, limits: { memory: "768Mi" } },
            },
          ],
          volumes: [
            {
              name: "secrets",
              secret: {
                secretName: secret.metadata.name,
                items: [{ key: "keyfile", path: "keyfile" }],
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
            resources: { requests: { storage: config.get("mongoStorageSize") ?? "5Gi" } },
          },
        },
      ],
    },
  },
  opts,
);

/** The app's `mongoUri`. */
export const mongoUri = pulumi.secret(
  pulumi.interpolate`mongodb://root:${password}@${host}/jp?authSource=admin&replicaSet=rs0`,
);
