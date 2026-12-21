#!/usr/bin/env node
// Auth0 setup for the IAM portal from your machine or CI (idempotent, re-runnable). A deployment made
// with the "Deploy to Cloudflare" button does the same from its setup page instead.
//
//   node scripts/bootstrap.mjs [--url https://iam.example.com] [--admin you@example.com]
//
// --url defaults to https://$PORTAL_HOST (from the shell or .env), if set.
//
// The Auth0 side is src/setup/auth0-setup.ts, shared with the Worker: the portal API and its
// permissions, the "IAM Administrator" role, the sign-in and MCP clients, the rbac-claims login action
// and the login page theme. This script adds what only makes sense locally:
//   - writes AUTH0_SPA_CLIENT_ID and AUTH0_MCP_CLIENT_ID (and, with --admin, BOOTSTRAP_ADMIN_EMAIL) to .env
//   - writes .dev.vars with the Management credentials, if missing
//
// Management credentials: AUTH0_MGMT_CLIENT_ID / AUTH0_MGMT_CLIENT_SECRET, else .dev.vars,
// else ../auth0-permissions/management-credentials.json (a sibling checkout holding them, if you keep one).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { claimNamespaceProblem, mgmtClient, setupAuth0 } from "../src/setup/auth0-setup.ts";
import { PORTAL_PERMISSIONS } from "../src/shared/permissions.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));
const PORTAL_HOST = process.env.PORTAL_HOST?.trim();
const URL_ARG = (arg("url") ?? (PORTAL_HOST ? `https://${PORTAL_HOST}` : undefined))?.replace(/\/$/, "");
const ADMIN = arg("admin");

// Settings live in .env (git-ignored); this script updates the keys it owns there.
const envPath = join(root, ".env");
let envText = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
const setEnv = (name, value) => {
  const line = `${name}=${value}`;
  const re = new RegExp(`^${name}=.*$`, "m");
  envText = re.test(envText) ? envText.replace(re, line) : `${envText.replace(/\n?$/, "\n")}${line}\n`;
  process.env[name] = value;
};
const DOMAIN = process.env.AUTH0_DOMAIN?.trim();
if (!DOMAIN) {
  console.error("AUTH0_DOMAIN is not set: add it to .env (see .env.example) or the shell.");
  process.exit(1);
}
// Prefix of the groups/roles/permissions claims the login action adds. Apps that read those claims
// are configured with it, so it is never guessed: changing it breaks them until they are updated.
const CLAIM_NAMESPACE = process.env.CLAIM_NAMESPACE?.trim() ?? "";
const problem = CLAIM_NAMESPACE ? claimNamespaceProblem(CLAIM_NAMESPACE) : "is not set";
if (problem) {
  console.error(`CLAIM_NAMESPACE ${problem}. Add it to .env (see .env.example).`);
  process.exit(1);
}
const ADMIN_ROLE = "IAM Administrator";

function credentials() {
  if (process.env.AUTH0_MGMT_CLIENT_ID)
    return { id: process.env.AUTH0_MGMT_CLIENT_ID, secret: process.env.AUTH0_MGMT_CLIENT_SECRET };
  const devVars = join(root, ".dev.vars");
  if (existsSync(devVars)) {
    const v = Object.fromEntries(
      readFileSync(devVars, "utf8")
        .split("\n")
        .filter((l) => l.includes("="))
        .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
    );
    if (v.AUTH0_MGMT_CLIENT_ID) return { id: v.AUTH0_MGMT_CLIENT_ID, secret: v.AUTH0_MGMT_CLIENT_SECRET };
  }
  const file = join(root, "..", "auth0-permissions", "management-credentials.json");
  const j = JSON.parse(readFileSync(file, "utf8"));
  return { id: j.client_id, secret: j.client_secret };
}

const creds = credentials();
const list = (value, fallback) =>
  (value?.trim() || fallback)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const CONNECTIONS = list(process.env.AUTH0_DEFAULT_CONNECTIONS, "google-oauth2");
const result = await setupAuth0(await mgmtClient(DOMAIN, creds.id, creds.secret), {
  domain: DOMAIN,
  audience: process.env.AUTH0_AUDIENCE?.trim() || "api://iam-portal",
  appName: process.env.APP_NAME?.trim() || "IAM Portal",
  claimNamespace: CLAIM_NAMESPACE,
  adminRole: ADMIN_ROLE,
  permissions: PORTAL_PERMISSIONS,
  origins: ["http://localhost:3000", "http://iam.localhost:3000", ...(URL_ARG ? [URL_ARG] : [])],
  portalUrl: URL_ARG ?? "",
  connections: CONNECTIONS,
  // Accounts are linked automatically only between these (see auth0/actions/rbac-claims.js).
  linkConnections: list(process.env.AUTH0_LINK_CONNECTIONS, CONNECTIONS.join(",")),
  loginLogoUrl: process.env.LOGIN_LOGO_URL?.trim(),
  tenantLogoUrl: process.env.TENANT_LOGO_URL?.trim(),
  actionCode: readFileSync(join(root, "auth0", "actions", "rbac-claims.js"), "utf8"),
  theme: JSON.parse(readFileSync(join(root, "auth0", "branding", "theme.json"), "utf8")),
  log: console.log,
});

setEnv("AUTH0_SPA_CLIENT_ID", result.spaClientId);
if (!process.env.CI) setEnv("AUTH0_MCP_CLIENT_ID", result.mcpClientId);
if (ADMIN) setEnv("BOOTSTRAP_ADMIN_EMAIL", ADMIN.toLowerCase());
writeFileSync(envPath, envText.trimStart(), { mode: 0o600 });
console.log("6. Wrote client ids to .env (copy to CI variables if they changed)");

const devVars = join(root, ".dev.vars");
// Local convenience only: never write credentials to disk on a CI runner.
if (!existsSync(devVars) && !process.env.CI) {
  writeFileSync(devVars, `AUTH0_MGMT_CLIENT_ID=${creds.id}\nAUTH0_MGMT_CLIENT_SECRET=${creds.secret}\n`, {
    mode: 0o600,
  });
  console.log("7. Wrote .dev.vars (Management credentials, git-ignored)");
}

if (ADMIN) console.log(`${ADMIN} can claim "${ADMIN_ROLE}" from the portal's home page after signing in.`);
console.log("\nDone.");
