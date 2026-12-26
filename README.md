# Flowtinus

Visual data flows: `flowtinus.core` (engine), `flowtinus.server` (api and supervisor), `flowtinus.editor` (web editor).

Engine benchmarks (`flowtinus.perf`): the report is at https://flowtinus-hub.github.io/flowtinus/.

## Requirements

- [Bun](https://bun.sh) 1.4.4+
- [Node.js](https://nodejs.org) 26+ (the git hooks: lint-staged, oxlint, prettier)
- Docker (for Postgres)

## Run locally

```sh
bun install
docker compose up -d                                  # Postgres on :5432
cp flowtinus.server/.env.example flowtinus.server/.env
bun run dev                                           # api :5190, supervisor, editor :5180
```

Open http://localhost:5180. On start the server applies the migrations and, with `SEED_DEV=true` (in
`.env.example`), makes a `dev` workspace and three users to sign in with:

| Email                | Password               | In `dev`                   |
| -------------------- | ---------------------- | -------------------------- |
| `dev@example.com`    | `flowtinus-dev-admin`  | admin; also a server admin |
| `editor@example.com` | `flowtinus-dev-editor` | editor                     |
| `viewer@example.com` | `flowtinus-dev-viewer` | viewer                     |

Starting again changes none of them: a password you changed stays changed.

`bun run dev:isolated` starts all three over a throwaway database on free ports, beside this one, and removes it when it
stops. It reads no `.env`: a setting goes as an argument (`bun run dev:isolated PASSWORD_SIGN_IN=false ...`).

If your `.env` is from before `SEED_DEV`, add `SEED_DEV=true` to `flowtinus.server/.env`, and to the root `.env` if you
run the server in Docker; a supervisor already in Kubernetes takes
`kubectl set env deployment/supervisor-pink SEED_DEV=true`. Your database goes on as it is, its secrets included.

## Run the server in Docker

```sh
cp .env.example .env                                  # once: SEED_DEV=true, without which it asks for SECRETS_KEYS and EDITOR_URL
docker compose --profile server up -d                 # Postgres, api :5190 and supervisor
docker compose --profile server up -d --build         # after code changes: rebuilds the image
bun run editor                                        # the editor, :5180
```

## Run everything behind HTTPS

The whole product in Docker, with a build of the editor in place of Vite, the Keycloak of development and an HTTPS proxy:

```sh
docker compose --env-file proxy/.env.example --profile server --profile auth --profile proxy up -d --build
```

Open https://localhost:8443. The certificate is of the proxy's own authority, so the browser warns:
[docs/authentication.md](docs/authentication.md#the-reference-proxy) says what the proxy does and how to trust it.

## The first server admin

A server without `SEED_DEV` starts with nobody in it. Make a setup code on the server, then open `/setup` in the editor
and type it with your name, email and a password (or an identity provider in place of the password):

```sh
bun run setup-code                                                      # reads flowtinus.server/.env
docker compose exec server bun flowtinus.server/api/setup-code-cli.ts   # the server in Docker
```

The code is valid for 1 hour and works once; a new one voids it. No code is made once the server has had a server admin.

## When no server admin can sign in

Whoever has access to the server itself makes a one-time link, with the email of a user who has signed in before:

```sh
bun run emergency-recovery ana@example.com                                                       # reads flowtinus.server/.env
docker compose exec server bun flowtinus.server/api/emergency-recovery-cli.ts ana@example.com    # the server in Docker
```

Only the command shows the link, which is valid for 15 minutes and works once. It opens a session of 1 hour that can
recover that user's access and make them a server admin, and nothing else:
[docs/authentication.md](docs/authentication.md#emergency-recovery). When no server admin has a way to sign in, the server
starts all the same, and its log points to this command.

## Sign-in methods

People sign in with an email and a password, through any number of OIDC identity providers, or both, as the server is
configured: [docs/authentication.md](docs/authentication.md) has the settings, what a provider needs, and a complete
example of each kind of server to run on your machine. Each user links and unlinks their identities at
`/profile`; a provider may also be allowed to link by email, or to make a user for someone new.

## Users

A server admin manages the users at `/admin/users`:

- **Invite** a person: you get a link to send them, valid for 7 days, with which they choose a password or sign
  in through a provider that proves the email invited. No email is sent by the server. Until they use it they can already be
  added to workspaces. A new link voids the one before, and correcting the email of an invitation makes a new one.
- **Access recovery link**, for someone who cannot sign in: valid for 1 hour. Using it sets a new password, or links an
  identity of a provider, and ends all their sessions.
- **Change the email**: the earlier one stays theirs, only so that git commits made with it still have their author.
- **Deactivate**: their sessions, access tokens and links end at once and for good. Their schedules, webhooks and
  deployments go on. Reactivated, they have the workspaces and the ways to sign in they had.
- **Server admin**: given and taken. The last active one can be neither demoted nor deactivated.

Each link is shown once, to who made it, and works once. Nobody is ever deleted.

A server admin has no access to what a workspace holds. **Other workspaces**, in `/workspaces`, lists the ones they do
not administer; to go in, a server admin enters it as an admin, which its members see and the audit records.

## Audit

Server admins read who signed in and who changed what at `/admin/audit`. The server removes the events older than
`AUDIT_RETENTION_DAYS` (365 by default). A local server has no sign-in, so it has none of these pages.

## Supervisors in Kubernetes (optional)

Each Deployment is a pool of supervisors with its own workers, tags and color; every pod shows on the Workers page,
and they share the queue. Locally: Docker Desktop → Kubernetes → Create cluster.

### Build the image

```sh
docker compose up -d                                    # Postgres, reached at host.docker.internal
docker compose build server                             # again after a server change
docker tag flowtinus-server:latest flowtinus-server:dev # a fixed tag, so the cluster doesn't pull
```

### Create the deployment

```sh
kubectl create deployment supervisor-pink --image=flowtinus-server:dev -- bun flowtinus.server/supervisor/main.ts
```

### Set the environment (configs)

`FIRE_AND_FORGET_PER_WORKER` is how many runs one Flow Invoker may fire and forget, per worker (default 4).

```sh
kubectl set env deployment/supervisor-pink DATABASE_URL=postgres://flowtinus:flowtinus@host.docker.internal:5432/flowtinus \
  ENVIRONMENT=DEV SEED_DEV=true LOG_FORMAT=json WORKERS=6 WORKER_TAGS=default WORKER_COLOR=pink FIRE_AND_FORGET_PER_WORKER=4
```

Changing a setting later restarts the pods one by one:

```sh
kubectl set env deployment/supervisor-pink WORKER_TAGS=default,heavy
kubectl set env deployment/supervisor-pink WORKERS=8 FIRE_AND_FORGET_PER_WORKER=10
```

### Graceful stop

On SIGTERM a supervisor waits for its runs (up to 11 minutes); Kubernetes kills it after 30 s unless you raise that.

```sh
kubectl patch deployment/supervisor-pink -p '{"spec":{"template":{"spec":{"terminationGracePeriodSeconds":660}}}}'
```

### Scale up/down

Fewer pods stop gracefully. An HPA works too.

```sh
kubectl scale deployment/supervisor-pink --replicas=3
```

### Update the image

```sh
kubectl rollout restart deployment/supervisor-pink
```

### Inspect and remove

```sh
kubectl get pods -l app=supervisor-pink
kubectl logs -f deployment/supervisor-pink
kubectl delete deployment/supervisor-pink
```

### Logs and metrics

An otel-collector on each node sends the pods' logs and metrics (namespace `default`) to the openobserve of Compose's
`--profile observability` ([observability/k8s/otel-collector.yaml](observability/k8s/otel-collector.yaml)). There the
service is the Deployment and the instance its pod; the metrics are `k8s_pod_*` and `k8s_container_*`.

```sh
kubectl create namespace observability
kubectl -n observability create secret generic openobserve --from-literal=OPENOBSERVE_URL=http://host.docker.internal:5080/api/default \
  --from-literal=OPENOBSERVE_USER=root@flowtinus.local --from-literal=OPENOBSERVE_PASSWORD='Flowtinus#2026'
kubectl apply -f observability/k8s/otel-collector.yaml
```

## Reset the database

```sh
docker compose exec postgres psql -U flowtinus -d postgres -c "DROP DATABASE flowtinus WITH (FORCE)" -c "CREATE DATABASE flowtinus"
```

## Tests

```sh
bun run typecheck
bun run test
```
