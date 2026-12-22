import * as k8s from "@pulumi/kubernetes";

import { Cluster } from "../lib/cluster.ts";
import { clusterConfig } from "../lib/config.ts";

const cfg = clusterConfig();
const { opts } = new Cluster(cfg);

// Deleting it deletes everything in it, the database's volume included, so
// `pulumi destroy` refuses until it is unprotected.
const ns = new k8s.core.v1.Namespace(
  cfg.namespace,
  { metadata: { name: cfg.namespace } },
  { ...opts, protect: true },
);

export const namespace = ns.metadata.name;
