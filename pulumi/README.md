# Pulumi deployment

The app on Kubernetes, as Pulumi projects. Each has its own state and
stacks, and is deployed on its own:

| Directory | Project | What it is |
| --- | --- | --- |
| [`app/`](app) | `journaling-place` | The app. The only one GitHub Actions deploys |
| [`postgres/`](postgres) | `journaling-place-postgres` | The app's Postgres, with nightly backups |
| [`mailpit/`](mailpit) | `journaling-place-mailpit` | Mailpit, which catches a test deployment's mail |
| [`namespace/`](namespace) | `journaling-place-namespace` | The namespace the others deploy into, when it isn't `default` |

They share `lib/`, `package.json` and `node_modules`, so run `npm install` once,
here. No project reads another's state: what the app needs from the others, it
gets as config (see [A whole environment](#a-whole-environment)).

`mongodb/` is what the app used before Postgres. It stays until the old data is
deleted (see [Moving to Postgres](#moving-to-postgres)).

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
Pulumi. The database is not part of this project: `databaseUrl` is a connection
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
`TEST_USER_EMAIL`, `CF_SKIP_TOKEN` and `TEST_DATABASE_URL` still are, for the e2e
tests.

The job joins the tailnet as `tag:ci` and writes its kubeconfig with
`tailscale configure kubeconfig oci-k3s-<cluster>-operator`, for the chosen
cluster's Tailscale operator. That kubeconfig holds no credentials, and
the stack's `kubeconfig` key is left unset, so it is what Pulumi uses. The job
then checks that the cluster's `kube-public/oci-k3s-cluster` ConfigMap names the
cluster asked for. The `KUBECONFIG` environment secrets are no longer read.
To offer another oci-k3s cluster, add its name to the workflow's `cluster`
options.

`databaseUrl` is an in-cluster address, so it must name a database on the chosen
cluster.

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

   ⚠️ If a secret was changed in between, such as the password in `databaseUrl`, the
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
  [below](#after-restoring-a-backup). Each start runs `prisma migrate deploy`,
  which leaves alone what a newer version has changed, so a migration has to work
  with the previous version too. Entries are encrypted, so the server can't convert
  them to an older format.
- ⚠️ **A version from before Postgres can't be brought back this way.** It would
  open the site on the old MongoDB, without anything that was written since. See
  [Moving to Postgres](#moving-to-postgres).
- **To turn off follow-up questions**, set `jp:followUpQuestions` to `false` (see
  "Changing a value") and deploy, rather than rolling back the code.
- **`kubectl rollout undo` is only a stopgap.** It restores the old image, but the
  ConfigMap and Secret keep their new values, so `/api/info` still reports the
  new version, and Pulumi doesn't know about it. Redeploy as above afterwards.

## Backups

The `postgres` project's CronJob `postgres-backup` dumps the database every night
at 9:00 UTC with `pg_dump` and uploads it to S3 as
`postgres/<stack>/<time>.dump`. S3 encrypts it, and deletes it after 30 days.
Nothing tells you if one fails, so look now and then:

```bash
kubectl get cronjob postgres-backup          # LAST SCHEDULE
kubectl get jobs | grep postgres-backup      # Complete
aws s3 ls s3://<bucket>/postgres/<stack>/ | tail -3
```

To make one right away: `kubectl create job --from=cronjob/postgres-backup backup-now`.

### Setting up the bucket

Once for all environments. The job's user can only add files, so whoever has its key
can't read a backup, nor destroy one: the bucket keeps what is overwritten. (In
`us-east-1`, leave `--create-bucket-configuration` out.)

```bash
aws s3api create-bucket --bucket <bucket> --region <region> \
  --create-bucket-configuration LocationConstraint=<region>
aws s3api put-public-access-block --bucket <bucket> --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-versioning --bucket <bucket> --versioning-configuration Status=Enabled
aws s3api put-bucket-lifecycle-configuration --bucket <bucket> --lifecycle-configuration \
  '{"Rules":[{"ID":"expire","Status":"Enabled","Filter":{"Prefix":"postgres/"},"Expiration":{"Days":30},"NoncurrentVersionExpiration":{"NoncurrentDays":30}}]}'

aws iam create-user --user-name journaling-place-backup
aws iam put-user-policy --user-name journaling-place-backup --policy-name upload --policy-document \
  '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"s3:PutObject","Resource":"arn:aws:s3:::<bucket>/postgres/*"}]}'
aws iam create-access-key --user-name journaling-place-backup
```

The key goes into the `postgres` stack's `backupAccessKeyId` and
`backupSecretAccessKey`.

### After restoring a backup

Devices remember the number of the last write that they got, in a sequence that
the server keeps for each user (`User.syncSeq`). A backup has lower numbers. The
server gives a device everything again if its number is higher than the user's, but
it can't tell once new writes have passed the device's number, and the device then
never gets some of the entries. So `scripts/renumber-entries.mjs` gives every entry a
new number, higher than any that a device can have. ⚠️ **It has to run before the app
uses the restored database.**

1. Stop everything that writes, and wait until the app's pod is gone:

   ```bash
   kubectl patch cronjob jp-<stack>-prompt-of-the-day -p '{"spec":{"suspend":true}}'
   kubectl scale deployment jp-<stack> --replicas=0
   ```

2. Put the current database aside, rather than delete it, and restore the backup
   into a new one:

   ```bash
   aws s3 cp s3://<bucket>/postgres/<stack>/<time>.dump jp.dump
   kubectl exec postgres-0 -- psql -U postgres -v ON_ERROR_STOP=1 \
     -c 'ALTER DATABASE jp RENAME TO jp_before_restore' -c 'CREATE DATABASE jp OWNER jp'
   kubectl exec -i postgres-0 -- pg_restore -U jp -d jp \
     --no-owner --exit-on-error --single-transaction < jp.dump
   ```

3. Give every entry its new number, from the repo root. The address is the stack's
   `databaseUrl` with `localhost:5434` in place of its host and port:

   ```bash
   kubectl port-forward postgres-0 5434:5432 &
   DATABASE_URL=postgresql://jp:<password>@localhost:5434/jp \
     node scripts/renumber-entries.mjs 1000000
   ```

   After another restore, raise them by a million more than the last time
   (`2000000`, and so on), because that backup can be from before this one.

4. Start the app again, open a journal, and then the job:

   ```bash
   kubectl scale deployment jp-<stack> --replicas=1
   kubectl patch cronjob jp-<stack>-prompt-of-the-day -p '{"spec":{"suspend":false}}'
   ```

5. Once nothing in it is needed any more, drop `jp_before_restore`.

What was saved after the backup was made:

- **A text that was changed since** is replaced by the one from the backup. A
  device that had the newer one sets it aside, and asks the user to review it. The
  user should open the app on each device, because no other one gets that text.
- **An entry that was created since** stays on the devices that have it, but isn't
  sent again until its text is edited there.
- **A password that was changed since** is the old one again.

## Moving to Postgres

The switch from MongoDB. `scripts/migrate-to-postgres` copies everything once, and
the site is closed meanwhile. Rehearse it on a copy of production's data, then on
`staging`, and note how long each step takes.

⚠️ **After step 7 there is no way back:** what is written from then on is only in
Postgres. Before it, going back means starting the MongoDB version again.

**Before the day:**

- Count the tabs from before local-first sync (`docs/old-clients.md` in the last
  MongoDB version says how). Such a tab can't connect to the new version, and what is
  typed in it isn't saved.
- Deploy the `postgres` stack, with its backups, and check that one arrives. Its objects
  have the same names in every stack, so where `staging` and `production` share a
  cluster, give each a namespace of its own: set `jp:namespace` to
  `journaling-place-<stack>` in the `namespace` and `postgres` stacks, and deploy
  `namespace` first. The app stays where it is. Add `-n journaling-place-<stack>` to
  the commands here that use `postgres-0` or `postgres-backup`.
- Set `databaseUrl` in the app's stack. Leave `mongoUri` until the end: the MongoDB
  version needs it.
- Set `tailscaleHostname` in the `postgres` stack, let `tag:ci` reach that name on
  port 5432 in the tailnet's policy, and set `TEST_DATABASE_URL` in the GitHub
  environment to `postgresql://jp:<password>@<tailscaleHostname>.<tailnet>.ts.net:5432/jp`.
  ⚠️ Otherwise each deploy goes live, but its browser tests fail and it isn't tagged.
- Let `tag:ci` reach `jp-<stack>.<tailnet>.ts.net` on port 443 too, for step 5.
- Have two checkouts with `pnpm install` done: this version, and the last MongoDB
  version (`<old>` below).

**On the day:**

1. **Announce it, and back up MongoDB:**

   ```bash
   kubectl port-forward svc/<mongodb service> 27017:27017 &
   export MONGO_URI='mongodb://<user>:<password>@localhost:27017/<database>?authSource=admin&directConnection=true'
   mongodump --uri "$MONGO_URI" --gzip --archive=before-postgres.gz
   ```

2. **Close the site.** A rolling update isn't enough: old and new pods would write to
   different databases. Wait until no pod is left. Tabs that are open go on saving on
   the device.

   ```bash
   kubectl patch cronjob jp-<stack>-prompt-of-the-day -p '{"spec":{"suspend":true}}'
   kubectl scale deployment jp-<stack> --replicas=0
   kubectl wait --for=delete pod --timeout=120s \
     -l app.kubernetes.io/instance=jp-<stack>,app.kubernetes.io/name=journaling-place
   ```

3. **Number the last entries.** An entry that code from before local-first sync wrote
   has no number, or an outdated one, until its user's next sync. In `<old>`:

   ```bash
   cd apps/trpc-server
   node --input-type=module -e '
     const { mongoClient } = await import("common/mongo/client.ts");
     const { stampJournals } = await import("./src/sync/stamp.ts");
     const users = await mongoClient.db().collection("User").find().project({ _id: 1 }).toArray();
     for (const { _id } of users) await stampJournals(mongoClient, String(_id));
     console.log(`Numbered the entries of ${users.length} users`);
     await mongoClient.close();
   '
   ```

   From here on, MongoDB is only read.

4. **Create the tables, copy and compare.** In this version's checkout:

   ```bash
   kubectl port-forward postgres-0 5434:5432 &
   export DATABASE_URL='postgresql://jp:<password>@localhost:5434/jp'
   pnpm exec prisma migrate deploy
   pnpm --filter migrate-to-postgres run migrate
   ```

   It first checks that Postgres will take everything, and names each document that it
   won't. It copies in one transaction, so if it fails, fix the cause and run it again.
   **Go on only if it ends with "Everything is in Postgres".** It prints no text, salt,
   token or address, only ids.

5. **Start the new version where only you can reach it.** Commands from here on are
   from the repo root.

   ```bash
   git -C pulumi/stacks switch main && git -C pulumi/stacks pull
   pulumi -C pulumi/app config set --stack <stack> jp:ingressClassName tailscale
   pulumi -C pulumi/app config set --stack <stack> jp:domain jp-<stack>.<tailnet>.ts.net
   pulumi -C pulumi/app config set --stack <stack> jp:promptOfTheDayEmail false
   pulumi -C pulumi/app config get --stack <stack> jp:betterAuthUrl   # if set, change it too
   git -C pulumi/stacks commit -am "Open <stack> on the tailnet only"
   pulumi -C pulumi/app preview --diff --stack <stack> -c jp:versionLabel=preview
   git -C pulumi/stacks restore .   # the preview wrote its versionLabel there
   ```

   ⚠️ **The preview has to delete the Ingress of the public domain,** and create
   `jp-<stack>` instead. The workflow uses only the *pinned* configuration, and with
   the old one it would open the site to everyone. So push the commit, pin it, and
   push that too ("Changing a value"). Then:

   ```bash
   git ls-tree HEAD pulumi/stacks; git -C pulumi/stacks rev-parse HEAD   # the same commit
   gh variable set TARGET_DOMAIN --env <stack> --body jp-<stack>.<tailnet>.ts.net
   ```

   Run the deploy workflow from that branch. It also runs the browser tests, against
   the tailnet address. (On `staging`, check that it scales the app up again: Pulumi
   may report a conflict over `replicas` or `suspend`, which `kubectl` changed. Never
   settle that by scaling up first, because that would start the old version.)

6. **Decide.** All of these have to be true:

   - The comparison in step 4 found nothing, and the workflow's browser tests passed.
   - `kubectl get ingress` doesn't list the public domain, and the log has no errors.
   - Your own account opens on the tailnet address with its password, and has its
     entries. You have to sign in there: the browser keeps the session's cookie for
     the public address.
   - A session from before still works. Copy the `Cookie` header from a browser that
     was signed in on the public address. This has to print an id, not `null`:

     ```bash
     read -rs COOKIE   # paste it; it isn't shown, or kept in the shell's history
     curl -s https://jp-<stack>.<tailnet>.ts.net/api/auth/get-session \
       -H @- <<< "Cookie: $COOKIE" | jq '.user | {id}'
     ```

   **To go back instead,** set `TARGET_DOMAIN` to the public domain again, and run the
   workflow of the last MongoDB version, from its `production-*` tag: that commit pins
   the configuration that belongs to it. Before the next attempt, put the copy aside:

   ```bash
   kubectl exec postgres-0 -- psql -U postgres -v ON_ERROR_STOP=1 \
     -c 'ALTER DATABASE jp RENAME TO jp_first_attempt' -c 'CREATE DATABASE jp OWNER jp'
   ```

7. **Open the site.** Undo the settings of step 5 in the same way: change them, look at
   the preview, commit, pin and push, set `TARGET_DOMAIN` back, and run the workflow.
   Then open a browser that was signed in before: it still is, asks for no password,
   and what was written while the site was closed arrives.

8. **Make a backup right away** (see [Backups](#backups)).

**After 30 days,** once nothing else uses that MongoDB, delete it, its last backup,
`mongoUri` in the stacks, `pulumi/mongodb` and `scripts/migrate-to-postgres`.

## Moving an environment to another cluster

The stack doesn't record which cluster it is on, so `pulumi up` can't move it:
it would try to update objects that don't exist on the new cluster. The workflow
refuses instead, when the stack is deployed and its Deployment isn't on the
chosen cluster. To move it:

1. Point the stack's `databaseUrl` (see "Changing a value") and the environment's
   `TEST_DATABASE_URL` secret at a database the new cluster can reach.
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
for project in namespace postgres mailpit app; do
  pulumi -C $project stack init pi-k3s
  pulumi -C $project config set-all --stack pi-k3s \
    --plaintext jp:kubeContext=pi-k3s --plaintext jp:namespace=journaling-place
done
for key in postgresPassword postgresAppPassword; do
  openssl rand -hex 24 | tr -d '\n' | pulumi -C postgres config set --stack pi-k3s --secret jp:$key
done
pulumi -C postgres config set --stack pi-k3s jp:backups false   # or see "Backups"

pulumi -C namespace up --stack pi-k3s   # first: the others need it
pulumi -C postgres up --stack pi-k3s
pulumi -C mailpit up --stack pi-k3s

pulumi -C postgres stack output databaseUrl --show-secrets --stack pi-k3s   # the app's DATABASE_URL
pulumi -C mailpit stack output emailServer --stack pi-k3s                   # the app's EMAIL_SERVER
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

Mailpit's inbox holds sign-in links. (Links for `TEST_USER_EMAIL` go to the
`TestSignInLink` table instead.) On `pi-k3s` it's on the tailnet, as
`https://jp-mailpit-pi.<tailnet>.ts.net`:

```bash
pulumi -C mailpit config set --stack pi-k3s jp:tailscaleHostname jp-mailpit-pi
pulumi -C mailpit up --stack pi-k3s
```

⚠️ Whoever can reach it can sign in as anyone who asks for a link there. So never set
this where people have real accounts. Without it, only the cluster can reach Mailpit:

```bash
kubectl -n journaling-place port-forward svc/mailpit 8026:8025
```

Taking it down:

- `pulumi destroy` in `postgres` keeps the volume claim `data-postgres-0`, so a
  later `up` with the same config finds its data again.
- The namespace is protected, because deleting it deletes that volume too. To do
  it anyway, run `pulumi state unprotect --all` in `namespace` first.
- Postgres reads its passwords only when it first creates its data. Changing
  `postgresAppPassword` later locks the app and the backups out, unless it's changed
  in the database too: `ALTER ROLE jp PASSWORD '…'`.

## Config keys

All keys live in the `jp:` namespace. `kubeconfig`, `kubeContext` and `namespace`
apply to every project; the rest are the app's. The others take:

| Project | Key | Required | Default |
| --- | --- | --- | --- |
| `postgres` | `postgresPassword` | yes (secret) | — (of the superuser, `postgres`) |
| `postgres` | `postgresAppPassword` | yes (secret) | — (of the app's user, `jp`, who owns the database `jp`) |
| `postgres` | `postgresStorageSize` | no | `5Gi` |
| `postgres` | `postgresImage` | no | `postgres:19` |
| `postgres` | `tailscaleHostname` | for the browser tests | — (opens the database to the tailnet under this name) |
| `postgres` | `backups` | no | `true` |
| `postgres` | `backupBucket`, `backupRegion` | with `backups` | — |
| `postgres` | `backupAccessKeyId`, `backupSecretAccessKey` | with `backups` (secrets) | — |
| `postgres` | `backupSchedule` | no | `0 9 * * *` (UTC) |
| `postgres` | `awsCliImage` | no | a pinned `amazon/aws-cli` |
| `mailpit` | `mailpitImage` | no | `axllent/mailpit` |
| `mailpit` | `tailscaleHostname` | no | — (opens the inbox to the tailnet under this name) |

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
| `databaseUrl` | `DATABASE_URL` | yes (secret) | — | Postgres connection string. Not to a pooler that shares connections between transactions |
| `emailFrom` | `EMAIL_FROM` | yes | — | |
| `emailSecret` | `EMAIL_SECRET` | yes (secret) | — | |
| `emailServer` | `EMAIL_SERVER` | yes (secret) | — | SMTP connection string |
| `testUserEmail` | `TEST_USER_EMAIL` | yes | — | |
| `followUpQuestions` | `USE_WEBLLM` | no | `false` | `true` shows the follow-up question button in the editor. With `set-config.mjs`, use `true`, not the `1` the app itself reads |
| `promptOfTheDayEmail` | `PROMPT_OF_THE_DAY_EMAIL` | no | `true` | `false` leaves out the CronJob that sends the daily prompt |
| `kubeconfig` | `KUBECONFIG` | no (secret) | ambient | Kubeconfig contents |
| `kubeContext` | `KUBE_CONTEXT` | no | current | Context within the kubeconfig |
| `namespace` | `K8S_NAMESPACE` | no | `default` | Target namespace |

## Notes

- Only one stack may hold a given `domain`: the Ingress is named after it. To
  move a domain between stacks, take it off the outgoing one first.
- An Ingress or `jp-<version>` release left behind by the Helm setup is not
  adopted. If one exists for the same domain, `pulumi up` fails on the Ingress
  name; delete the old one (or `pulumi import` it) first.
