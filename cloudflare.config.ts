import { existsSync } from "node:fs";
import { bindings, defineConfig, triggers } from "cf/config";

// Deployment settings come from the environment: the shell, or a git-ignored .env
// (see .env.example). PORTAL_HOST is the production hostname, e.g. iam.example.com;
// unset, the Worker gets no custom domain (local dev, workers.dev).
if (existsSync(".env")) process.loadEnvFile(".env");
const PORTAL_HOST = process.env.PORTAL_HOST?.trim();

const D1_DATABASE_ID = "af4d6ee9-eea1-44e3-ab80-9812e753777e";

export default defineConfig({
  worker: {
    name: "iam-portal",
    compatibilityDate: "2026-12-08",
    compatibilityFlags: ["nodejs_compat"],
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
      // Replace with the real id from `npx cf d1 create iam-portal` before deploying,
      // then re-run `npm run db:migrate:local` (local state is keyed by this id).
      DB: bindings.d1({ name: "iam-portal", id: D1_DATABASE_ID }),
      AUTH0_DOMAIN: bindings.text("stupd.au.auth0.com"),
      AUTH0_AUDIENCE: bindings.text("api://iam-portal"),
      // The portal's own SPA client id (public). Written by `npm run bootstrap`.
      AUTH0_SPA_CLIENT_ID: bindings.text("wUcUG13wxfwkTmNjMbbtBSdPMxEO7pQl"),
      // Connections enabled on sign-in clients created from the portal.
      AUTH0_DEFAULT_CONNECTIONS: bindings.text("google-oauth2"),
      // May claim the administrator role once, while no administrator exists.
      BOOTSTRAP_ADMIN_EMAIL: bindings.text("ngocthieu245@gmail.com"),
      // Management API (M2M) credentials: .dev.vars locally, secrets in production.
      AUTH0_MGMT_CLIENT_ID: bindings.secret(),
      AUTH0_MGMT_CLIENT_SECRET: bindings.secret(),
    },
  },
});
