# IAM Portal

Manage **users, groups, roles and permissions** for applications that sign in through Auth0.

TanStack Start (single-page app) + Hono API on Cloudflare Workers, D1 via Drizzle, Biome.

## Model

| Concept     | Lives in                                         | Notes                                                                             |
| ----------- | ------------------------------------------------ | --------------------------------------------------------------------------------- |
| Application | Auth0 API `api://{key}` (+ optional OIDC client) | Has permissions. Every app has `access`, which allows signing in.                 |
| Permission  | Scope on the application's Auth0 API             | `{resource}:{action}`, e.g. `dashboards:edit`. In access tokens as `permissions`. |
| Role        | Auth0 role                                       | A named set of permissions from any applications.                                 |
| Group       | D1                                               | Members (some are owners) + roles. Members get the roles.                         |
| User        | Auth0 user                                       | Gets roles directly and through groups. Appears after first sign-in.              |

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
cloudflare.config.ts     Worker config (bindings, vars, secrets)
src/server.ts            /api/* -> Hono, rest -> TanStack Start
src/api/                 Hono API: auth (JWT), Auth0 Management client, reconcile, routes
src/db/schema.ts         Drizzle schema -> drizzle/ migrations
src/routes/              Pages (TanStack Router file routes)
auth0/actions/           Login action, deployed by bootstrap
scripts/bootstrap.mjs    Auth0 setup (idempotent)
```

## Local development

```sh
npm install
cp .dev.vars.example .dev.vars          # Management M2M credentials
npm run bootstrap -- --admin you@example.com   # Auth0 API, admin role, SPA client, login action
npm run db:migrate:local
npm run dev                              # open http://iam.localhost:3000 (plain localhost always shows an Auth0 consent screen)
```

Sign in, then press **Become administrator** on the home page (only offered to `BOOTSTRAP_ADMIN_EMAIL`, and only while
no administrator exists).

## Deploy

The production hostname is not in the code: set `PORTAL_HOST` in `.env` (copy `.env.example`)
or in the shell. `cloudflare.config.ts` attaches it as the Worker's custom domain, `npm run bootstrap`
adds `https://$PORTAL_HOST` to the sign-in client, and `npm run deploy` refuses to run without it
(deploying without it would detach the domain).

```sh
npx cf login
cp .env.example .env                     # set PORTAL_HOST=iam.example.com
npx cf d1 create --name iam-portal       # put the id in cloudflare.config.ts (D1_DATABASE_ID)
npm run db:migrate:remote
npm run bootstrap                        # adds https://$PORTAL_HOST to the SPA client
npm run deploy                           # first time: npm run build && npx cf deploy --prebuilt --secrets-file .dev.vars
```

### CI/CD

`.github/workflows/ci.yml` checks every push and PR (Biome, build, tsc, tests). On `main`, a passing
build applies D1 migrations, deploys, and smoke-tests `https://$PORTAL_HOST/api/config`.

`main` is protected (ruleset "Protect main"): changes go through a pull request, the `check` job
must pass, PRs are squash-merged, and force-pushes and deletion are blocked. Merging deploys.

```sh
git switch -c my-change && git commit -am "..." && git push -u origin my-change
gh pr create --fill && gh pr merge --squash --auto   # merges (and deploys) once check passes
```
GitHub settings: secret `CLOUDFLARE_API_TOKEN` (Workers Scripts, D1, Workers Routes, DNS, Zone read
on the portal's zone); variables `CLOUDFLARE_ACCOUNT_ID` and `PORTAL_HOST`. The Auth0 Management
credentials are not in GitHub: they stay on the Worker, and deploys keep them.

## Tests

`npm test` runs the unit tests (Vitest, plain Node, `vitest.config.ts`). `npm run check` runs Biome,
TypeScript and the tests; CI runs the same on every push (`.github/workflows/ci.yml`).

## Scripts

`npm run check` (Biome fix + types) · `lint` · `format` · `typecheck` · `db:generate` (after editing the schema)
