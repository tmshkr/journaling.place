# journaling.place on pi-k3s

A test deployment on the Raspberry Pi cluster, on the tailnet as `jp-pi`. The
app is the `pi-k3s` stack of [`pulumi/`](../../pulumi). [`deps.yaml`](deps.yaml)
is what it needs around it, which Pulumi doesn't manage: the
`journaling-place` namespace, a single-node MongoDB and Mailpit.

## First time

The MongoDB password and replica set keyfile live in a Secret made by hand:

```bash
kubectl create namespace journaling-place
kubectl -n journaling-place create secret generic mongodb \
  --from-literal=password="$(openssl rand -hex 24)" \
  --from-literal=keyfile="$(openssl rand -base64 512 | tr -d '\n')"
kubectl apply -f k8s/pi-k3s/deps.yaml
```

Then set up the stack as [`pulumi/README.md`](../../pulumi/README.md) describes,
with these in `pulumi/.env` besides the secrets:

```bash
KUBE_CONTEXT=pi-k3s
K8S_NAMESPACE=journaling-place
IMAGE_REPOSITORY=localhost/journaling.place
VERSION_LABEL=<tag>
TARGET_DOMAIN=jp-pi.<tailnet>.ts.net
INGRESS_CLASS_NAME=tailscale
MONGO_URI="mongodb://root:<password>@mongodb-0.mongodb.journaling-place.svc.cluster.local:27017/jp?authSource=admin&replicaSet=rs0"
EMAIL_SERVER=smtp://mailpit:1025
```

## Deploy a version

The image is built on the Pi and imported into k3s, not pushed to a registry:

```bash
tag=$(git rev-parse --short HEAD)
docker build -t localhost/journaling.place:$tag .
docker save localhost/journaling.place:$tag | sudo k3s ctr images import -
cd pulumi
pulumi config set --stack pi-k3s jp:versionLabel $tag
pulumi up --stack pi-k3s
```

## Reading its mail

Every email goes to Mailpit, sign-in links included, which only the cluster can
reach:

```bash
kubectl -n journaling-place port-forward svc/mailpit 8026:8025
```

Sign-in links for `TEST_USER_EMAIL` aren't emailed; they go to the `testing`
collection, for the e2e tests.
