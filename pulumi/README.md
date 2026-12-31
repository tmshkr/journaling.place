# Pulumi deployment

The app on Kubernetes, as four Pulumi projects. Each has its own state and
stacks, and is deployed on its own:

| Directory | Project | What it is |
| --- | --- | --- |
| [`app/`](app) | `journaling-place` | The app. The only one GitHub Actions deploys |
| [`mongodb/`](mongodb) | `journaling-place-mongodb` | A single-node MongoDB replica set, for a cluster with no database |
| [`mailpit/`](mailpit) | `journaling-place-mailpit` | Mailpit, which catches a test deployment's mail |
| [`namespace/`](namespace) | `journaling-place-namespace` | The namespace the others deploy into, when it isn't `default` |

They share `lib/`, `package.json` and `node_modules`, so run `npm install` once,
here. No project reads another's state: what the app needs from the others, it
gets as config (see [A whole environment](#a-whole-environment)). `staging` and
`production` use only `app`; their databases belong to oci-k3s.

## The app

This project replaces the Skaffold + Helm setup that used to live in `k8s/app`.

One stack per environment (`staging`, `production`). Every object is named
`jp-<stack>`.

| Resource | Notes |
| --- | --- |
| `Deployment` `jp-<stack>` | One container, `nextjs`: Caddy on 8080 in front of Next.js on 3000 and the oRPC API on 3333, all run by pm2 (`pm2/ecosystem.config.ts`). Runs `tmshkr/journaling.place:<versionLabel>` |
| `Service` `jp-<stack>` | ClusterIP, 8080 to Caddy |
| `ConfigMap` `jp-<stack>-config`, `Secret` `jp-<stack>-secrets` | The app's environment |
| `CronJob` `jp-<stack>-prompt-of-the-day` | Emails the prompt of the day to its subscribers at 5 AM Pacific, from the same image (`apps/mailer`). Skipped when `promptOfTheDayEmail` is `false`, as in `staging` |
| `Ingress` `<domain>` | `ingressClassName: cloudflare-tunnel`. Skipped when `ingressEnabled` is `false`. With `ingressClassName: tailscale` it is `jp-<stack>` instead, and puts the app on the tailnet as the first label of `domain` ([example](#a-whole-environment)) |

Outputs: `image`, `versionLabel`, `namespace`, `deploymentName`, `serviceName`,
`host`, `url` and `ingressName`.

## What changed from Helm

- **Releases.** Helm installed a new `jp-<version>` release per build and
  repointed the Ingress at it, leaving the old releases in the cluster. Here a
  new `versionLabel` is a rolling update of the one `jp-<stack>` Deployment; the
  old pod stays until the new one passes its readiness probe.
- **ConfigMaps and Secrets change in place.** `lib/cluster.ts` turns on the
  provider's `enableConfigMapMutable` and `enableSecretMutable`. Without them,
  each new `versionLabel` would replace the ConfigMap and the Deployment with
  it, taking the app down until the new pod is ready.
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

## Stack configuration

The `Pulumi.<stack>.yaml` files, with their encrypted secrets, are not in this
public repository. They live in the private
[`journaling.place-stacks`](https://github.com/tmshkr/journaling.place-stacks),
a submodule at `pulumi/stacks/` with one folder per project. Each project's
`Pulumi.yaml` points there with `stackConfigDir`, so `pulumi` reads and writes
those files by itself. `Pulumi.*.yaml` stays gitignored here as a safeguard.

**Setup.** You need read access to that repository and a Pulumi Cloud login that
can open the stacks: Pulumi Cloud holds the key that decrypts each stack's
secrets. Then, from the repo root:

```bash
git submodule update --init --checkout pulumi/stacks
```

`--checkout` is required: the submodule is marked `update = none`, so that a
recursive clone by someone without access doesn't fail. Everything outside
`pulumi/` works without it.

**Changing a value.** Commit it in the submodule first, then pin that commit
here. Deploys use the pinned commit, so a change does nothing until then:

```bash
git -C pulumi/stacks switch main && git -C pulumi/stacks pull
pulumi -C pulumi/app config set --stack staging --secret jp:emailServer   # prompts
git -C pulumi/stacks commit -am "Change staging's SMTP server"
git -C pulumi/stacks push
git add pulumi/stacks && git commit -m "Bump the stack configuration"
```

- Don't commit `jp:versionLabel` for `staging` or `production`: the workflow sets
  it on each run. To preview one by hand, pass `-c jp:versionLabel=<tag>`, which
  also writes it to the file, then `git -C pulumi/stacks restore .`.
- ⚠️ `pulumi stack rm` deletes the stack's key, so its secrets in the submodule
  can't be decrypted any more. `pulumi destroy` keeps it.
- To rebuild a lost file from the last deployment, run `pulumi config refresh`.

## Deploying from GitHub

`.github/workflows/k8s-deploy.yaml` takes two inputs: the **environment**
(`staging` or `production`, which is also the stack) and the oci-k3s
**cluster** (only `chartreuse` for now). It builds the image, then runs:

```bash
pulumi stack select <environment>
pulumi config set --stack <environment> jp:versionLabel <branch>-<sha>
pulumi up --yes --stack <environment>
```

The deploy job gets the rest of the config from `pulumi/stacks`. To
read it, the job uses:

- **`STACKS_DEPLOY_KEY`**, a secret set on both environments: a read-only deploy
  key for `journaling.place-stacks`, which opens no other repository.
- **A short-lived Pulumi token**, which opens the stacks and decrypts their
  secrets. No Pulumi token is stored in GitHub: the job requests one through
  GitHub OIDC. In Pulumi Cloud, the `tmshkr` account's OIDC issuer for
  `https://token.actions.githubusercontent.com` has one policy per environment,
  matching `repo:tmshkr/journaling.place:environment:<environment>`. A new
  environment needs a policy of its own. The token has the full access of the
  `tmshkr` user, not just that environment's stack.

The app's own secrets are not read from GitHub. `TARGET_DOMAIN`,
`TEST_USER_EMAIL`, `CF_SKIP_TOKEN` and `TEST_MONGO_URI` still are, for the e2e
tests.

The job joins the tailnet as `tag:ci` and writes its kubeconfig with
`tailscale configure kubeconfig oci-k3s-<cluster>-operator`, for the chosen
cluster's Tailscale operator. That kubeconfig holds no credentials, and
the stack's `kubeconfig` key is left unset, so it is what Pulumi uses. The job
then checks that the cluster's `kube-public/oci-k3s-cluster` ConfigMap names the
cluster asked for. The `KUBECONFIG` environment secrets are no longer read.
To offer another oci-k3s cluster, add its name to the workflow's `cluster`
options.

`mongoUri` is an in-cluster address, so it must name a database on the chosen
cluster. Today both environments' databases are on chartreuse
(`mongodb-chartreuse-green`).

### Rolling back

Redeploy the last good commit. That restores its image together with the config
it was deployed with, because each commit pins a `pulumi/stacks` commit.

1. Find the version to return to. The workflow tags each production deploy that
   passes its e2e tests as `production-<UTC date>-<time>-<short sha>`. List them,
   newest first:

   ```bash
   git fetch --tags
   git tag --list 'production-*' --sort=-refname
   ```

   `/api/info` reports the live version, whose label ends in its commit. For a
   deploy from before the workflow added tags, find its commit and tag it:

   ```bash
   gh run list --workflow k8s-deploy.yaml --status success --json displayTitle,headBranch,headSha,createdAt
   git tag rollback-<short sha> <sha>
   git push origin rollback-<short sha>
   ```

2. Check whether the config changed since then. If this prints nothing, it is
   the same:

   ```bash
   git diff <tag> origin/main -- pulumi/stacks
   ```

   ⚠️ If a secret was changed in between, such as the password in `mongoUri`, the
   old config has the old one and the app can't connect. In that case, branch
   from the old commit, pin the current `pulumi/stacks` commit there, and deploy
   that branch in step 3.

   ⚠️ Commits from before the move to Better Auth read `jp:nextauthSecret`, which
   the current config calls `jp:betterAuthSecret`. If you pin the current config
   on such a commit, rename the key back first. Everyone has to sign in again
   after rolling back past that change, but no entries are lost.

3. Deploy the tag, and approve the run on GitHub. The build is skipped if that
   version's image is still on Docker Hub:

   ```bash
   gh workflow run k8s-deploy.yaml --ref <tag> -f environment=production -f cluster=chartreuse
   ```

4. Revert the bad change on `main`. Otherwise the next deploy brings it back.

Good to know:

- **Nothing rolls back by itself.** If a new pod never becomes ready, the old one
  keeps serving. But the e2e tests run once the new version is live, so it stays
  live if they fail.
- **The database isn't rolled back.** If you restore a backup of it, see
  [below](#after-restoring-a-backup-of-the-database). Each start runs
  `prisma db push` with that version's schema, so a schema change has to work with
  the previous version too.
  Local-first sync doesn't fully: see [below](#rolling-back-past-local-first-sync).
  Entries are encrypted, so the server can't convert them to an older format.
- **To turn off follow-up questions**, set `jp:followUpQuestions` to `false` (see
  "Changing a value") and deploy, rather than rolling back the code.
- **`kubectl rollout undo` is only a stopgap.** It restores the old image, but the
  ConfigMap and Secret keep their new values, so `/api/info` still reports the
  new version, and Pulumi doesn't know about it. Redeploy as above afterwards.

### Deploying local-first sync

For the first version in which the web app keeps entries on the device
(`apps/web/src/services/sync` exists):

- **There is nothing to migrate.** The server numbers existing entries when they
  are first read or written, and a device adds an account's key check once it has
  every entry.
- **Server and client go out together**, in one image. Tabs that are already open
  go on working with the new server until they are reloaded. A new tab can't sync
  with an old server: what is written in it stays on the device until it reaches a
  new one.
- **The password can't be changed in a tab that was open before the deploy.** It
  says "Password could not be updated. Please try again.", and then can't open the
  entries. Nothing has changed on the server: after reloading the page, the entries
  are there, and the password can be changed.
- **Let no pod with older code run on**, such as in a second Deployment on the
  same database. While the old pod is being replaced, a password change on it
  leaves an old key check behind, if the account already has one. The clean-up
  below repairs that, once the old pod is gone.
- **The database user needs the `changeStream` privilege**, which `readWrite` on
  the app's database includes. Without it, devices only see each other's changes
  when they reconnect.

### Rolling back past local-first sync

The version before it can read everything that the new one has saved, and entries
that it writes are picked up when you go forward again. Four things don't work
by themselves:

- ⚠️ **A device can miss an edit, and then save over it.** The old version keeps
  entries on the device, and only asks the server for those with an `updatedAt`
  since it last did. An edit keeps the time at which it was made, so one that was
  synced later, such as after a while offline, can be older than that. This only
  concerns devices that still have those entries, because the new version clears
  them once it has every entry. To get everything again, the user logs out there
  and signs in, before editing anything. The old version's "Clear Local Data" does
  the same, but it's only offered when nothing can be decrypted.
- **Edits that a device hasn't synced yet** stay on it, encrypted, but the old
  version doesn't show them. They sync once the new version is back and the same
  account opens it on that device.
- ⚠️ **Unset `keyCheck` for every user before going forward again**, once no pod
  with the new version is left. A password change in the old version replaces the
  salt but leaves the old check. The right password would then fail it, and
  only open the journal through a recent entry. An account without entries would
  refuse it on every new device. Devices that have the key add the check back.

  ```js
  db.User.updateMany({}, { $unset: { keyCheck: "" } })
  ```

- **`legacyWritesBlocked`** is set for everyone who has changed their password in
  the new version. The new server then refuses saves from tabs with the old one,
  as it can't tell which key they use. Going back to a version from before local-first
  sync needs nothing, because its server doesn't look at the field. Only a version
  whose server has `apps/trpc-server/src/sync/userWrite.ts`, but whose web app has
  no `apps/web/src/services/sync`, can't save for those users until it's unset. None
  has been deployed to production.

  ```js
  db.User.updateMany({ legacyWritesBlocked: true }, { $unset: { legacyWritesBlocked: "" } })
  ```

  ⚠️ Don't run this while the new version is live. A tab that still has the key from
  before a password change could then save entries that the new password can't open.

Run these in `mongosh`, on that environment's database.

### After restoring a backup of the database

Devices remember the number of the last write that they got, in a sequence that
the server keeps for each user (`User.syncSeq`). A backup has lower numbers. The
server gives a device everything again if its number is higher than the user's, but
it can't tell once new writes have passed the device's number, and the device then
never gets some of the entries. So give every entry a new number, higher than any
that a device can have. **Before the app runs on the restored database**, run this
in `mongosh`, on that database, in this order:

```js
db.User.updateMany({}, { $inc: { syncSeq: 1000000 } })
db.Journal.updateMany({}, { $unset: { syncSeq: "" } })
```

The server numbers the entries again when each user's are next read or written, and
every device then gets all of them. After another restore, add a million more than
the last time (`2000000`, and so on), because that backup can be from before this
one.

What was saved after the backup was made:

- **A text that was changed since** is replaced by the one from the backup. A
  device that had the newer one sets it aside, and asks the user to review it. The
  user should open the app on each device, because no other one gets that text.
- **An entry that was created since** stays on the devices that have it, but isn't
  sent again until its text is edited there.
- **A password that was changed since** is the old one again.

### Moving an environment to another cluster

The stack doesn't record which cluster it is on, so `pulumi up` can't move it:
it would try to update objects that don't exist on the new cluster. The workflow
refuses instead, when the stack is deployed and its Deployment isn't on the
chosen cluster. To move it:

1. Point the stack's `mongoUri` (see "Changing a value") and the environment's
   `TEST_MONGO_URI` secret at a database the new cluster can reach.
2. Remove it from the old cluster, which takes the site down until step 3 ends:

   ```bash
   KUBECONFIG=<old cluster's kubeconfig> pulumi destroy --stack <environment>
   ```

3. Run the workflow with the new cluster. The new cluster's Cloudflare Tunnel
   controller points the domain at its own tunnel.

## Deploying by hand

Check out `pulumi/stacks` first (see "Stack configuration"). For a stack that
already has its config there, skip the `.env` steps. For a new one:

```bash
cd pulumi
npm install
cd app
pulumi stack init <stack>

cp .env.example .env
$EDITOR .env
node set-config.mjs --dry-run
node set-config.mjs
pulumi up
```

## A whole environment

How the `pi-k3s` stacks are set up: a test deployment on the Raspberry Pi
cluster, on the tailnet as `jp-pi`. From `pulumi/`:

```bash
for project in namespace mongodb mailpit app; do
  pulumi -C $project stack init pi-k3s
  pulumi -C $project config set-all --stack pi-k3s \
    --plaintext jp:kubeContext=pi-k3s --plaintext jp:namespace=journaling-place
done
openssl rand -hex 24 | tr -d '\n' | pulumi -C mongodb config set --stack pi-k3s --secret jp:mongoPassword
openssl rand -base64 512 | tr -d '\n' | pulumi -C mongodb config set --stack pi-k3s --secret jp:mongoKeyfile

pulumi -C namespace up --stack pi-k3s   # first: the others need it
pulumi -C mongodb up --stack pi-k3s
pulumi -C mailpit up --stack pi-k3s

pulumi -C mongodb stack output mongoUri --show-secrets --stack pi-k3s   # the app's MONGO_URI
pulumi -C mailpit stack output emailServer --stack pi-k3s               # the app's EMAIL_SERVER
```

Then configure the app as above, with these in `app/.env` besides the secrets:

```bash
KUBE_CONTEXT=pi-k3s
K8S_NAMESPACE=journaling-place
IMAGE_REPOSITORY=localhost/journaling.place
VERSION_LABEL=<tag>
TARGET_DOMAIN=jp-pi.<tailnet>.ts.net
INGRESS_CLASS_NAME=tailscale
```

The image is built on the Pi and imported into k3s, not pushed to a registry. To
deploy a version, from the repo root:

```bash
tag=$(git rev-parse --short HEAD)
docker build -t localhost/journaling.place:$tag .
docker save localhost/journaling.place:$tag | sudo k3s ctr images import -
pulumi -C pulumi/app config set --stack pi-k3s jp:versionLabel $tag
pulumi -C pulumi/app up --stack pi-k3s
```

Mailpit is reachable only from the cluster, because its inbox holds sign-in
links. (Links for `TEST_USER_EMAIL` go to the `testing` collection instead.)

```bash
kubectl -n journaling-place port-forward svc/mailpit 8026:8025
```

Taking it down:

- `pulumi destroy` in `mongodb` keeps the volume claim `data-mongodb-0`, so a
  later `up` with the same config finds its data again.
- The namespace is protected, because deleting it deletes that volume too. To do
  it anyway, run `pulumi state unprotect --all` in `namespace` first.
- MongoDB reads `mongoPassword` only when it first creates its data. Changing the
  key later locks the app and the readiness probe out.

## Config keys

All keys live in the `jp:` namespace. `kubeconfig`, `kubeContext` and `namespace`
apply to every project; the rest are the app's. The others take:

| Project | Key | Required | Default |
| --- | --- | --- | --- |
| `mongodb` | `mongoPassword` | yes (secret) | — |
| `mongodb` | `mongoKeyfile` | yes (secret) | — |
| `mongodb` | `mongoStorageSize` | no | `5Gi` |
| `mongodb` | `mongoImage` | no | `mongo:8` |
| `mailpit` | `mailpitImage` | no | `axllent/mailpit` |

The app's:

| Key | Variable | Required | Default | Purpose |
| --- | --- | --- | --- | --- |
| `versionLabel` | `VERSION_LABEL` | yes | — | Image tag to run; also served by `/api/info` |
| `imageRepository` | `IMAGE_REPOSITORY` | no | `tmshkr/journaling.place` | Docker Hub repository |
| `replicas` | `REPLICAS` | no | `1` | |
| `domain` | `TARGET_DOMAIN` | yes | — | Host served; names the Ingress |
| `ingressEnabled` | `INGRESS_ENABLED` | no | `true` | |
| `ingressClassName` | `INGRESS_CLASS_NAME` | no | `cloudflare-tunnel` | |
| `betterAuthUrl` | `BETTER_AUTH_URL` | no | `https://<domain>` | |
| `betterAuthSecret` | `BETTER_AUTH_SECRET` | yes (secret) | — | |
| `mongoUri` | `MONGO_URI` | yes (secret) | — | MongoDB connection string |
| `emailFrom` | `EMAIL_FROM` | yes | — | |
| `emailSecret` | `EMAIL_SECRET` | yes (secret) | — | |
| `emailServer` | `EMAIL_SERVER` | yes (secret) | — | SMTP connection string |
| `testUserEmail` | `TEST_USER_EMAIL` | yes | — | |
| `followUpQuestions` | `USE_WEBLLM` | no | `false` | `true` shows the follow-up question button in the editor. With `set-config.mjs`, use `true`, not the `1` the app itself reads |
| `promptOfTheDayEmail` | `PROMPT_OF_THE_DAY_EMAIL` | no | `true` | `false` leaves out the CronJob that sends the daily prompt |
| `prismaQueryEngineLibrary` | `PRISMA_QUERY_ENGINE_LIBRARY` | no | arm64 / OpenSSL 3 engine path | |
| `kubeconfig` | `KUBECONFIG` | no (secret) | ambient | Kubeconfig contents |
| `kubeContext` | `KUBE_CONTEXT` | no | current | Context within the kubeconfig |
| `namespace` | `K8S_NAMESPACE` | no | `default` | Target namespace |

## Notes

- Only one stack may hold a given `domain`: the Ingress is named after it. To
  move a domain between stacks, take it off the outgoing one first.
- An Ingress or `jp-<version>` release left behind by the Helm setup is not
  adopted. If one exists for the same domain, `pulumi up` fails on the Ingress
  name; delete the old one (or `pulumi import` it) first.
