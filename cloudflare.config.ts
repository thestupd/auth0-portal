import { existsSync } from "node:fs";
import { bindings, defineConfig, triggers } from "cf/config";

// Deployment settings come from the environment: the shell (CI: repo variables), or a
// git-ignored .env locally. See .env.example for what each one means.
if (existsSync(".env")) process.loadEnvFile(".env");
function env(name: string, fallback?: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (value === undefined) throw new Error(`${name} is not set: add it to .env (see .env.example) or the shell`);
  return value;
}
const PORTAL_HOST = env("PORTAL_HOST", "");

export default defineConfig({
  worker: {
    // Change only before the first deploy: a new name deploys a second Worker.
    name: env("WORKER_NAME", "iam-portal"),
    compatibilityDate: "2026-12-08",
    // global_fetch_strictly_public: MCP client metadata documents are fetched from the internet only.
    compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    // /api/* -> Hono, everything else -> TanStack Start (see src/server.ts).
    entrypoint: "./src/server.ts",
    observability: { enabled: true },
    domains: PORTAL_HOST ? [PORTAL_HOST] : [],
    // Keep in step with HOURLY_CRON / DAILY_CRON in src/api/jobs.ts.
    triggers: [
      triggers.scheduled({ schedule: "17 * * * *" }), // expire access, apply invites
      triggers.scheduled({ schedule: "40 2 * * *" }), // + full drift sync (UTC)
    ],
    env: {
      // Local D1 state is keyed by this id too: re-run `npm run db:migrate:local` after changing it.
      DB: bindings.d1({ name: "iam-portal", id: env("D1_DATABASE_ID") }),
      // Tenant domain (*.auth0.com): Management API and M2M tokens. Custom domains don't serve it.
      AUTH0_DOMAIN: bindings.text(env("AUTH0_DOMAIN")),
      // Where users sign in and the issuer of their tokens: the Auth0 custom domain, if any.
      AUTH0_LOGIN_DOMAIN: bindings.text(env("AUTH0_LOGIN_DOMAIN", "") || env("AUTH0_DOMAIN")),
      AUTH0_AUDIENCE: bindings.text(env("AUTH0_AUDIENCE", "api://iam-portal")),
      // The portal's own SPA client id (public). Written to .env by `npm run bootstrap`.
      AUTH0_SPA_CLIENT_ID: bindings.text(env("AUTH0_SPA_CLIENT_ID")),
      // Connections enabled on sign-in clients created from the portal.
      AUTH0_DEFAULT_CONNECTIONS: bindings.text(env("AUTH0_DEFAULT_CONNECTIONS", "google-oauth2")),
      // May claim the administrator role once, while no administrator exists. Empty: nobody.
      BOOTSTRAP_ADMIN_EMAIL: bindings.text(env("BOOTSTRAP_ADMIN_EMAIL", "").toLowerCase()),
      // Remote MCP (/mcp): the "IAM Portal MCP" Auth0 client (public, written to .env by bootstrap)
      // and the KV namespace holding OAuth clients, grants and tokens. Empty client id: no /mcp.
      AUTH0_MCP_CLIENT_ID: bindings.text(env("AUTH0_MCP_CLIENT_ID", "")),
      OAUTH_KV: bindings.kv({ id: env("OAUTH_KV_ID") }),
      // Management API (M2M) credentials: .dev.vars locally, secrets in production.
      AUTH0_MGMT_CLIENT_ID: bindings.secret(),
      AUTH0_MGMT_CLIENT_SECRET: bindings.secret(),
    },
  },
});
