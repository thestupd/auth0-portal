import { existsSync } from "node:fs";
import { bindings, defineConfig, triggers } from "cf/config";

// Deployment settings come from the environment: the shell (CI: repo variables), or a
// git-ignored .env locally. See .env.example for what each one means. None is required: a deployment
// made with the "Deploy to Cloudflare" button has none, gets its D1 database and KV namespace created
// on first deploy, and is connected to Auth0 on its /setup page (src/setup/).
if (existsSync(".env")) process.loadEnvFile(".env");
function env(name: string, fallback = ""): string {
  return process.env[name]?.trim() || fallback;
}
/** An existing resource's id, or undefined so that cf creates the resource on first deploy. */
const id = (name: string) => env(name) || undefined;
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
      // Without D1_DATABASE_ID, a database named iam-portal is created on first deploy. The Worker
      // applies ./drizzle migrations itself on first use (src/setup/migrate.ts).
      DB: bindings.d1({ name: env("D1_DATABASE_NAME", "iam-portal"), id: id("D1_DATABASE_ID") }),
      // Empty values below are filled in from the setup page's settings (src/setup/runtime.ts).
      // Tenant domain (*.auth0.com): Management API and M2M tokens. Custom domains don't serve it.
      AUTH0_DOMAIN: bindings.text(env("AUTH0_DOMAIN")),
      // Where users sign in and the issuer of their tokens: the Auth0 custom domain, if any
      // (empty: AUTH0_DOMAIN).
      AUTH0_LOGIN_DOMAIN: bindings.text(env("AUTH0_LOGIN_DOMAIN")),
      AUTH0_AUDIENCE: bindings.text(env("AUTH0_AUDIENCE", "api://iam-portal")),
      // The portal's own SPA client id (public). Written to .env by `npm run bootstrap`.
      AUTH0_SPA_CLIENT_ID: bindings.text(env("AUTH0_SPA_CLIENT_ID")),
      // Connections enabled on sign-in clients created from the portal.
      AUTH0_DEFAULT_CONNECTIONS: bindings.text(env("AUTH0_DEFAULT_CONNECTIONS", "google-oauth2")),
      // Connections the login action links accounts between (same verified email). Empty: the above.
      AUTH0_LINK_CONNECTIONS: bindings.text(env("AUTH0_LINK_CONNECTIONS")),
      // With both set, the Worker re-applies its Auth0 setup after each deploy (src/setup/runtime.ts), so a
      // deployment built by Workers Builds needs no `npm run bootstrap` step. Empty: setup page values.
      CLAIM_NAMESPACE: bindings.text(env("CLAIM_NAMESPACE")),
      PORTAL_URL: bindings.text(PORTAL_HOST ? `https://${PORTAL_HOST}` : ""),
      // May claim the administrator role once, while no administrator exists. Empty: nobody.
      BOOTSTRAP_ADMIN_EMAIL: bindings.text(env("BOOTSTRAP_ADMIN_EMAIL", "").toLowerCase()),
      // Remote MCP (/mcp): the "IAM Portal MCP" Auth0 client (public, written to .env by bootstrap)
      // and the KV namespace holding OAuth clients, grants and tokens. Empty client id: no /mcp.
      AUTH0_MCP_CLIENT_ID: bindings.text(env("AUTH0_MCP_CLIENT_ID", "")),
      OAUTH_KV: bindings.kv({ id: id("OAUTH_KV_ID") }),
      // Management API (M2M) credentials: .dev.vars locally, Worker secrets in production (CLI, or the
      // dashboard as the setup page explains). Deploys keep them.
      AUTH0_MGMT_CLIENT_ID: bindings.secret(),
      AUTH0_MGMT_CLIENT_SECRET: bindings.secret(),
    },
  },
});
