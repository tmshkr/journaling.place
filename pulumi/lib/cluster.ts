import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";

import type { ClusterConfig } from "./config.ts";

/**
 * The Kubernetes provider and target namespace, built the same way in every
 * project so each can be deployed on its own. The namespace has to exist: see
 * the `namespace` project.
 */
export class Cluster {
  readonly provider: k8s.Provider;
  readonly namespace: pulumi.Output<string>;
  /** Resource options every object in the stack is created with. */
  readonly opts: pulumi.CustomResourceOptions;

  constructor(cfg: ClusterConfig) {
    this.provider = new k8s.Provider("k8s", {
      kubeconfig: cfg.kubeconfig,
      context: cfg.kubeContext,
      // Update ConfigMaps and Secrets in place. By default a change to their
      // data replaces them, and with them the Deployment that names them: its
      // old pods are deleted before the new ones start.
      enableConfigMapMutable: true,
      enableSecretMutable: true,
    });
    this.opts = { provider: this.provider };

    this.namespace = pulumi.output(cfg.namespace);
  }
}
