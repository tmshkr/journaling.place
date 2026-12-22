# Pulumi deployment

Pulumi project `journaling-place`: the app on Kubernetes. It replaces the
Skaffold + Helm setup that used to live in `k8s/app`, now removed.

## What gets created

One stack per environment (`staging`, `production`). Every object is named
`jp-<stack>`.

| Resource | Notes |
| --- | --- |
| `Deployment` `jp-<stack>` | One container, `nextjs`: Caddy on 8080 in front of Next.js on 3000 and tRPC on 3333, all run by pm2 (`ecosystem.config.ts`). Runs `tmshkr/journaling.place:<versionLabel>` |
| `Service` `jp-<stack>` | ClusterIP, 8080 to Caddy |
| `ConfigMap` `jp-<stack>-config`, `Secret` `jp-<stack>-secrets` | The app's environment |
| `Ingress` `<domain>` | `ingressClassName: cloudflare-tunnel`. Skipped when `ingressEnabled` is `false`. With `ingressClassName: tailscale` it is `jp-<stack>` instead, and puts the app on the tailnet as the first label of `domain` ([example](../k8s/pi-k3s/README.md)) |

Outputs: `image`, `versionLabel`, `namespace`, `deploymentName`, `serviceName`,
`host`, `url` and `ingressName`.

## What changed from Helm

- **Releases.** Helm installed a new `jp-<version>` release per build and
  repointed the Ingress at it, leaving the old releases in the cluster. Here a
  new `versionLabel` is a rolling update of the one `jp-<stack>` Deployment; the
  old pod stays until the new one passes its readiness probe.
- **Restarts on config changes.** The pod template carries a checksum of the
  config and secret values, so changing one rolls the pods.
- **No ServiceAccount.** The chart created one and mounted its token; nothing
  in the pod uses the Kubernetes API, so the pod runs as `default` with no
  token mounted.
- **Caddy is in the app image** (`caddy/Caddyfile`), not a sidecar. An image
  built before that change has no Caddy, so its pods never become ready under
  this stack: to roll back that far, deploy from that commit.

The image is still built and pushed to Docker Hub by the workflow, not by
Pulumi. The database is not part of this project: `mongoUri` is a connection
string.

## Deploying from GitHub

`.github/workflows/k8s-deploy.yaml` takes two inputs: the **environment**
(`staging` or `production`, which is also the stack) and the oci-k3s
**cluster** (only `chartreuse` for now). It builds the image, then runs:

```bash
pulumi stack select <environment> --create
node set-config.mjs --from-env --stack <environment>
pulumi up --yes --stack <environment>
```

It needs one secret the Helm setup did not: **`PULUMI_ACCESS_TOKEN`**.

The job joins the tailnet as `tag:ci` and writes its kubeconfig with
`tailscale configure kubeconfig oci-k3s-<cluster>-operator`, for the chosen
cluster's Tailscale operator. That kubeconfig holds no credentials, and
the stack's `kubeconfig` key is left unset, so it is what Pulumi uses. The job
then checks that the cluster's `kube-public/oci-k3s-cluster` ConfigMap names the
cluster asked for. The `KUBECONFIG` environment secrets are no longer read.
To offer another oci-k3s cluster, add its name to the workflow's `cluster`
options.

`MONGO_URI` is an in-cluster address, so it must name a database on the chosen
cluster. Today both environments' databases are on chartreuse
(`mongodb-chartreuse-green`).

### Moving an environment to another cluster

The stack doesn't record which cluster it is on, so `pulumi up` can't move it:
it would try to update objects that don't exist on the new cluster. The workflow
refuses instead, when the stack is deployed and its Deployment isn't on the
chosen cluster. To move it:

1. Point the environment's `MONGO_URI` (and `TEST_MONGO_URI`) at a database the
   new cluster can reach.
2. Remove it from the old cluster, which takes the site down until step 3 ends:

   ```bash
   KUBECONFIG=<old cluster's kubeconfig> pulumi destroy --stack <environment>
   ```

3. Run the workflow with the new cluster. The new cluster's Cloudflare Tunnel
   controller points the domain at its own tunnel.

## Deploying by hand

```bash
cd pulumi
npm install
pulumi stack select staging --create

cp .env.example .env
$EDITOR .env
npm run config -- --dry-run
npm run config
npm run up
```

## Config keys

All keys live in the `jp:` namespace.

| Key | Variable | Required | Default | Purpose |
| --- | --- | --- | --- | --- |
| `versionLabel` | `VERSION_LABEL` | yes | — | Image tag to run; also served by `/api/info` |
| `imageRepository` | `IMAGE_REPOSITORY` | no | `tmshkr/journaling.place` | Docker Hub repository |
| `replicas` | `REPLICAS` | no | `1` | |
| `domain` | `TARGET_DOMAIN` | yes | — | Host served; names the Ingress |
| `ingressEnabled` | `INGRESS_ENABLED` | no | `true` | |
| `ingressClassName` | `INGRESS_CLASS_NAME` | no | `cloudflare-tunnel` | |
| `nextauthUrl` | `NEXTAUTH_URL` | no | `https://<domain>` | |
| `nextauthSecret` | `NEXTAUTH_SECRET` | yes (secret) | — | |
| `mongoUri` | `MONGO_URI` | yes (secret) | — | MongoDB connection string |
| `emailFrom` | `EMAIL_FROM` | yes | — | |
| `emailSecret` | `EMAIL_SECRET` | yes (secret) | — | |
| `emailServer` | `EMAIL_SERVER` | yes (secret) | — | SMTP connection string |
| `testUserEmail` | `TEST_USER_EMAIL` | yes | — | |
| `prismaQueryEngineLibrary` | `PRISMA_QUERY_ENGINE_LIBRARY` | no | arm64 / OpenSSL 3 engine path | |
| `kubeconfig` | `KUBECONFIG` | no (secret) | ambient | Kubeconfig contents |
| `kubeContext` | `KUBE_CONTEXT` | no | current | Context within the kubeconfig |
| `namespace` | `K8S_NAMESPACE` | no | `default` | Target namespace |
| `createNamespace` | `CREATE_NAMESPACE` | no | `false` | Only if no other stack owns the namespace |

## Notes

- Only one stack may hold a given `domain`: the Ingress is named after it. To
  move a domain between stacks, take it off the outgoing one first.
- An Ingress or `jp-<version>` release left behind by the Helm setup is not
  adopted. If one exists for the same domain, `pulumi up` fails on the Ingress
  name; delete the old one (or `pulumi import` it) first.
