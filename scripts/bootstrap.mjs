#!/usr/bin/env node
// One-time (and re-runnable) Auth0 setup for the IAM portal.
//
//   node scripts/bootstrap.mjs [--url https://iam.example.com] [--admin you@example.com]
//
// --url defaults to https://$PORTAL_HOST (from the shell or .env), if set.
//
// Ensures, idempotently:
//   1. the portal API `api://iam-portal` with the portal permissions
//   2. the "IAM Administrator" role holding all of them
//   3. the portal's SPA sign-in client (localhost:3000 + --url), Google enabled;
//      its id is written to .env (AUTH0_SPA_CLIENT_ID)
//   4. the `rbac-claims` post-login action (auth0/actions/rbac-claims.js), deployed and bound, with
//      its own client ("<APP_NAME> login action": read/update users, read roles) for account linking
//   5. the Universal Login theme (auth0/branding/theme.json: shadcn zinc look, Geist, the portal
//      logo) and tenant branding colors; the font is served from https://$PORTAL_HOST, the logo is
//      LOGIN_LOGO_URL (default: the portal's /logo.svg)
//   5b. .dev.vars with the Management credentials, if missing
//   6. with --admin: writes BOOTSTRAP_ADMIN_EMAIL to .env, so that person can claim the admin
//      role once from the portal's home page (only while no administrator exists)
//
// Management credentials: AUTH0_MGMT_CLIENT_ID / AUTH0_MGMT_CLIENT_SECRET, else .dev.vars,
// else ../auth0-permissions/management-credentials.json (a sibling checkout holding them, if you keep one).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
const AUDIENCE = process.env.AUTH0_AUDIENCE?.trim() || "api://iam-portal";
// Branding (see .env.example). The admin role keeps its name: the portal finds it by name.
const APP_NAME = process.env.APP_NAME?.trim() || "IAM Portal";
// Prefix of the groups/roles/permissions claims the login action adds. Apps that read those claims
// are configured with it, so it is never guessed: changing it breaks them until they are updated.
const CLAIM_NAMESPACE = process.env.CLAIM_NAMESPACE?.trim();
if (!CLAIM_NAMESPACE || !/^\S+\/$/.test(CLAIM_NAMESPACE) || /auth0\.com|webtask\.(io|run)/.test(CLAIM_NAMESPACE)) {
  console.error(
    "CLAIM_NAMESPACE is not set or invalid: a prefix ending in /, e.g. https://example.com/, not on an Auth0 domain. Add it to .env (see .env.example).",
  );
  process.exit(1);
}
const ADMIN_ROLE = "IAM Administrator";
const PORTAL_PERMISSIONS = [
  ["users:read", "View users and their access"],
  ["users:write", "Block and unblock users"],
  ["groups:read", "View all groups"],
  ["groups:write", "Create, edit and delete groups and manage any group's members"],
  ["roles:read", "View roles"],
  ["roles:write", "Create, edit and delete roles"],
  ["roles:assign", "Grant roles to users and groups"],
  ["applications:read", "View applications and their permissions"],
  ["applications:write", "Create, edit and delete applications and their permissions"],
  ["audit:read", "View the audit log"],
];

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
const tokenRes = await fetch(`https://${DOMAIN}/oauth/token`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    grant_type: "client_credentials",
    client_id: creds.id,
    client_secret: creds.secret,
    audience: `https://${DOMAIN}/api/v2/`,
  }),
});
const { access_token, error_description } = await tokenRes.json();
if (!access_token) throw new Error(`Management token: ${error_description}`);

async function api(method, path, body) {
  const res = await fetch(`https://${DOMAIN}/api/v2/${path}`, {
    method,
    headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
async function all(path, key) {
  const out = [];
  for (let page = 0; ; page++) {
    const r = await api("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}&include_totals=true`);
    out.push(...r[key]);
    if (r[key].length < 100) return out;
  }
}
const log = (m) => console.log(`  ${m}`);

// 1. portal API
console.log("1. Portal API");
const scopes = [
  { value: "access", description: `Sign in to ${APP_NAME}` },
  ...PORTAL_PERMISSIONS.map(([value, description]) => ({ value, description })),
];
let rs = (await all("resource-servers", "resource_servers")).find((s) => s.identifier === AUDIENCE);
if (!rs) {
  rs = await api("POST", "resource-servers", {
    name: APP_NAME,
    identifier: AUDIENCE,
    signing_alg: "RS256",
    enforce_policies: true,
    token_dialect: "access_token_authz",
    skip_consent_for_verifiable_first_party_clients: true,
    allow_offline_access: true, // refresh tokens for the remote MCP sign-in
    scopes,
  });
  log(`created ${AUDIENCE}`);
} else {
  const merged = [...(rs.scopes ?? [])];
  for (const s of scopes) if (!merged.some((m) => m.value === s.value)) merged.push(s);
  await api("PATCH", `resource-servers/${rs.id}`, {
    scopes: merged,
    enforce_policies: true,
    token_dialect: "access_token_authz",
    skip_consent_for_verifiable_first_party_clients: true,
    allow_offline_access: true, // refresh tokens for the remote MCP sign-in
  });
  log(`ok ${AUDIENCE}`);
}

// 2. admin role
console.log("2. Admin role");
let role = (await all("roles", "roles")).find((r) => r.name === ADMIN_ROLE);
if (!role) {
  role = await api("POST", "roles", { name: ADMIN_ROLE, description: "Full control of the IAM portal" });
  log(`created ${ADMIN_ROLE}`);
} else log(`ok ${ADMIN_ROLE}`);
await api("POST", `roles/${role.id}/permissions`, {
  permissions: PORTAL_PERMISSIONS.map(([permission_name]) => ({
    resource_server_identifier: AUDIENCE,
    permission_name,
  })),
});

// 3. SPA client
console.log("3. Portal sign-in client");
const origins = ["http://localhost:3000", "http://iam.localhost:3000", ...(URL_ARG ? [URL_ARG] : [])];
const clients = await all("clients?fields=client_id,name,client_metadata,callbacks&include_fields=true", "clients");
let spa = clients.find((c) => c.client_metadata?.iam_portal === "spa");
const spaBody = {
  name: APP_NAME,
  app_type: "spa",
  callbacks: [...new Set([...(spa?.callbacks ?? []), ...origins])],
  allowed_logout_urls: [...new Set([...(spa?.callbacks ?? []), ...origins])],
  web_origins: [...new Set([...(spa?.callbacks ?? []), ...origins])],
  grant_types: ["authorization_code", "refresh_token"],
  token_endpoint_auth_method: "none",
  oidc_conformant: true,
  jwt_configuration: { alg: "RS256", lifetime_in_seconds: 36000 },
  refresh_token: {
    rotation_type: "rotating",
    expiration_type: "expiring",
    token_lifetime: 2592000,
    idle_token_lifetime: 1296000,
    infinite_token_lifetime: false,
    infinite_idle_token_lifetime: false,
    leeway: 0,
  },
  client_metadata: { iam_portal: "spa" },
};
if (!spa) {
  spa = await api("POST", "clients", spaBody);
  log(`created client ${spa.client_id}`);
} else {
  await api("PATCH", `clients/${spa.client_id}`, spaBody);
  log(`ok client ${spa.client_id} (origins: ${spaBody.callbacks.join(", ")})`);
}
// Sign-in connections for the portal's own clients: AUTH0_DEFAULT_CONNECTIONS, as for apps made in the portal.
const connectionNames = (process.env.AUTH0_DEFAULT_CONNECTIONS?.trim() || "google-oauth2")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const signInConnections = (await all("connections?fields=id,name&include_fields=true", "connections")).filter((c) =>
  connectionNames.includes(c.name),
);
const enableConnections = async (clientId) => {
  for (const c of signInConnections)
    await api("PATCH", `connections/${c.id}/clients`, [{ client_id: clientId, status: true }]);
};
await enableConnections(spa.client_id);
setEnv("AUTH0_SPA_CLIENT_ID", spa.client_id);
if (ADMIN) setEnv("BOOTSTRAP_ADMIN_EMAIL", ADMIN.toLowerCase());
writeFileSync(envPath, envText.trimStart(), { mode: 0o600 });
log(
  `wrote AUTH0_SPA_CLIENT_ID${ADMIN ? " and BOOTSTRAP_ADMIN_EMAIL" : ""} to .env (copy to CI variables if they changed)`,
);

// 3b. MCP client: the remote MCP endpoint (/mcp) signs people in through it (auth code + PKCE).
console.log("3b. MCP sign-in client");
let mcp = clients.find((c) => c.client_metadata?.iam_portal === "mcp");
const mcpCallbacks = origins.map((o) => `${o}/oauth/callback`);
const mcpBody = {
  name: `${APP_NAME} MCP`,
  description: "Remote MCP endpoint (/mcp): MCP clients act as you through the portal API.",
  app_type: "native",
  callbacks: mcpCallbacks,
  allowed_logout_urls: [],
  grant_types: ["authorization_code", "refresh_token"],
  token_endpoint_auth_method: "none",
  oidc_conformant: true,
  jwt_configuration: { alg: "RS256", lifetime_in_seconds: 36000 },
  refresh_token: spaBody.refresh_token,
  client_metadata: { iam_portal: "mcp" },
};
if (!mcp) {
  mcp = await api("POST", "clients", mcpBody);
  log(`created client ${mcp.client_id}`);
} else {
  await api("PATCH", `clients/${mcp.client_id}`, mcpBody);
  log(`ok client ${mcp.client_id} (callbacks: ${mcpCallbacks.join(", ")})`);
}
await enableConnections(mcp.client_id);
if (!process.env.CI) {
  setEnv("AUTH0_MCP_CLIENT_ID", mcp.client_id);
  writeFileSync(envPath, envText.trimStart(), { mode: 0o600 });
  log("wrote AUTH0_MCP_CLIENT_ID to .env (copy to CI variables if it changed)");
}

// 4. login action
console.log("4. Login action rbac-claims");
// The action links accounts that share a verified email; it gets its own narrowly scoped client.
const ACTION_SCOPES = ["read:users", "update:users", "read:roles"];
const mgmtAudience = `https://${DOMAIN}/api/v2/`;
let actionClient = (await all("clients?fields=client_id,name,client_metadata&include_fields=true", "clients")).find(
  (c) => c.client_metadata?.iam_portal === "action",
);
if (!actionClient) {
  actionClient = await api("POST", "clients", {
    name: `${APP_NAME} login action`,
    description: "Used by the rbac-claims login action to link accounts that share a verified email.",
    app_type: "non_interactive",
    grant_types: ["client_credentials"],
    token_endpoint_auth_method: "client_secret_post",
    client_metadata: { iam_portal: "action" },
  });
  log(`created client ${actionClient.client_id} (login action)`);
}
const actionGrant = (await all(`client-grants?client_id=${actionClient.client_id}`, "client_grants")).find(
  (g) => g.audience === mgmtAudience,
);
if (!actionGrant)
  await api("POST", "client-grants", {
    client_id: actionClient.client_id,
    audience: mgmtAudience,
    scope: ACTION_SCOPES,
  });
else await api("PATCH", `client-grants/${actionGrant.id}`, { scope: ACTION_SCOPES });
const { client_secret: actionSecret } = await api(
  "GET",
  `clients/${actionClient.client_id}?fields=client_secret&include_fields=true`,
);
const secrets = [
  { name: "CLAIM_NAMESPACE", value: CLAIM_NAMESPACE },
  { name: "APP_NAME", value: APP_NAME },
  { name: "DOMAIN", value: DOMAIN },
  { name: "MGMT_CLIENT_ID", value: actionClient.client_id },
  { name: "MGMT_CLIENT_SECRET", value: actionSecret },
];
const code = readFileSync(join(root, "auth0", "actions", "rbac-claims.js"), "utf8");
let action = (await api("GET", "actions/actions?actionName=rbac-claims")).actions?.[0];
if (!action)
  action = await api("POST", "actions/actions", {
    name: "rbac-claims",
    supported_triggers: [{ id: "post-login", version: "v3" }],
    code,
    runtime: "node22",
    secrets,
  });
else await api("PATCH", `actions/actions/${action.id}`, { code, secrets });
for (let i = 0; i < 30; i++) {
  const a = await api("GET", `actions/actions/${action.id}`);
  if (a.status === "built") break;
  if (a.status === "failed") throw new Error("action build failed");
  await new Promise((r) => setTimeout(r, 1000));
}
await api("POST", `actions/actions/${action.id}/deploy`);
const { bindings } = await api("GET", "actions/triggers/post-login/bindings");
if (!bindings.some((b) => b.action?.id === action.id)) {
  await api("PATCH", "actions/triggers/post-login/bindings", {
    bindings: [
      ...bindings.map((b) => ({ ref: { type: "action_id", value: b.action.id }, display_name: b.display_name })),
      { ref: { type: "action_id", value: action.id }, display_name: "rbac-claims" },
    ],
  });
}
log("deployed and bound");

// 5. login page theme
console.log("5. Login page theme");
{
  // The font is served by the deployed portal; without PORTAL_HOST the theme goes on without it.
  // The logo is LOGIN_LOGO_URL, else the portal's own /logo.svg (also needs PORTAL_HOST).
  const fill = (v) =>
    typeof v === "string" ? v.replaceAll("{{PORTAL_URL}}", URL_ARG ?? "").replaceAll("{{APP_NAME}}", APP_NAME) : v;
  const theme = JSON.parse(readFileSync(join(root, "auth0/branding/theme.json"), "utf8"));
  theme.displayName = fill(theme.displayName);
  theme.fonts.font_url = URL_ARG ? fill(theme.fonts.font_url) : "";
  const loginLogo = process.env.LOGIN_LOGO_URL?.trim() || (URL_ARG ? `${URL_ARG}/logo.svg` : "");
  theme.widget.logo_url = loginLogo;
  let current = null;
  try {
    current = await api("GET", "branding/themes/default");
  } catch (e) {
    if (!String(e.message).includes("404")) throw e;
  }
  if (current) await api("PATCH", `branding/themes/${current.themeId}`, theme);
  else current = await api("POST", "branding/themes", theme);
  // The tenant-wide branding colors are used outside the theme (page background, accents).
  // Tenant branding (used outside the theme, e.g. emails): TENANT_LOGO_URL, else the login logo.
  const tenantLogo = process.env.TENANT_LOGO_URL?.trim() || loginLogo;
  await api("PATCH", "branding", {
    colors: { primary: theme.colors.primary_button, page_background: theme.page_background.background_color },
    ...(tenantLogo ? { logo_url: tenantLogo } : {}),
  });
  log(
    `ok theme ${current.themeId} (font: ${theme.fonts.font_url || "none, set PORTAL_HOST"}; logo: ${loginLogo || "none"})`,
  );
}

// 5. .dev.vars
const devVars = join(root, ".dev.vars");
// Local convenience only: never write credentials to disk on a CI runner.
if (!existsSync(devVars) && !process.env.CI) {
  writeFileSync(devVars, `AUTH0_MGMT_CLIENT_ID=${creds.id}\nAUTH0_MGMT_CLIENT_SECRET=${creds.secret}\n`, {
    mode: 0o600,
  });
  console.log("5. wrote .dev.vars (Management credentials, git-ignored)");
}

if (ADMIN) console.log(`6. ${ADMIN} can claim "${ADMIN_ROLE}" from the portal's home page after signing in.`);
console.log("\nDone.");
