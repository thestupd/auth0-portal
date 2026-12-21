/**
 * First-run setup inside the Worker, for deployments made with the "Deploy to Cloudflare" button
 * (no .env, no CI variables, no `npm run bootstrap`).
 *
 * - Every request first gets the database migrated (migrate.ts) and the settings in effect merged
 *   into `env`: environment variables win, then what the setup page stored in D1 (`settings`).
 * - Until the portal is set up, /api/config says so and the app sends people to /setup, where the
 *   deployer confirms they hold the Auth0 Management secret (a Worker secret only the account can
 *   set) and enters the tenant, the claims prefix and the first administrator. The Worker then does
 *   what `npm run bootstrap` does (auth0-setup.ts) and stores the client ids.
 * - After each deploy, the hourly job applies the Auth0 setup again once (new login action code,
 *   theme), whenever a claims prefix is known: from the setup page, or CLAIM_NAMESPACE in the build
 *   environment (a deployment built by Workers Builds from the environment).
 */
import actionCode from "../../auth0/actions/rbac-claims.js?raw";
import theme from "../../auth0/branding/theme.json";
import { ADMIN_ROLE } from "../api/routes/roles";
import { applyStoredBranding, branding } from "../shared/branding";
import { PORTAL_PERMISSIONS } from "../shared/permissions";
import { mgmtClient, setupAuth0 } from "./auth0-setup";
import { ensureMigrated } from "./migrate";
import { effectiveSettings, SETTING_KEYS, type SettingKey, setupGaps } from "./plan";

declare const __BUILD_ID__: string;
const BUILD_ID = typeof __BUILD_ID__ !== "undefined" ? __BUILD_ID__ : "dev";

let cache: { at: number; rows: Record<string, string> } | null = null;
const CACHE_MS = 30_000;

/** Every row of the settings table, cached briefly; the branding in effect follows it. */
async function settingRows(db: D1Database) {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const all = (await db.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>()).results;
  const rows = Object.fromEntries(all.map((r) => [r.key, r.value]));
  cache = { at: Date.now(), rows };
  applyStoredBranding(rows);
  return rows;
}

async function storedSettings(db: D1Database): Promise<Partial<Record<SettingKey, string>>> {
  const rows = await settingRows(db);
  return Object.fromEntries(SETTING_KEYS.filter((k) => k in rows).map((k) => [k, rows[k]]));
}

/** After the Settings page changed the table: read it again now, not when the cache runs out. */
export async function settingsChanged(db: D1Database) {
  cache = null;
  await settingRows(db);
}

async function store(db: D1Database, values: Partial<Record<SettingKey, string>>) {
  await db.batch(
    Object.entries(values).map(([k, v]) =>
      db
        .prepare(
          "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = current_timestamp",
        )
        .bind(k, v ?? ""),
    ),
  );
  cache = null;
}

/** `env` with the database migrated and the settings in effect filled in. */
export async function liveEnv(env: Env): Promise<Env> {
  await ensureMigrated(env.DB);
  const s = effectiveSettings(env as unknown as Record<string, unknown>, await storedSettings(env.DB));
  return {
    ...env,
    AUTH0_DOMAIN: s.AUTH0_DOMAIN,
    AUTH0_LOGIN_DOMAIN: s.AUTH0_LOGIN_DOMAIN,
    AUTH0_SPA_CLIENT_ID: s.AUTH0_SPA_CLIENT_ID,
    AUTH0_MCP_CLIENT_ID: s.AUTH0_MCP_CLIENT_ID,
    BOOTSTRAP_ADMIN_EMAIL: s.BOOTSTRAP_ADMIN_EMAIL.toLowerCase(),
  };
}

/** What the portal still needs before anyone can sign in: Worker secrets, then the Auth0 setup. */
export async function gapsOf(env: Env) {
  return setupGaps(
    env as unknown as Record<string, unknown>,
    effectiveSettings(env as unknown as Record<string, unknown>, await storedSettings(env.DB)),
  );
}

export type SetupRequest = {
  domain: string;
  loginDomain: string;
  claimNamespace: string;
  adminEmail: string;
  portalUrl: string;
};

/** Runs the Auth0 setup with the Worker's Management credentials and stores the result. */
export async function runSetup(env: Env, req: SetupRequest, log: (m: string) => void) {
  const mgmt = await mgmtClient(req.domain, env.AUTH0_MGMT_CLIENT_ID, env.AUTH0_MGMT_CLIENT_SECRET);
  const result = await setupAuth0(mgmt, setupInput(env, req.domain, req.claimNamespace, req.portalUrl, log));
  await store(env.DB, {
    AUTH0_DOMAIN: req.domain,
    AUTH0_LOGIN_DOMAIN: req.loginDomain,
    CLAIM_NAMESPACE: req.claimNamespace,
    BOOTSTRAP_ADMIN_EMAIL: req.adminEmail.toLowerCase(),
    PORTAL_URL: req.portalUrl,
    AUTH0_SPA_CLIENT_ID: result.spaClientId,
    AUTH0_MCP_CLIENT_ID: result.mcpClientId,
    SETUP_VERSION: fingerprint(env, req.domain, req.claimNamespace, req.portalUrl),
  });
  return result;
}

/**
 * After a deploy (new build) applies the Auth0 setup once more, so the login action and theme follow
 * the code. Needs a claims prefix (setup page, or CLAIM_NAMESPACE at build): it is never guessed, since
 * apps read their claims by it. Deployments without one keep running `npm run bootstrap` themselves.
 */
export async function reapplyIfStale(env: Env) {
  const stored = await storedSettings(env.DB);
  const s = effectiveSettings(env as unknown as Record<string, unknown>, stored);
  if (!s.CLAIM_NAMESPACE || !s.AUTH0_DOMAIN || !env.AUTH0_MGMT_CLIENT_ID) return;
  const want = fingerprint(env, s.AUTH0_DOMAIN, s.CLAIM_NAMESPACE, s.PORTAL_URL);
  if (stored.SETUP_VERSION === want) return;
  const mgmt = await mgmtClient(s.AUTH0_DOMAIN, env.AUTH0_MGMT_CLIENT_ID, env.AUTH0_MGMT_CLIENT_SECRET);
  const result = await setupAuth0(mgmt, setupInput(env, s.AUTH0_DOMAIN, s.CLAIM_NAMESPACE, s.PORTAL_URL, console.log));
  await store(env.DB, {
    AUTH0_SPA_CLIENT_ID: result.spaClientId,
    AUTH0_MCP_CLIENT_ID: result.mcpClientId,
    SETUP_VERSION: want,
  });
  console.log(`Auth0 setup re-applied for build ${BUILD_ID}`);
}

/** What the applied Auth0 setup depends on: a change to any of it applies the setup again. */
const fingerprint = (env: Env, domain: string, ns: string, portalUrl: string) =>
  [
    BUILD_ID,
    domain,
    ns,
    portalUrl,
    connectionsOf(env).join(","),
    linkConnectionsOf(env).join(","),
    // The names of the Auth0 clients and the logos of the login page come from the branding.
    branding().appName,
    branding().loginLogoUrl,
    branding().tenantLogoUrl,
  ].join("|");

const list = (value: string | undefined, fallback: string) =>
  (value?.trim() || fallback)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const connectionsOf = (env: Env) => list(env.AUTH0_DEFAULT_CONNECTIONS, "google-oauth2");
/** Connections the login action may link accounts between: AUTH0_LINK_CONNECTIONS, else the sign-in ones. */
const linkConnectionsOf = (env: Env) => list(env.AUTH0_LINK_CONNECTIONS, connectionsOf(env).join(","));

function setupInput(env: Env, domain: string, claimNamespace: string, portalUrl: string, log: (m: string) => void) {
  return {
    domain,
    audience: env.AUTH0_AUDIENCE || "api://iam-portal",
    appName: branding().appName,
    claimNamespace,
    adminRole: ADMIN_ROLE,
    permissions: PORTAL_PERMISSIONS,
    origins: portalUrl ? [portalUrl] : [],
    portalUrl,
    connections: connectionsOf(env),
    linkConnections: linkConnectionsOf(env),
    loginLogoUrl: branding().loginLogoUrl,
    tenantLogoUrl: branding().tenantLogoUrl,
    actionCode,
    theme,
    log,
  };
}
