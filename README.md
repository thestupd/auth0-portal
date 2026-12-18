# IAM Portal

Manage **users, groups, roles and permissions** for applications that sign in through Auth0.

TanStack Start (single-page app) + Hono API on Cloudflare Workers, D1 via Drizzle, Biome.

## Model

| Concept         | Lives in                                         | Notes                                                                             |
| --------------- | ------------------------------------------------ | --------------------------------------------------------------------------------- |
| Application     | Auth0 API `api://{key}` (+ optional OIDC client) | Has permissions. Every app has `access`, which allows signing in.                 |
| Permission      | Scope on the application's Auth0 API             | `{resource}:{action}`, e.g. `dashboards:edit`. In access tokens as `permissions`. |
| Role            | Auth0 role                                       | A named set of permissions from any applications.                                 |
| Group           | D1                                               | Members (some are owners) + roles. Members get the roles.                         |
| User            | Auth0 user                                       | Gets roles directly and through groups. Appears after first sign-in.              |
| Service account | Auth0 machine client + client grant              | Calls one application's API with the client-credentials grant. See below.         |

After each change the portal **reconciles** affected users in Auth0:
roles = direct ∪ group roles, `app_metadata.groups` = group names, `app_metadata.apps` = apps whose `access` they hold.
The `rbac-claims` login action (`auth0/actions/rbac-claims.js`) then:

- blocks sign-in to a client with `client_metadata.app_identifier` unless that app is in `apps`
- adds `groups` (and `roles` in the ID token) and `email` (access token) claims

Sign-in never calls the portal, so a portal outage does not block anyone from signing in.
The portal owns all role assignments: roles granted elsewhere are removed when a user is reconciled.

Portal permissions (on `api://iam-portal`): `users:read|write`, `groups:read|write`, `roles:read|write|assign`,
`applications:read|write`, `audit:read`. The **IAM Administrator** role holds all of them. Group owners manage their own
group's members without any permission; granting roles needs `roles:assign`.

## Service accounts

For scripts, CI and services that call an application's API without a person. Each application page has a
**Service accounts** card: create one, pick which of the application's permissions it gets, copy its secret (shown
once), rotate the secret, or delete it.

- In Auth0 a service account is a `non_interactive` client (client-credentials grant only) tagged
  `client_metadata.service_account_for = <app key>`, with one client grant on `api://<key>` holding its permissions.
  Auth0 is its only record: it is in no group, holds no role, and the login action and the nightly sync never touch it.
- It gets a token from `https://$AUTH0_LOGIN_DOMAIN/oauth/token` with `grant_type=client_credentials` and
  `audience=api://<key>`. Its permissions are in the token's `scope` claim (and `permissions`, as for people).
- **The portal is an application too.** A service account of `iam-portal` calls `/api` with its portal permissions,
  e.g. a CI job that adds people to groups. The audit log records it as `<name> (service account)`.
- Creating, editing and rotating need `applications:write` **and** `roles:assign` (giving an account permissions is
  like granting a role). A portal service account can only be given portal permissions its creator holds, and rotating
  its secret needs them too. Deleting needs `applications:write`.
- Deleting an application deletes its service accounts; deleting a permission removes it from every client grant.
- The Management client needs `create|read|update|delete:clients`, `update:client_keys` and
  `create|read|update|delete:client_grants`.
- Auth0 plans limit machine-to-machine tokens per month: cache tokens until they expire rather than asking per call.

## Access lifecycle

- **Invites.** Adding an email Auth0 doesn't know yet creates an invite (`invites` table). It becomes a
  membership when that person first opens the portal with a verified email, or when the hourly job finds
  exactly one verified Auth0 account for the email. Note the login action blocks gated apps until then,
  so invited people should open the portal first (the denial message says so).
- **End dates.** Group memberships and direct roles can have `expires_at`. Expired rows grant nothing
  immediately (every reconcile ignores them) and the hourly job deletes them and syncs Auth0.
- **Offboarding.** `POST /api/users/:id/offboard` removes every membership, direct role and invite,
  syncs Auth0, blocks the account and revokes its sessions and refresh tokens. It refuses to offboard
  yourself or the last administrator.
- **Drift sync.** Nightly (`40 2 * * *` UTC) and from the Audit page, the portal plans every user it or
  Auth0 associates with access and fixes differences (roles edited in the Auth0 dashboard, half-failed
  syncs). A safety check (`src/api/policy.ts`) refuses to apply when the portal database is empty, and
  asks for confirmation when more than 25% of users (minimum 3) would lose access.
- **Sign-in activity.** User and application pages read Auth0's logs on demand.

Cron triggers are declared in `cloudflare.config.ts` and must match `HOURLY_CRON` / `DAILY_CRON` in
`src/api/jobs.ts`. They don't fire under `npm run dev`.

**Emergency access.** If the portal's data is lost, the safety check stops the nightly sync from stripping
Auth0 roles. To regain admin, `BOOTSTRAP_ADMIN_EMAIL` can claim the administrator role again as long as
nobody holds it; the Auth0 dashboard remains the last resort.

## Layout

```
cloudflare.config.ts     Worker config (bindings, vars, secrets); values come from .env / env vars
src/server.ts            /api/* -> Hono, rest -> TanStack Start
src/api/                 Hono API: auth (JWT), Auth0 Management client, reconcile, routes
src/db/schema.ts         Drizzle schema -> drizzle/ migrations
src/routes/              Pages (TanStack Router file routes)
auth0/actions/           Login action, deployed by bootstrap
scripts/bootstrap.mjs    Auth0 setup (idempotent)
```

## Configuration

Nothing deployment-specific is in the code. Settings come from environment variables: a git-ignored
`.env` locally (copy `.env.example`, which explains each one), GitHub repo variables in CI.

| Variable                    | Required  | Notes                                                                  |
| --------------------------- | --------- | ---------------------------------------------------------------------- |
| `AUTH0_DOMAIN`              | yes       | Auth0 tenant domain; Management API                                    |
| `AUTH0_LOGIN_DOMAIN`        | no        | Auth0 custom domain for sign-in and token issuer; default AUTH0_DOMAIN |
| `AUTH0_SPA_CLIENT_ID`       | yes       | written to `.env` by `npm run bootstrap`                               |
| `D1_DATABASE_ID`            | yes       | from `npx cf d1 create --name iam-portal`                              |
| `PORTAL_HOST`               | to deploy | production hostname; custom domain and Auth0 sign-in address           |
| `BOOTSTRAP_ADMIN_EMAIL`     | no        | may claim the administrator role once; written by `bootstrap --admin`  |
| `AUTH0_AUDIENCE`            | no        | default `api://iam-portal`                                             |
| `AUTH0_DEFAULT_CONNECTIONS` | no        | default `google-oauth2`                                                |
| `AUTH0_MCP_CLIENT_ID`       | for MCP   | remote MCP sign-in client; written by `npm run bootstrap`; empty: off  |
| `OAUTH_KV_ID`               | yes       | KV namespace for MCP OAuth state (`npx cf kv namespaces create`)       |

Secrets are separate: `AUTH0_MGMT_CLIENT_ID` / `AUTH0_MGMT_CLIENT_SECRET` in `.dev.vars` locally and as
Worker secrets in production.

## Local development

```sh
npm install
cp .env.example .env                    # set AUTH0_DOMAIN and D1_DATABASE_ID
cp .dev.vars.example .dev.vars          # Management M2M credentials
npm run bootstrap -- --admin you@example.com   # Auth0 API, admin role, SPA client, login action
npm run db:migrate:local
npm run dev                              # open http://iam.localhost:3000 (plain localhost always shows an Auth0 consent screen)
```

Sign in, then press **Become administrator** on the home page (only offered to `BOOTSTRAP_ADMIN_EMAIL`, and only while
no administrator exists).

## Account linking

One person keeps one account even with several sign-in methods (Google, password, ...):

- **Automatic, at sign-in** (`auth0/actions/rbac-claims.js`): when an account with a verified email signs in
  and exactly one other account has the same verified email, they are linked. The older account stays;
  the other becomes one of its sign-in methods, and the sign-in continues as the older account. Runs once
  per account (`app_metadata.link_checked`); never on unverified emails; a blocked older account denies the
  sign-in; a failure never blocks a sign-in. The action uses its own client, "IAM Portal login action"
  (read/update users, read roles), created by `npm run bootstrap`.
- **By an administrator** (user page, "Account and sign-in methods"): lists other accounts with the same
  email and links one in, moving its groups and direct roles (longer end date wins). Linked methods can
  be unlinked; the unlinked account starts empty.
- **Clean-up**: the nightly sync moves groups and roles of accounts the login action linked away
  (audit `user.link.adopt`).

Adding a member by email only matches accounts with a verified email; otherwise the invite waits.

## Login page look

The Auth0 login page uses a theme in `auth0/branding/theme.json` that follows shadcn/ui's zinc palette:
Geist font, 6px controls, a 12px bordered card with no heavy shadow, and the stupd "s." logo (R2: files.stupd.dev/branding/sso-logo.svg).
`npm run bootstrap` applies it. The font (`public/fonts/geist.woff2`, OFL) is
served by the portal with CORS (`public/_headers`), so it appears once `PORTAL_HOST` is set and deployed.
The login logo is served from R2 (`stupd-files` bucket, `branding/sso-logo.svg`; `sso-logo.png` for tenant branding).
Rebuilding the screens with real shadcn components needs Auth0's Advanced Customizations (paid plan).

## Remote MCP (quick changes from Claude)

The Worker serves an MCP endpoint at `https://$PORTAL_HOST/mcp` (Streamable HTTP). MCP clients act as
you through the portal's own API, so your portal permissions apply and every change is in the audit
log under your name.

- Connect: Claude Code `claude mcp add --transport http iam-portal https://<PORTAL_HOST>/mcp`, then
  `/mcp` to sign in; claude.ai: Settings > Connectors > Add custom connector with the same URL.
- Sign-in: the Worker is the OAuth server MCP clients see (discovery, dynamic registration, client
  metadata documents; `@cloudflare/workers-oauth-provider`, state in the `OAUTH_KV` namespace). It
  shows a consent page naming the client and where access goes, then sends you to Auth0 with the
  "IAM Portal MCP" client. MCP tokens last an hour and refresh for 30 days.
- Tools: `whoami`, `find_users`, `get_user`, `grant_roles`, `revoke_roles`, `set_blocked`,
  `offboard_user`, `sync_user`, `list_groups`, `get_group`, `create_group`, `add_group_member`,
  `update_group_member`, `remove_group_member`, `cancel_invite`, `set_group_roles`, `list_roles`,
  `list_applications`, `audit_log`, `run_sync`, and `api_request` for any other route. Users can be
  named by email, groups and roles by name.
- Code: `src/mcp/remote.ts` (OAuth, consent page, endpoint), `src/mcp/tools.ts` (tools).
  Locally it works at `http://localhost:3000/mcp` under `npm run dev`.

## Deploy

`npm run deploy` refuses to run unless `AUTH0_DOMAIN`, `AUTH0_SPA_CLIENT_ID`, `D1_DATABASE_ID` and
`PORTAL_HOST` are set (deploying without `PORTAL_HOST` would detach the custom domain).

```sh
npx cf login
npx cf d1 create --name iam-portal       # D1_DATABASE_ID in .env
npm run db:migrate:remote
npm run bootstrap                        # adds https://$PORTAL_HOST to the SPA client
npm run deploy                           # first time: npm run build && npx cf deploy --prebuilt --secrets-file .dev.vars
```

### CI/CD

`.github/workflows/ci.yml` checks every push and PR (Biome, build, tsc, tests). On `main`, a passing
build applies D1 migrations, deploys, smoke-tests `https://$PORTAL_HOST/api/config`, then runs
`npm run bootstrap` so Auth0 changes in the repo (login action, theme, clients) go live on merge.

`main` is protected (ruleset "Protect main"): changes go through a pull request, the `check` job
must pass, PRs are squash-merged, and force-pushes and deletion are blocked. Merging deploys.

```sh
git switch -c my-change && git commit -am "..." && git push -u origin my-change
gh pr create --fill && gh pr merge --squash --auto   # merges (and deploys) once check passes
```
GitHub settings: secret `CLOUDFLARE_API_TOKEN` (Workers Scripts, D1, Workers Routes, DNS, Zone read
on the portal's zone); variables `CLOUDFLARE_ACCOUNT_ID` plus the settings in the table above. After
`npm run bootstrap` changes `.env`, update the matching variables (`gh variable set NAME -b value`). The Auth0 Management
credentials are also GitHub secrets (`AUTH0_MGMT_CLIENT_ID`, `AUTH0_MGMT_CLIENT_SECRET`), used only by the
bootstrap step; the Worker keeps its own copy, which deploys leave untouched. Rotate both together.

## Tests

`npm test` runs the unit tests (Vitest, plain Node, `vitest.config.ts`). `npm run check` runs Biome,
TypeScript and the tests; CI runs the same on every push (`.github/workflows/ci.yml`).

## Scripts

`npm run check` (Biome fix + types) · `lint` · `format` · `typecheck` · `db:generate` (after editing the schema)
