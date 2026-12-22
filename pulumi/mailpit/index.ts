import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";

import { Cluster } from "../lib/cluster.ts";
import { clusterConfig, config } from "../lib/config.ts";

const SMTP_PORT = 1025;
const HTTP_PORT = 8025;

const { namespace, opts } = new Cluster(clusterConfig());
const name = "mailpit";
const labels = { app: name };

const deployment = new k8s.apps.v1.Deployment(
  name,
  {
    metadata: { name, namespace },
    spec: {
      selector: { matchLabels: labels },
      template: {
        metadata: { labels },
        spec: {
          automountServiceAccountToken: false,
          containers: [
            {
              name,
              image: config.get("mailpitImage") ?? "axllent/mailpit",
              ports: [{ containerPort: SMTP_PORT }, { containerPort: HTTP_PORT }],
              resources: { requests: { memory: "32Mi" }, limits: { memory: "128Mi" } },
            },
          ],
        },
      },
    },
  },
  opts,
);

// Only the cluster can reach it: its inbox holds sign-in links.
const service = new k8s.core.v1.Service(
  name,
  {
    metadata: { name, namespace },
    spec: {
      selector: labels,
      ports: [
        { name: "smtp", port: SMTP_PORT },
        { name: "http", port: HTTP_PORT },
      ],
    },
  },
  { ...opts, dependsOn: [deployment] },
);

/** The app's `emailServer`. */
export const emailServer = pulumi.interpolate`smtp://${service.metadata.name}.${namespace}.svc.cluster.local:${SMTP_PORT}`;
