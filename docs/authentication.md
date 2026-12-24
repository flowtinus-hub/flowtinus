# Sign-in methods

A server lets people sign in with a password, through OIDC identity providers (Keycloak, Auth0, Entra ID, Clerk...), or
both. The user, their profile and their session are Flowtinus's own: a provider only proves who a person is
([ADR 0010](adr/0010-user-profile-and-session-are-flowtinus-own.md)). A local server (`LOCAL_REPO`) has no sign-in and
ignores these settings. `ENVIRONMENT=LOCAL` is reserved for this mode: without `LOCAL_REPO` the server refuses to start
with that name.

While a signed-in tab is visible, the editor checks the session every four seconds unless a check is still pending.
Each check has a 15-second timeout. Hiding the tab cancels the check; showing it starts a new one. These checks do not
extend the session. If it ends, the editor warns about unsaved changes to flows, scripts or the profile name and offers
to sign in again in another tab to keep those edits.

| Variable           | Default | What it is                                       |
| ------------------ | ------- | ------------------------------------------------ |
| `PASSWORD_SIGN_IN` | `true`  | `false` turns the password off, for everybody    |
| `OIDC_PROVIDERS`   | none    | a JSON list of providers, on one line, see below |

The server refuses to start with no method, or with a provider whose settings are wrong; the error says which field. A
provider that does not answer stops neither the server nor the other methods: it is asked again at the next sign-in.

## A provider

```sh
OIDC_PROVIDERS='[{"id":"company","name":"The company","issuer":"https://id.example.com/realms/all","clientId":"flowtinus","clientSecret":"..."}]'
```

| Field                                  |          | What it is                                                                                    |
| -------------------------------------- | -------- | --------------------------------------------------------------------------------------------- |
| `id`                                   | required | lowercase letters, digits and hyphens. Never change it: it is part of the return address      |
| `name`                                 | required | what the sign-in page shows. It may change at any time                                        |
| `issuer`                               | required | `https`; `http` only on localhost, or in development (`ENVIRONMENT=DEV` with `SEED_DEV=true`) |
| `clientId`                             | required |                                                                                               |
| `clientSecret`                         | optional | leave it out for a public client                                                              |
| `trustEmailWhenUnverifiedClaimMissing` | `false`  | see "The email"                                                                               |
| `linkByEmail`                          | `false`  | see "People the server does not know yet"                                                     |
| `provision`                            | `false`  | see "People the server does not know yet"                                                     |
| `provisionDomains`                     | optional | with `provision`: a list of domains, such as `["example.com"]`                                |

At the provider, register a web client with the Authorization Code flow, and this return address:

```
<EDITOR_URL>/api/auth/oidc/<id>/return
```

Flowtinus asks for the scopes `openid email profile`, uses PKCE (S256), `state` and `nonce`, and verifies the signature of
the ID token with the provider's published keys (RS256 and the other asymmetric algorithms; not HS256).

What a provider needs depends on what it is for:

| The provider                                                                       | To sign in    | To prove a recent authentication |
| ---------------------------------------------------------------------------------- | ------------- | -------------------------------- |
| publishes its settings (`<issuer>/.well-known/openid-configuration`) and its keys  | yes           | yes                              |
| answers the Authorization Code flow with an ID token signed with an asymmetric key | yes           | yes                              |
| says the email and that it is verified                                             | no, see below | no                               |
| says `auth_time` in the ID token                                                   | no            | yes                              |
| asks for the sign-in again when sent `prompt=login` and `max_age=0`                | no            | yes                              |
| has its clock within 30 seconds of the server's                                    | no            | yes                              |

The email matters only the first time, for an invitation, `linkByEmail` or `provision`.

**To sign in**, a provider needs nothing else. **To count as a recent authentication** (creating an access token, changing
an email, deactivating someone...), its ID token must also say when the person authenticated, in `auth_time`, and that must
be less than 10 minutes ago. Keycloak says it always; others only when configured to. Without it the person signs in as
usual, and those actions are refused to them.

**To confirm who one is** when the last authentication is older than that, Flowtinus sends the person to the provider again,
in a window of its own, and asks for a new sign-in (`prompt=login` and `max_age=0`). It is accepted when:

- the identity is one linked to that user;
- `auth_time` is there, and says that the person authenticated after they were sent. The clocks of the two servers may be 30
  seconds apart, no more: keep both synchronized.

A provider that goes on with the session it had, or that leaves `auth_time` out, is refused, and the person is told why; they
may use another of their ways to sign in. Their session stays as it was.

## The email

A person already linked signs in by the issuer and its `sub`, whatever the provider says of their email. The email only
matters to finish an invitation: the provider must say the email invited, and that it is verified.

- `email_verified: true` is accepted, and `false` always refused.
- Some providers never send `email_verified`. If yours only has emails it verified, or that your company assigned,
  `trustEmailWhenUnverifiedClaimMissing` accepts them. Do not turn it on where people type their own email.
- A missing email is never replaced by the user name.

When a person's email at the provider is not the one invited, a server admin fills it in at `/admin/users` (**Email at a
provider**). That voids the link and makes another; the person's email in Flowtinus stays the one invited.

## Linking an identity

Someone signed in links and unlinks identities at `/profile`, after confirming who they are. An identity is of one user at
most, and nobody unlinks the last way they have to sign in to the server as it is configured. Unlinking an identity ends the
user's other sessions opened through its provider; the one they are using goes on.

## People the server does not know yet

An identity nobody has is refused, unless its provider has one of these settings. Both are off by default, are independent of
each other and of `trustEmailWhenUnverifiedClaimMissing`, and need an email proven as above.

- `linkByEmail`: the identity is linked to the active user who has that email now. Use it only with a provider that never
  gives someone's address to another person: whoever proves the address enters as that user.
- `provision`: a user is made, with the name and the email the provider says, no workspace and no privilege. With
  `provisionDomains`, only for emails of those domains, compared whole: `example.com` does not include `sub.example.com`.
  Without it, anyone who can have an identity at the provider gets a user. Nobody is provisioned before the server is set up.

| `linkByEmail` | `provision` | The email of an active user | An email no user has or had |
| ------------- | ----------- | --------------------------- | --------------------------- |
| `false`       | `false`     | refused                     | refused                     |
| `true`        | `false`     | linked                      | refused                     |
| `false`       | `true`      | refused                     | a user is made              |
| `true`        | `true`      | linked                      | a user is made              |

An email that a user had before, or that is of an invited or a deactivated user, is always refused: an invited person uses
their invitation. The person refused is told the same in every case; the reason is in `/admin/audit`. Later sign-ins change
neither the name nor the email.

## Changing the methods

Changing a `name` changes nothing else. When a method is taken out, its sessions end the next time the server starts; its
passwords and links are kept, and work again if it returns. Before turning the password off, make sure a server admin can
sign in through a provider: an access recovery link, made for oneself too, links one. If none can any more, there is the
emergency recovery.

## Emergency recovery

For when no server admin can sign in: they left, lost their password, or the provider that knew them was taken out. It
starts on the server itself, where a command makes a link for one user:

```sh
bun run emergency-recovery ana@example.com                                                       # reads flowtinus.server/.env
docker compose exec server bun flowtinus.server/api/emergency-recovery-cli.ts ana@example.com    # the server in Docker
```

- It takes the current email of someone who has signed in before, active or deactivated. An invited user has only their
  invitation: recover someone else, who then invites them again. A server that never had a server admin has the setup code
  instead, and a local server has neither.
- The link is printed by the command and kept or logged nowhere. It is valid for 15 minutes and works once; reading its page
  does not use it up. The server has one at a time: a new one voids the one before, and ends the session that one opened.
- The command makes the link even when a server admin has a way to sign in, and says so: the server cannot tell whether they
  still know their password.

The link opens an **emergency session**, in place of the session the browser had. It ends 1 hour after it was opened, however
much it is used, and also when someone signs in or out in that browser. Opening it changes nothing of the user; inside it
there are two actions, each confirmed:

- **Recover access**: sets a password, where the server has passwords, or links an identity through a provider. A
  deactivated user is active again, and every session the user had ends. It never turns the password on: on a server with
  OIDC only, it links an identity.
- **Make a server admin**: that same user, once active.

Everything else is refused to it, whatever it did before: workspaces, access tokens, the MCP, the users and the audit. To go
on, sign in. The link, its use and each action are in `/admin/audit`.

## Examples

| Scenario                                                          | Sign-in                                 |
| ----------------------------------------------------------------- | --------------------------------------- |
| [Local server](#local-server)                                     | none: whoever calls is its server admin |
| [Development of this repository](#development-of-this-repository) | a password, with seeded users           |
| [Independent server](#independent-server)                         | a password                              |
| [Corporate server](#corporate-server)                             | OIDC only                               |
| [Hybrid server](#hybrid-server)                                   | a password and several providers        |
| [Keycloak and the HTTPS proxy](#keycloak-and-the-https-proxy)     | development of the sign-in itself       |

The last four run the whole product in Docker behind [the reference proxy](#the-reference-proxy), at https://localhost:8443. The
browser warns about the certificate: see there. The three servers below are made in a Compose project of their own,
`flowtinus-trial`, so that the database of development is not theirs; stop the Flowtinus you have running first, as both
use the same ports (`docker compose --profile "*" stop`). To delete one, its database included, as
before going on to another of the three:

```sh
docker compose -p flowtinus-trial --env-file .env.trial --profile "*" down -v
```

### Local server

[docs/local-server](local-server/README.md): the server on your own clone of a flows repo, only for your machine.

### Development of this repository

As in the [README](../README.md#run-locally): `bun run dev` with `flowtinus.server/.env.example`, and
`dev@example.com` / `flowtinus-dev-admin` to sign in. To try a provider there, without the proxy, see
[Keycloak without the proxy](#keycloak-without-the-proxy).

### Independent server

An email and a password, and nothing outside. `.env.trial`, at the root of the repository:

```sh
ENVIRONMENT=PROD
EDITOR_URL=https://localhost:8443
TRUSTED_PROXIES=10.213.47.2
SERVER_PORT=127.0.0.1:5190
# a key of your own: bun -e "console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'))"
SECRETS_KEYS=v1:<base64 of 32 bytes>
```

```sh
docker compose -p flowtinus-trial --env-file .env.trial --profile server --profile proxy up -d --build
docker compose -p flowtinus-trial --env-file .env.trial exec server bun flowtinus.server/api/setup-code-cli.ts
```

Open https://localhost:8443/setup and type the code, your name, an email and a password. The others come in by an invitation, at
`/admin/users`.

### Corporate server

OIDC only: nobody has a password. The company's provider is here the Keycloak of development, at an `https` address as a real
one would be. `.env.trial` is the one above and:

```sh
PASSWORD_SIGN_IN=false
OIDC_PROVIDERS='[{"id":"keycloak","name":"The company","issuer":"https://keycloak.localhost:8443/realms/flowtinus","clientId":"flowtinus","clientSecret":"flowtinus-dev-client","provision":true,"provisionDomains":["example.com"]}]'
# only for this Keycloak: the address it sends people back to, and the certificate authority of its address
KEYCLOAK_EDITOR_URL=https://localhost:8443
SERVER_CA_CERTS=/etc/flowtinus/ca/root.crt
```

```sh
docker compose -p flowtinus-trial --env-file .env.trial --profile server --profile auth --profile proxy up -d --build
docker compose -p flowtinus-trial --env-file .env.trial exec server bun flowtinus.server/api/setup-code-cli.ts
```

At `/setup`, type the code, a name and an email, and go on with **The company**, as `dev` ([the users](#the-users-of-keycloak)).
From then on anyone of `example.com` who signs in there gets a user, with no workspace until someone adds them to one.

### Hybrid server

A password and several providers. `.env.trial` is the one of the corporate server, without `PASSWORD_SIGN_IN` and with two
providers, each with its own settings:

```sh
OIDC_PROVIDERS='[{"id":"keycloak","name":"The company","issuer":"https://keycloak.localhost:8443/realms/flowtinus","clientId":"flowtinus","clientSecret":"flowtinus-dev-client","provision":true,"provisionDomains":["example.com"]},{"id":"partner","name":"A partner","issuer":"https://keycloak.localhost:8443/realms/partner","clientId":"flowtinus","clientSecret":"flowtinus-dev-partner-client"}]'
```

The commands are the same. Make the first server admin with a password. The sign-in page has the password and both names:
`editor` of the company gets a user at once, while `partner` is refused until they are invited as `partner@partner.example`, and
then finish the invitation through **A partner**.

### Keycloak and the HTTPS proxy

The development of the sign-in itself: the seeded users, the password and Keycloak, which links by email. `proxy/.env.example` has all
of it:

```sh
docker compose --env-file proxy/.env.example --profile server --profile auth --profile proxy up -d --build
```

With a `.env` of your own at the root, add those lines to it instead, and leave `--env-file` out:
`docker compose --profile server --profile auth --profile proxy up -d`. It is then the database of development, seen at another
address: the editor at http://localhost:5180 can change nothing while `EDITOR_URL` is the proxy's.

Sign in at https://localhost:8443 as `dev@example.com` / `flowtinus-dev-admin`, or with **Keycloak** as one of its users.

## The reference proxy

The Compose profile `proxy` is a Caddy (`proxy/Caddyfile`) with a real build of the editor in its image, used with the profile
`server`. It listens on this machine only, at `PROXY_PORT` (8443; when you change it, change it in the addresses too).

| Address                                   | Goes to                                                                                   |
| ----------------------------------------- | ----------------------------------------------------------------------------------------- |
| `https://localhost:8443/api/...`          | the server, without `/api`: the editor, the return of a provider, the streams of events   |
| `https://localhost:8443/api/mcp`          | the MCP                                                                                   |
| `https://localhost:8443/api/wh/...`       | the webhooks of the flows                                                                 |
| `https://localhost:8443/api/git/hook/...` | the webhook of a git provider                                                             |
| `https://localhost:8443/...`              | a file of the editor, or else its page: every route can be opened directly                |
| `https://keycloak.localhost:8443`         | Keycloak (profile `auth`): the same issuer for the browser and for the server's container |

**The certificate** is of a certificate authority Caddy makes for itself, and nothing installs it in your system: the browser warns, once
for each of the two addresses, and you may go on. To have no warning, trust that authority yourself:

```sh
docker compose cp proxy:/ca/root.crt flowtinus-proxy-ca.crt   # with the same -p and --env-file as the up
certutil -user -addstore Root flowtinus-proxy-ca.crt          # Windows
security add-trusted-cert -k ~/Library/Keychains/login.keychain-db flowtinus-proxy-ca.crt   # macOS
```

On Linux, and in Firefox, import it in the browser's settings, as an authority for web sites. Its key stays in the Docker volume `proxy`: whoever
has it can pass for any site to a machine that trusts it, so remove it from the system when you are done. An agent on Node takes
the file in `NODE_EXTRA_CA_CERTS`.

The containers of the server and of the supervisor trust the same authority through `SERVER_CA_CERTS`: a provider whose certificate it cannot
verify is refused.

**The address of who calls** comes from the proxy, which writes `X-Forwarded-For` anew. `TRUSTED_PROXIES` names the proxy's own address in a
network of Compose (`PROXY_ADDRESS`, in `PROXY_SUBNET`), and nothing else: the header is ignored from anywhere else, and so are
`X-Real-IP` and `Forwarded` from everywhere. From your own machine, everyone's address is that of Docker's gateway.

**The server's own port** is another way in, without HTTPS: the profile `server` publishes 5190 on every address of the machine. A
forged address does not pass there either, but tokens and passwords would travel in the clear. `SERVER_PORT=127.0.0.1:5190` leaves it to
this machine.

### On a server of your own

These files are for one machine. For a domain, take from them what you need: in `proxy/Caddyfile` its address in place of
`localhost`, no `tls internal` (Caddy then gets a public certificate), and the ports 80 and 443 published to everyone; never the
Keycloak of development. With another proxy, in front of the server and of the files `bun run build` leaves in `flowtinus.editor/dist`:

- `/api/...` goes to the server without `/api`, and an encoded path as it came;
- a stream of events (`text/event-stream`) is neither buffered nor compressed, and may last for hours: something comes every
  few seconds;
- a connection kept to the server for reuse is dropped in less than 60 seconds, which is when the server closes it;
- the address of who calls is added to `X-Forwarded-For`, or written in its place, and `TRUSTED_PROXIES` has the proxy's;
- an address may hold a secret (the `code` in the return of a provider, the token of a git hook): keep them out of its log;
- an unknown address is answered with `index.html`, except under `/assets/`.

## Keycloak without the proxy

Keycloak runs in the Compose profile `auth`, at http://localhost:8181 (`KEYCLOAK_PORT`), with a realm imported from
`keycloak/flowtinus-realm.json`:

```sh
docker compose --profile auth up -d keycloak
```

### The users of Keycloak

| User         | Password                   |                                          |
| ------------ | -------------------------- | ---------------------------------------- |
| `dev`        | `flowtinus-dev-admin`      | `dev@example.com`                        |
| `editor`     | `flowtinus-dev-editor`     | `editor@example.com`                     |
| `viewer`     | `flowtinus-dev-viewer`     | `viewer@example.com`                     |
| `unverified` | `flowtinus-dev-unverified` | `unverified@example.com`, never verified |

The realm `partner` has one more, `partner` / `flowtinus-dev-partner`, `partner@partner.example`. It is another issuer, for a
server with several providers.

Its console is at the same address (`admin`, `flowtinus-dev-keycloak`). **All of these credentials are public and for
development only**; the port is open only to your machine. The container keeps nothing: made again, it imports the realm
again, with these users and the same `sub` for each, so the links to them still work.

### The server's settings

The server must run outside Docker (`bun run dev`): inside its container, `localhost:8181` is not Keycloak. With everything in
Docker, use the proxy.

**Password only**: nothing to set, as in the [README](../README.md).

**Both**: in `flowtinus.server/.env`, with `SEED_DEV=true`:

```sh
OIDC_PROVIDERS='[{"id":"keycloak","name":"Keycloak","issuer":"http://localhost:8181/realms/flowtinus","clientId":"flowtinus","clientSecret":"flowtinus-dev-client"}]'
```

The seeded users have a password and no identity linked. Sign in as `dev@example.com` and link Keycloak at `/profile`, or add
`"linkByEmail":true` to the provider and continue with Keycloak.

**OIDC only**: the same, and then `PASSWORD_SIGN_IN=false`. To start from an empty database instead, leave `SEED_DEV` out
and set `SECRETS_KEYS` and `EDITOR_URL=http://localhost:5180`; then `bun run setup-code` and open `/setup`.
