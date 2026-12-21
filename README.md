# IAM Portal (auth0-portal)

Self-hosted access management for applications that sign in through **Auth0**: users, groups, roles,
permissions and clients, on Cloudflare Workers.

> An independent open-source project, not affiliated with or endorsed by Okta or Auth0. Auth0 is a
> trademark of Okta, Inc.

- **Groups and roles** on top of Auth0 RBAC. Group owners manage their own members; an application's owner
  manages the application, its roles and who gets them.
- **Per-application sign-in gate.** A login action lets people into an app only if they hold its `access` permission.
- **Access lifecycle**: invites by email, end dates on memberships and roles, offboarding, a nightly drift sync.
- **Clients**: several per application (web, single-page, native, machine), each with chosen permissions, and approved access between applications.
- **Access requests**: people, group owners and application owners ask for a role; the owner of the role's application decides.
- **Self-service, switched on in Settings**: members register applications, create groups and request access; new accounts can need approval.
- **Dashboard** of the tenant's machine-token quota and sign-ins.
- **Audit log** of every change, and an **MCP endpoint** so AI assistants can make changes as you.
- **Your branding**: name, logo, login page, and optional public About, Privacy and Terms pages, set on the Settings page (the environment gives the defaults).

TanStack Start (single-page app) + Hono API on Cloudflare Workers, D1 via Drizzle, Biome. MIT licensed.

## Screenshots

Sample data, not a real organization.

**My apps**: what each person can open, and why.

![My apps: the applications a person can open, with their groups and roles](docs/screenshots/my-apps.png)

**Application**: its owner, its roles, and its clients (what signs people in to it and what calls as it).

![An application page with its owner, roles and three clients: a web application, a native app and a machine client](docs/screenshots/application.png)

**Access between applications**: what an application's clients may call, and who may call it.

![An application's clients, their access to other applications, and the access other applications have to it](docs/screenshots/application-access.png)

**Role**: the permissions it bundles, and who holds it.

![A role of an application: its permissions and the groups and users that hold it](docs/screenshots/role.png)

**Group**: members, owners, invites and the roles they get.

![A group with its members, owners, an invite and the roles members get](docs/screenshots/group.png)

**Requests**: people ask an application for a role; its owner approves or denies.

![Access requests waiting for a decision, and the requester's own requests](docs/screenshots/requests.png)

**Dashboard**: machine tokens against the monthly quota, who used them, and sign-ins per day.

![The dashboard with the month's machine tokens, daily charts and the top clients](docs/screenshots/dashboard.png)

**Settings**: who may sign in, what members may do themselves, and the site's name and branding.

![The settings page with approval for new accounts and the site's branding](docs/screenshots/settings.png)

## Deploy in one click

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/thestupd/auth0-portal)

You need a Cloudflare account and an Auth0 tenant (the free plans of both are enough to start).

1. **Press the button.** Cloudflare copies this repository into your GitHub account, creates the Worker,
   its D1 database and KV namespace, builds and deploys it. Later pushes to your copy deploy again.
2. **Open the Worker's URL.** A new deployment shows its setup page (`/setup`).
3. **Give it Auth0 Management access.** In Auth0, create a Machine to Machine application authorized for the
   Management API with the scopes the setup page lists ([also below](#auth0-management-client)). In the
   Cloudflare dashboard, add its id and secret to the Worker as the secrets `AUTH0_MGMT_CLIENT_ID` and
   `AUTH0_MGMT_CLIENT_SECRET` (Workers & Pages > your Worker > Settings > Variables and Secrets).
4. **Connect.** On the setup page enter your Auth0 domain, the claims prefix and the first administrator's
   email, and confirm with the Management client secret. The portal creates its API, role, sign-in clients,
   login action and login page theme in your tenant (what `npm run bootstrap` does).
5. **Sign in** as that administrator and press **Become administrator**. It is offered only once that email is
   verified on the Auth0 account, only while nobody is administrator, and only once per address.

The database migrates itself, and after every later deploy the portal re-applies its Auth0 setup within the
hour (login action, theme). Settings from the setup page live in the `settings` table; the Management
credentials stay Worker secrets. To change the name or logo, set the [branding variables](#configuration) as
build variables of your Worker (Settings > Build) and redeploy. To take new releases, merge them from this
repository into your copy (see [Running your own deployment](#running-your-own-deployment)).

The rest of this README covers the other way to run it: from a checkout, configured through `.env` and CI.

## Model

| Concept        | Lives in                                | Notes                                                                             |
| -------------- | --------------------------------------- | --------------------------------------------------------------------------------- |
| Application    | Auth0 API `api://{key}` (+ its clients) | Has permissions. Every app has `access`, which allows signing in.                 |
| App owner      | D1                                      | One person per application, who manages it, its roles and who gets them.          |
| Permission     | Scope on the application's Auth0 API    | `{resource}:{action}`, e.g. `dashboards:edit`. In access tokens as `permissions`. |
| Role           | Auth0 role (+ its application in D1)    | A named set of permissions: an application's own role, or a combination role.     |
| Group          | D1                                      | Members (some are owners) + roles. Members get the roles.                         |
| User           | Auth0 user                              | Gets roles directly and through groups. Appears after first sign-in.              |
| Client         | Auth0 application (+ client grants)     | Signs people in to an application, or calls as it. An application has several.    |
| Access request | D1                                      | Someone asking for an application's role, for its owner to approve or deny.       |
| Settings       | D1                                      | Self-service switches, approval of new accounts, token lifetime, branding.        |
| Usage counts   | D1                                      | Daily counts from Auth0's logs, for the Dashboard.                                |

After each change the portal **reconciles** affected users in Auth0:
roles = direct ∪ group roles, `app_metadata.groups` = group names, `app_metadata.apps` = apps whose `access` they hold.
The `rbac-claims` login action (`auth0/actions/rbac-claims.js`) then:

- refuses an account that still waits for approval or was deactivated, when the settings require approval
  (**Activation** below)
- blocks sign-in to a client with `client_metadata.app_identifier` unless that app is in `apps`
- adds `<CLAIM_NAMESPACE>groups` (and `<CLAIM_NAMESPACE>roles` in the ID token) claims, and an `email` claim to
  access tokens when the email is verified (an unverified address is never in a token).
  Auth0 restricts the plain names `groups`, `roles` and `permissions`, so the claims carry a prefix you choose.

Sign-in never calls the portal, so a portal outage does not block anyone from signing in.
The portal owns all role assignments: roles granted elsewhere are removed when a user is reconciled.

Portal permissions (on `api://iam-portal`): `users:read|write`, `groups:read|write`, `roles:read|write|assign`,
`applications:read|write`, `audit:read`, `settings:write`. The **IAM Administrator** role holds all of them. Group
owners manage their own group's members without any permission, and never its roles.

**Settings.** The Settings page (`settings:write`) holds what members may do themselves and the site's name and
branding. Both self-service switches are off until someone turns them on:

- _Members can register applications_: anyone signed in with a verified email adds an application and becomes
  its owner (below), up to a number per member (default 5). A few keys that read as the portal or the sign-in
  service itself (`admin`, `auth`, `login`, `sso`, ...) are kept back.
- _Members can create groups_: anyone signed in with a verified email creates a group and becomes its owner, up
  to a number per member (default 10). Owners of such a group also rename and delete it; owners of a group
  made with `groups:write` manage its members only. A group gives nothing until someone who may assign roles
  gives it one, but its name reaches every application in its members' `groups` claim: applications should
  give access through roles and permissions, not group names. Names such as `admins` and `owners` are kept back.

- _Members can request access_: see **Access requests** below.
- _New accounts need approval_: see **Activation** below.

Turning a switch off stops new ones; applications and groups already made stay with their owners. Service
accounts never create either for themselves.

**Activation.** By default anyone who can sign in through the tenant's connections is active at once (what
they can open still depends on their roles). With _New accounts need approval_ on, an account created from that
moment cannot sign in to anything, the portal included, until someone with `users:write` approves it under
Users (filter _Waiting for approval_). Accounts that existed when it was turned on keep working, so the switch
locks nobody out. _Activate these email domains automatically_ lets accounts with a verified email in a listed
domain (say `example.com`) skip the approval: sign-in for your own people, approval for everyone else. An
active account can be deactivated again, which wins over the domain; turning the switch off makes every account
active.

The login action decides at sign-in (`auth0/actions/rbac-claims.js`), since sign-in never calls the portal. The
portal keeps the rules on the action's own Auth0 client (`client_metadata`), where the action reads them (cached
for a minute), and each decision in the user's `app_metadata.activated`. If Auth0 cannot return the rules and
none are cached, sign-in goes on. The action needs its newest code and the `read:clients` scope: both arrive
with the next Auth0 setup (hourly job after a deploy, or `npm run bootstrap`).

**Machine tokens and the Dashboard.** Every token a client gets as itself counts
toward Auth0's monthly machine-token quota (1,000 on the free plan), shared by the whole tenant; once it is used
up Auth0 refuses more until the next month. Tokens for Auth0's own Management API, which the portal and the
login action use, do not count, and neither does anyone signing in. Two settings (_Machine tokens_):

- _Application token lifetime_: how long an access token for an application's API lasts, 7 days unless changed
  (1 to 30). A caller that reuses its token until it runs out then needs about four a month. The price: a
  permission taken from a client or a person keeps working in tokens already issued, for up to that
  long. It applies to every application's API, now and hourly; the portal's own API keeps its 15 minutes.
- _Monthly machine-token quota_: what your plan allows. Auth0 does not report it, so the Dashboard uses this.

The **Dashboard** (`audit:read`) shows the month's machine tokens against the quota and where the month is
heading, who used them, machine tokens and sign-ins per day for 30 days, and the site's totals. Auth0 offers no
usage figure and keeps its logs only briefly (a day on the free plan), so the hourly job reads the logs since it
last looked and keeps its own daily counts (`src/api/usage.ts`). Counting starts with the first run, so the
month it starts in is undercounted, and a Worker that could not run for longer than Auth0 keeps logs misses that
gap. _Count now_ reads the logs at once.

**Access requests.** With the switch on, an application's owner marks which of its roles people can ask for (the
role's page). Anyone signed in then asks under **Requests**, with a reason, for:

- themselves, optionally until an end date;
- a group they own (every member gets the role);
- a client of an application they manage, as itself or for its signed-in users (see **Applications, clients
  and calling each other** below).

The owner of the role's application decides, or whoever could give the role by hand: `roles:assign` for people
and groups, `applications:write` and `roles:assign` for an application. Approving does exactly what giving
the role by hand does, and is in the audit log with the request. The requester can cancel while it waits, and at
most 20 of one person's requests wait at a time. Only application roles can be requested, never the portal's own
permissions or combination roles. There are no notifications: deciders see what waits for them under Requests.

**Application owners.** An application has one owner (a person can own several applications): whoever created
it, until someone with `applications:write` names another on the application page. Without any portal permission
the owner does on their application what `applications:write` does on every one:

- edits it (name, launch URL, sign-in client and its secret) and adds or removes its permissions;
- creates, edits and deletes its roles, and gives them to groups and to people by email (optional end date);
- manages its clients.

Only `applications:write` deletes an application or changes its owner. The portal's own application has no owner.

**Roles.** A role made under an application belongs to it and holds that application's permissions only; it is
deleted with the application. Any other role is a _combination role_: it can mix applications and the portal's own
permissions, is managed with `roles:write` and given with `roles:assign`. Someone with `roles:write` can move a
role into an application (Roles > Edit) once all its permissions are that application's; roles that existed
before this are combination roles until then.

Nobody passes on portal permissions they do not hold (`src/api/grants.ts`): granting a role, adding a permission to
a role, giving a group roles, and adding someone to a group (or extending their end date) are refused when the
role or group gives portal permissions the person doing it lacks. So `roles:write`, `roles:assign`, `groups:write`
and group ownership never add up to administrator; administrators are unaffected. Other applications' permissions
are not limited this way: `roles:assign` can grant any role for them, and an owner the roles of their application.

Group owners cannot change their own membership (for example lift their own end date), cannot give access that
lasts longer than their own, and lose owner rights the moment their own membership ends.

The portal API trusts the permissions in its access tokens, which last 15 minutes (`ACCESS_TOKEN_SECONDS` in
`src/setup/auth0-setup.ts`); the app renews them with refresh tokens. A removed role or a block therefore takes
effect within 15 minutes, and offboarding (which also revokes refresh tokens) at the latest then.

## Security notes

What the design relies on, and what it leaves to you.

- **The portal's API accepts a person's token only from its own clients.** Auth0 gives any client of the
  tenant a token for any of its APIs when a person signs in to that client and it asks for that audience.
  The portal therefore checks the token's `azp` claim: only its own app and its MCP client count
  (`src/api/policy.ts`, `issuedToPortal`). Without that, any application's sign-in client could get a portal
  token of whoever signed in to it.
- **Your applications' APIs should do the same.** A token for `api://<your app>` can be requested by another
  application's sign-in client for a person who signs in to it. An API that only checks the audience and the
  permissions accepts it. Either turn on _Acting for signed-in users needs approval_ in the settings, so Auth0
  refuses such a token unless the application's owner approved it, or check `azp` in the API against the
  clients you expect. Do one of them before members can register applications themselves.
- **An application's owner is trusted with that application**, not with others: they choose its sign-in
  URLs, read its client secret, and give its roles to anyone. Their launch URL appears under _My apps_ for
  everyone they give access. Turn on _Members can register applications_ only where every member may be
  trusted that far.
- **Group names are not secrets or proof.** They reach applications in the `groups` claim, and with
  _Members can create groups_ any member can make one. Applications should decide by roles and permissions.
- **Token lifetime is a trade.** Longer application tokens save machine tokens, and a removed permission, a
  block or an offboarding takes that long to reach tokens already issued. The portal's own tokens last 15
  minutes whatever the setting.
- **Approval of new accounts fails open.** If the login action cannot read the rules from Auth0 and has no
  cached copy, sign-in goes on, so an Auth0 fault cannot lock everyone out. Auto-activated domains trust the
  connection's `email_verified`: list a domain only when every connection that can assert it verifies emails.
- **Nobody passes on portal permissions they do not hold** (`src/api/grants.ts`), and only application roles
  can be requested, so neither roles, groups nor requests are a way to become administrator.

Report a vulnerability as [SECURITY.md](SECURITY.md) says.

The version a deployment runs is at the foot of the sidebar and in `GET /api/config` (`version`), which needs
no sign-in.

## Applications, clients and calling each other

An application is one owner and one API (`api://<key>`: its permissions and roles), with as many **clients**
as it has parts. Its page lists them under **Clients**; the owner adds, edits and deletes them.

| Client type                 | Secret    | Signs people in | Calls as itself |
| --------------------------- | --------- | --------------- | --------------- |
| Web application             | yes       | yes             | yes             |
| Single-page app, native app | no (PKCE) | yes             | no              |
| Machine (a job, script, CI) | yes       | no              | yes             |

- The client made with the application is its **main sign-in client**: it carries the launch URL shown on
  _My apps_ and is edited in the _Sign-in client_ card. Further clients are added under **Clients**.
- **As itself** means with the client id and secret and no one signed in: the client-credentials grant at
  `https://$AUTH0_LOGIN_DOMAIN/oauth/token` with `audience=api://<key>`. The owner picks which of the
  application's permissions each client with a secret holds this way (_Permissions_). They are in the token's
  `scope` and `permissions` claims. Each such token counts toward the monthly machine tokens: keep it until it
  runs out.
- **Secret** shows a client's id and secret, recorded in the audit log, and replaces the secret on request.
- A single-page app's allowed origins are taken from its callback URLs. Callback URLs must be `https`, or
  `http` on this machine, for every type. A sign-in client can change between the three sign-in types (to a
  public type only once it holds no permissions as itself); a machine client stays one.
- An application's owner can make up to 10 clients for it; `applications:write` can make more.
- **Machine clients were called service accounts.** The ones made then are machine clients now, with the same
  client id and secret. The older routes under `/applications/:key/service-accounts` still work.
- **The portal is an application too**, and takes machine clients only: one calls `/api` with its portal
  permissions, e.g. a CI job that adds people to groups (the audit log records it as `<name> (service
  account)`). It can only be given portal permissions its maker holds, and showing or replacing its secret
  needs them too.

**Calling another application.** A client asks under **Requests**, naming one of the other application's
requestable roles; that application's owner approves:

- _As itself_ (a client with a secret): it gets the role's permissions of that moment on that API.
- _For its signed-in users_ (a sign-in client): by itself Auth0 gives any client a token for any application's
  API for whoever is signed in to it, holding what that person may do there. With the setting _Acting for
  signed-in users needs approval_ on, Auth0 refuses unless the other application's owner approved a request;
  the token then holds no more than was approved and no more than the person holds.

The application's page lists what its clients may call under _Access to other applications_, and who may call
it under _Access from other applications_, where its owner removes it.

How it is kept in Auth0 (`src/api/clients.ts`, `src/api/api-access.ts`):

- A sign-in client carries `client_metadata.app_identifier = <key>`, which the login action gates sign-in on;
  a machine client is a `non_interactive` client with `client_metadata.service_account_for = <key>`. Auth0 is
  their only record.
- Each permission to call is a client grant on the API being called: `subject_type` `client` for a client as
  itself, `user` for its signed-in users.
- The setting changes each application API's access policy for people to `require_client_grant`
  ([Auth0: API access policies](https://auth0.com/docs/get-started/apis/api-access-policies-for-applications)),
  after giving every sign-in client a user grant on its own application's API with all its permissions, so its
  own sign-in is not narrowed. Saving applies it at once and the hourly job keeps it so. If Auth0 refuses (a
  plan without the feature), the setting is put back. The portal's own API is left out: it checks the client
  itself.
- With the setting on, a client made outside the portal that asks for a portal application's API for its users
  is refused until it holds a grant.
- Managing clients, deciding these requests and removing access need the application's owner, or
  `applications:write` and `roles:assign`.
- Deleting an application deletes its clients; deleting a permission removes it from every client grant.
- The Management client needs `create|read|update|delete:clients`, `update:client_keys` and
  `create|read|update|delete:client_grants`.

## Access lifecycle

- **Invites.** Adding an email Auth0 doesn't know yet creates an invite (`invites` table). It becomes a
  membership when that person first opens the portal with a verified email, or when the hourly job finds
  exactly one verified Auth0 account for the email. Note the login action blocks gated apps until then,
  so invited people should open the portal first (the denial message says so).
- **End dates.** Group memberships and direct roles can have `expires_at`. Expired rows grant nothing
  immediately (every reconcile ignores them) and the hourly job deletes them and syncs Auth0.
- **Offboarding.** `POST /api/users/:id/offboard` removes every membership, direct role, application ownership and invite,
  syncs Auth0, blocks the account and revokes its sessions and refresh tokens. Access tokens it already holds
  stop working when they expire: within 15 minutes for the portal, and for an application within the
  _Application token lifetime_ of the settings (7 days unless changed). It refuses to offboard yourself or the
  last administrator.
- **Deactivating.** With approval of new accounts on, deactivating an account refuses its next sign-in and
  revokes its sessions and refresh tokens; its groups and roles stay for when it is activated again.
- **Drift sync.** Nightly (`40 2 * * *` UTC) and from the Audit page, the portal plans every user it or
  Auth0 associates with access and fixes differences (roles edited in the Auth0 dashboard, half-failed
  syncs). A safety check (`src/api/policy.ts`) refuses to apply when the portal database is empty, and
  asks for confirmation when more than 25% of users (minimum 3) would lose access.
- **Sign-in activity.** User and application pages read Auth0's logs on demand.

Cron triggers are declared in `cloudflare.config.ts` and must match `HOURLY_CRON` / `DAILY_CRON` in
`src/api/jobs.ts`. They don't fire under `npm run dev`.

**Emergency access.** If the portal's data is lost, the safety check stops the nightly sync from stripping
Auth0 roles. Each address can claim the administrator role only once (the audit entry `bootstrap.claim-admin`
records it), so a former administrator whose address is still configured cannot take it back. To regain admin
while nobody holds the role, set the Worker variable `BOOTSTRAP_ADMIN_EMAIL` to another address you control
(verified in Auth0), redeploy, sign in as it and press **Become administrator**. The Auth0 dashboard remains the
last resort.

## Layout

```
cloudflare.config.ts     Worker config (bindings, vars, secrets); values come from .env / env vars
src/server.ts            /api/* -> Hono, rest -> TanStack Start
src/api/                 Hono API: auth (JWT), Auth0 Management client, reconcile, routes
src/api/policy.ts        The rules, free of I/O and unit tested: who may do what, what counts, what is valid
src/api/grants.ts        Application owners, and nobody passing on portal permissions they lack
src/api/portal-settings.ts  The Settings page's values; activation.ts and usage.ts act on them
src/api/clients.ts       An application's clients: sign-in and machine clients, their secrets and permissions
src/api/api-access.ts    One application calling another: client grants, and the setting that demands them
src/api/usage.ts         Token lifetime, and the daily counts behind the Dashboard
src/api/routes/requests.ts  Access requests
src/mcp/                 The MCP endpoint (remote.ts) and its tools (tools.ts)
src/db/schema.ts         Drizzle schema -> drizzle/ migrations
src/routes/              Pages (TanStack Router file routes)
src/shared/branding.ts   Name, logo and organization (Settings page; the environment gives the defaults)
src/legal/pages.ts       Public About, Privacy and Terms pages
src/setup/               First-run setup page, self-applied migrations, Auth0 setup shared with bootstrap
auth0/actions/           Login action, deployed by bootstrap
scripts/bootstrap.mjs    Auth0 setup (idempotent)
```

## Configuration

Nothing deployment-specific is in the code. Settings come from environment variables: a git-ignored
`.env` locally (copy `.env.example`, which explains each one), GitHub repo variables in CI. A deployment
made with the button sets the Auth0 ones on its setup page instead; an environment variable with a value
always wins over the setup page's.

| Variable                    | Required  | Notes                                                                                       |
| --------------------------- | --------- | ------------------------------------------------------------------------------------------- |
| `AUTH0_DOMAIN`              | yes*      | Auth0 tenant domain; Management API                                                         |
| `AUTH0_LOGIN_DOMAIN`        | no        | Auth0 custom domain for sign-in and token issuer; default AUTH0_DOMAIN                      |
| `AUTH0_SPA_CLIENT_ID`       | yes*      | written to `.env` by `npm run bootstrap`                                                    |
| `D1_DATABASE_ID`            | to deploy | existing D1 database; empty: one named `D1_DATABASE_NAME` (default `iam-portal`) is created |
| `PORTAL_HOST`               | to deploy | production hostname; custom domain and Auth0 sign-in address                                |
| `BOOTSTRAP_ADMIN_EMAIL`     | no        | may claim the administrator role once; written by `bootstrap --admin`                       |
| `AUTH0_AUDIENCE`            | no        | default `api://iam-portal`                                                                  |
| `AUTH0_DEFAULT_CONNECTIONS` | no        | default `google-oauth2`                                                                     |
| `AUTH0_LINK_CONNECTIONS`    | no        | connections accounts are linked between at sign-in; default `AUTH0_DEFAULT_CONNECTIONS`     |
| `AUTH0_MCP_CLIENT_ID`       | for MCP   | remote MCP sign-in client; written by `npm run bootstrap`; empty: off                       |
| `OAUTH_KV_ID`               | to deploy | KV namespace for MCP OAuth state; empty: one is created                                     |
| `CLAIM_NAMESPACE`           | yes*      | prefix of the groups/roles/permissions claims, e.g. `https://example.com/`                  |
| `WORKER_NAME`               | no        | Cloudflare Worker name; default `iam-portal`                                                |
| `APP_NAME`                  | no        | name in the app, tab title, MCP consent page, Auth0 clients; default `IAM Portal`           |
| `APP_LOGO_URL`              | no        | logo and favicon; default `/logo.svg`                                                       |
| `LOGIN_LOGO_URL`            | no        | Auth0 login page logo; default `https://$PORTAL_HOST/logo.svg`                              |
| `TENANT_LOGO_URL`           | no        | Auth0 tenant branding logo; default `LOGIN_LOGO_URL`                                        |
| `ORG_NAME`                  | no        | turns on the public pages (below); who runs the deployment                                  |
| `SSO_NAME`                  | no        | sign-in service name on the public pages; default `$ORG_NAME SSO`                           |
| `SUPPORT_EMAIL`             | no        | contact on the public pages                                                                 |
| `LEGAL_UPDATED`             | no        | "Last updated" date on Privacy and Terms                                                    |

\* Not needed for a deployment made with the button: its setup page provides them. `npm run deploy` and CI
still require `D1_DATABASE_ID` and `OAUTH_KV_ID`, so an existing deployment never gets a new, empty database
because a variable went missing.

The site's name and branding (`APP_NAME` to `LEGAL_UPDATED` above) are set on the portal's **Settings** page and
stored in the database; no build or deploy is needed. The variables are only the defaults a build starts with: a
field left empty on the page uses them (`src/shared/branding.ts`). A new name or login logo also goes to Auth0
(client names, login page): the Worker applies it right away when it knows the claims prefix (setup page or
`CLAIM_NAMESPACE`), and otherwise `npm run bootstrap` does, which reads the variables, so keep `APP_NAME` there in
step. Renaming renames the Auth0 clients in place; the "IAM Administrator" role keeps its name. Changing
`CLAIM_NAMESPACE` changes the claim names every app reads, so update those apps at the same time.

Secrets are separate: `AUTH0_MGMT_CLIENT_ID` / `AUTH0_MGMT_CLIENT_SECRET` in `.dev.vars` locally and as
Worker secrets in production.

### Auth0 Management client

The portal and `npm run bootstrap` call the Auth0 Management API with a Machine to Machine application you
create once (Applications > Create > Machine to Machine, authorized for the Auth0 Management API). Grant it:

- **Portal (Worker):** `read:users update:users read:users_app_metadata update:users_app_metadata`,
  `read:roles create:roles update:roles delete:roles read:role_members create:role_members delete:role_members`,
  `read:resource_servers create:resource_servers update:resource_servers delete:resource_servers`,
  `read:clients create:clients update:clients delete:clients read:client_keys update:client_keys`,
  `read:client_grants create:client_grants update:client_grants delete:client_grants`,
  `read:connections update:connections read:logs read:logs_users delete:sessions delete:refresh_tokens`
- **Bootstrap, in addition:** `read:actions create:actions update:actions read:triggers update:triggers`,
  `read:branding update:branding`

Put its id and secret in `.dev.vars` (`.dev.vars.example`) for local use and bootstrap, as Worker secrets in
production, and as GitHub secrets for the CI bootstrap step.

## Local development

```sh
npm install
cp .env.example .env                    # set AUTH0_DOMAIN, D1_DATABASE_ID, OAUTH_KV_ID, CLAIM_NAMESPACE
cp .dev.vars.example .dev.vars          # Management M2M credentials
npm run bootstrap -- --admin you@example.com   # Auth0 API, admin role, SPA client, login action
npm run dev                              # open http://iam.localhost:3000 (plain localhost always shows an Auth0 consent screen)
```

The Worker applies the database migrations itself on its first request (`src/setup/migrate.ts`, recorded in
`d1_migrations` like `cf d1 migrations apply`). Sign in, then press **Become administrator** on the home page
(only offered to `BOOTSTRAP_ADMIN_EMAIL`, and only while no administrator exists).

## Account linking

One person keeps one account even with several sign-in methods (Google, password, ...):

- **Automatic, at sign-in** (`auth0/actions/rbac-claims.js`): when an account with a verified email signs in
  and exactly one other account has the same verified email, they are linked, if both come from a connection
  in `AUTH0_LINK_CONNECTIONS` (default: `AUTH0_DEFAULT_CONNECTIONS`). List only connections that verify email
  addresses themselves: linking trusts their `email_verified`, and an enterprise or custom connection that sets
  it loosely would let its accounts take over others. The older account stays;
  the other becomes one of its sign-in methods, and the sign-in continues as the older account. Runs once
  per account (`app_metadata.link_checked`); never on unverified emails; a blocked older account denies the
  sign-in; a failure never blocks a sign-in. The action uses its own client, "<APP_NAME> login action"
  (read/update users, read roles), created by `npm run bootstrap`.
- **By an administrator** (user page, "Account and sign-in methods"): lists other accounts with the same
  email and links one in, moving its groups and direct roles (longer end date wins). Both accounts must have
  verified the email: otherwise whoever signed up with the address would get this account. Linked methods can
  be unlinked; the unlinked account starts empty.
- **Clean-up**: the nightly sync moves groups and roles of accounts the login action linked away
  (audit `user.link.adopt`).

Adding a member by email only matches accounts with a verified email; otherwise the invite waits.

## Login page look

The Auth0 login page uses a theme in `auth0/branding/theme.json` that follows shadcn/ui's zinc palette:
Geist font, 6px controls, a 12px bordered card with no heavy shadow. `npm run bootstrap` applies it, with
`LOGIN_LOGO_URL` as the logo (default: the portal's `/logo.svg`). The font (`public/fonts/geist.woff2`, OFL) and the
logo are served by the portal with CORS (`public/_headers`), so they appear once `PORTAL_HOST` is set and deployed.
Edit `theme.json` for other colors. Rebuilding the screens with real shadcn components needs Auth0's Advanced Customizations (paid plan).

## Public pages

With an organization name set (Settings page, or `ORG_NAME`), the Worker serves `/about`, `/privacy` and `/terms` without sign-in, filled in from the
branding settings (`src/legal/pages.ts`, styled by `public/legal.css`). Identity providers such as Google ask for
these links on their OAuth consent screen. The text describes how this software handles data (Auth0 for sign-in,
Cloudflare for hosting); it is a starting point, not legal advice. Have it reviewed, and edit `src/legal/pages.ts`
if your deployment differs (other providers, regions or retention).

## Remote MCP (quick changes from Claude)

The Worker serves an MCP endpoint at `https://$PORTAL_HOST/mcp` (Streamable HTTP). MCP clients act as
you through the portal's own API, so your portal permissions apply and every change is in the audit
log under your name.

- Connect: Claude Code `claude mcp add --transport http iam-portal https://<PORTAL_HOST>/mcp`, then
  `/mcp` to sign in; claude.ai: Settings > Connectors > Add custom connector with the same URL.
- Sign-in: the Worker is the OAuth server MCP clients see (discovery, dynamic registration, client
  metadata documents; `@cloudflare/workers-oauth-provider`, state in the `OAUTH_KV` namespace). It
  shows a consent page naming the client and where access goes, then sends you to Auth0 with the
  "<APP_NAME> MCP" client. MCP tokens never outlive the Auth0 token they carry (15 minutes) and refresh for 30 days.
- Tools, by what they are for. Users can be named by email; groups, roles and clients by name.
  - People: `whoami`, `find_users`, `get_user`, `grant_roles`, `revoke_roles`, `set_blocked`, `offboard_user`,
    `sync_user`.
  - Groups: `list_groups`, `get_group`, `create_group`, `add_group_member`, `update_group_member`,
    `remove_group_member`, `cancel_invite`, `set_group_roles`.
  - Roles: `list_roles`, `give_role`, `take_role`.
  - Applications and clients: `list_applications`, `set_application_owner`, `list_clients`, `add_client`,
    `set_client_permissions`, `delete_client`, `application_access`, `remove_application_access`.
  - Access requests: `list_requestable_roles`, `list_requests`, `request_access` (for yourself, a group you own,
    or a client of your application, as itself or for its signed-in users), `decide_request`, `cancel_request`.
  - The rest: `audit_log`, `run_sync`, and `api_request` for any route without a tool of its own (`/api/settings`,
    `/api/dashboard`, `/api/users/:id/activation`, editing a client). A client's secret has no tool on purpose:
    read it in the portal, not into a conversation.
- For example: "ask for the Billing Reader role on billing for shop's shop-worker client, because of the nightly
  export" is one `request_access` call; billing's owner then sees it with `list_requests` and answers with
  `decide_request`.
- Code: `src/mcp/remote.ts` (OAuth, consent page, endpoint), `src/mcp/tools.ts` (tools).
  Locally it works at `http://localhost:3000/mcp` under `npm run dev`.

## Deploy

`npm run deploy` refuses to run unless `AUTH0_DOMAIN`, `AUTH0_SPA_CLIENT_ID`, `CLAIM_NAMESPACE`,
`D1_DATABASE_ID`, `OAUTH_KV_ID` and `PORTAL_HOST` are set (deploying without `PORTAL_HOST` would detach the custom domain).

```sh
npx cf login
npx cf d1 create --name iam-portal       # D1_DATABASE_ID in .env
npm run db:migrate:remote
npm run bootstrap                        # adds https://$PORTAL_HOST to the SPA client
npm run deploy                           # first time: npm run build && npx cf deploy --prebuilt --secrets-file .dev.vars
```

### CI/CD

`.github/workflows/ci.yml` checks every push and PR (Biome, build, tsc, tests); without deployment variables
(forks) the build uses placeholders. On `main`, in a repository with the `PORTAL_HOST` variable, a passing
build applies D1 migrations, deploys, smoke-tests `https://$PORTAL_HOST/api/config`, then runs
`npm run bootstrap` so Auth0 changes in the repo (login action, theme, clients) go live on merge. Without
`PORTAL_HOST` the deploy job is skipped.

For a deployment repo, protect `main`: changes through a pull request, the `check` job required,
squash merges, no force-pushes or deletion. Merging then deploys.

```sh
git switch -c my-change && git commit -am "..." && git push -u origin my-change
gh pr create --fill && gh pr merge --squash --auto   # merges (and deploys) once check passes
```
GitHub settings: secret `CLOUDFLARE_API_TOKEN` (Workers Scripts, D1, Workers Routes, DNS, Zone read
on the portal's zone); variables `CLOUDFLARE_ACCOUNT_ID` plus the settings in the table above. After
`npm run bootstrap` changes `.env`, update the matching variables (`gh variable set NAME -b value`). The Auth0 Management
credentials are also GitHub secrets (`AUTH0_MGMT_CLIENT_ID`, `AUTH0_MGMT_CLIENT_SECRET`), used only by the
bootstrap step; the Worker keeps its own copy, which deploys leave untouched. Rotate both together.

## Releases

Versions follow [Semantic Versioning](https://semver.org) and are cut by
[release-please](https://github.com/googleapis/release-please) (`.github/workflows/release.yml`):

1. Merge pull requests titled as [Conventional Commits](https://www.conventionalcommits.org): `feat: ...`
   (minor), `fix: ...` (patch), `feat!: ...` or a `BREAKING CHANGE:` footer (major). Other types (`docs`,
   `chore`, `refactor`, `test`, `ci`) are not released on their own.
2. release-please keeps a release PR open that bumps `package.json` and `CHANGELOG.md`.
3. Merging the release PR tags `vX.Y.Z` and publishes a GitHub release with the changelog.

A deployment that follows `main` (above) is not affected by releases; to run a fixed version, deploy from its
tag. A deployment built from `stable` gets each release ([below](#building-from-this-repository-with-workers-builds)).
The release workflow takes two optional secrets, described in `.github/workflows/release.yml`: `RELEASE_TOKEN`,
so the release PR runs its checks, and `CLOUDFLARE_DEPLOY_HOOK`, to start the Workers Build of each release.
Releases are cut only in the upstream repository (`thestupd/auth0-portal`); in a copy used for a deployment the
release workflow does nothing.

### Running your own deployment

Keep a private copy for your deployment (its repo variables, secrets and Actions logs stay private), and take
upstream releases into it:

```sh
git remote add upstream https://github.com/thestupd/auth0-portal.git
git fetch upstream --tags
git switch -c upgrade-v0.2.0 && git merge v0.2.0     # then open a PR; merging it deploys
```

Read the release notes' upgrade notes before merging: new settings, Auth0 scopes or migrations.

### Building from this repository with Workers Builds

If you control a repository with this code (this one, or your own copy), Cloudflare can build and deploy it
without GitHub Actions: Worker > Settings > Build > Connect, then

- **Branch:** `stable`. The release workflow moves it to each new release, so only releases deploy. Whatever
  reaches that branch runs with your Auth0 Management credentials: in your own copy, protect it with a ruleset
  that blocks force pushes and deletion (in an organization, also let only GitHub Actions update it), keep write
  access to the few people you trust with that, and protect `v*` tags from being moved, as the upstream repository does.
- **Build command:** `npx cf build`. **Deploy command:** `npx cf deploy --prebuilt`.
- **Build variables:** your settings from the [configuration table](#configuration) (`D1_DATABASE_ID`,
  `OAUTH_KV_ID`, `PORTAL_HOST`, `AUTH0_*`, `CLAIM_NAMESPACE`, branding). The Management credentials stay Worker
  secrets, which deploys keep.

- **Deploy hook:** Workers Builds does not build when GitHub Actions moves `stable`. Create a deploy hook for
  `stable` (Settings > Build > Deploy Hooks) and save its URL as the repository secret `CLOUDFLARE_DEPLOY_HOOK`;
  the release workflow calls it after each release.

There is no bootstrap step: with `CLAIM_NAMESPACE` set, the Worker applies migrations on its first request and
re-applies its Auth0 setup within the hour after each deploy. Build logs stay in your Cloudflare account.
Before 1.0.0, minor versions may contain breaking changes; the changelog calls them out.

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems
privately as described in [SECURITY.md](SECURITY.md).

## Tests

`npm test` runs the tests (Vitest, plain Node, `vitest.config.ts`). `npm run check` runs Biome,
TypeScript and the tests; CI runs the same on every push (`.github/workflows/ci.yml`).

- The rules are unit tested where they live: `src/api/policy.test.ts`, `src/api/reconcile.test.ts`,
  `src/setup/plan.test.ts`.
- `src/api/clients.flow.test.ts` runs the API end to end: real routes, authorization, token check and database
  (the migrations, in SQLite through `node:sqlite`, so Node 22.16 or later), against an in-memory stand-in for
  Auth0's Management API. It shows the portal asks Auth0 for the right things; it cannot show what Auth0 does
  with them.
- `src/mcp/tools.test.ts` checks which API calls each MCP tool makes.

## Scripts

`npm run check` (Biome fix + types) · `lint` · `format` · `typecheck` · `db:generate` (after editing the schema)

## License

[MIT](LICENSE)
