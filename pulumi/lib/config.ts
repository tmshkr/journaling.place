import * as pulumi from "@pulumi/pulumi";

/**
 * Settings are read from a short `jp:` namespace rather than the project's own.
 */
export const config = new pulumi.Config("jp");

export type ClusterConfig = ReturnType<typeof clusterConfig>;

export function clusterConfig() {
  return {
    /** Kubeconfig contents. Unset uses the ambient one, as in CI. */
    kubeconfig: config.getSecret("kubeconfig"),
    kubeContext: config.get("kubeContext"),
    namespace: config.get("namespace") ?? "default",
  };
}
