/**
 * Puts the portal's own objects in an Auth0 tenant, idempotently: the portal API with its
 * permissions, the administrator role, the sign-in and MCP clients, the `rbac-claims` login action
 * (with its own narrowly scoped client) and the login page theme.
 *
 * Shared by `npm run bootstrap` (scripts/bootstrap.mjs, in Node) and the Worker (first-run setup
 * page and the re-apply after each deploy, src/setup/runtime.ts). It has no imports and no I/O of
 * its own, so both can load it: the caller passes a Management API client, the action's code and
 * the theme.
 */

/** A Management API client: `api` for one call, `all` for every page of a list. */
export type Mgmt = {
  // biome-ignore lint/suspicious/noExplicitAny: Management API responses are used as plain JSON
  api: (method: string, path: string, body?: unknown) => Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: as above
  all: (path: string, key: string) => Promise<any[]>;
};

export type SetupInput = {
  /** Tenant domain (*.auth0.com): the Management API audience the action's client gets. */
  domain: string;
  /** The portal API's identifier, e.g. api://iam-portal. */
  audience: string;
  appName: string;
  /** Prefix of the groups/roles/permissions claims, ending in /. */
  claimNamespace: string;
  adminRole: string;
  /** The portal's permissions (besides `access`). */
  permissions: { value: string; description: string }[];
  /** Origins allowed to sign in, e.g. https://iam.example.com and local development ones. */
  origins: string[];
  /** Where the portal is served (font and default logo for the login page). Empty: none. */
  portalUrl: string;
  /** Sign-in connections enabled on the portal's clients, e.g. ["google-oauth2"]. */
  connections: string[];
  /**
   * Connections whose verified emails the login action trusts enough to link accounts on its own
   * (both accounts must come from one of them). Empty: the action links nothing; administrators can.
   */
  linkConnections: string[];
  loginLogoUrl?: string;
  tenantLogoUrl?: string;
  /** auth0/actions/rbac-claims.js */
  actionCode: string;
  /** auth0/branding/theme.json, parsed; placeholders {{PORTAL_URL}} and {{APP_NAME}}. */
  // biome-ignore lint/suspicious/noExplicitAny: Auth0 theme document
  theme: any;
  log: (message: string) => void;
};

export type SetupResult = { spaClientId: string; mcpClientId: string };

/**
 * Lifetime of the portal API's access tokens. The API trusts the permissions in a token until it
 * expires, so this bounds how long a removed role, a block or an offboarding takes to bite.
 * The app and MCP clients renew them with refresh tokens, which Auth0 refuses for blocked users.
 */
export const ACCESS_TOKEN_SECONDS = 900;

const REFRESH_TOKEN = {
  rotation_type: "rotating",
  expiration_type: "expiring",
  token_lifetime: 2592000,
  idle_token_lifetime: 1296000,
  infinite_token_lifetime: false,
  infinite_idle_token_lifetime: false,
  leeway: 0,
};

/** Checks a claims prefix; returns the problem, or null when it is fine. */
export function claimNamespaceProblem(ns: string): string | null {
  if (!/^\S+\/$/.test(ns)) return "must end in /, e.g. https://example.com/";
  if (/auth0\.com|webtask\.(io|run)/.test(ns)) return "cannot be on an Auth0 domain";
  return null;
}

export async function setupAuth0(m: Mgmt, input: SetupInput): Promise<SetupResult> {
  const { api, all } = m;
  const { log, appName } = input;
  const problem = claimNamespaceProblem(input.claimNamespace);
  if (problem) throw new Error(`CLAIM_NAMESPACE ${problem}`);

  // 1. portal API
  log("1. Portal API");
  const scopes = [{ value: "access", description: `Sign in to ${appName}` }, ...input.permissions];
  const apiSettings = {
    enforce_policies: true,
    token_dialect: "access_token_authz",
    skip_consent_for_verifiable_first_party_clients: true,
    allow_offline_access: true, // refresh tokens for the remote MCP sign-in
    token_lifetime: ACCESS_TOKEN_SECONDS,
    token_lifetime_for_web: ACCESS_TOKEN_SECONDS,
  };
  let rs = (await all("resource-servers", "resource_servers")).find((s) => s.identifier === input.audience);
  if (!rs) {
    rs = await api("POST", "resource-servers", {
      name: appName,
      identifier: input.audience,
      signing_alg: "RS256",
      ...apiSettings,
      scopes,
    });
    log(`  created ${input.audience}`);
  } else {
    const merged = [...(rs.scopes ?? [])];
    for (const s of scopes) if (!merged.some((x) => x.value === s.value)) merged.push(s);
    await api("PATCH", `resource-servers/${rs.id}`, { scopes: merged, ...apiSettings });
    log(`  ok ${input.audience}`);
  }

  // 2. admin role
  log("2. Admin role");
  let role = (await all("roles", "roles")).find((r) => r.name === input.adminRole);
  if (!role) {
    role = await api("POST", "roles", { name: input.adminRole, description: `Full control of ${appName}` });
    log(`  created ${input.adminRole}`);
  } else log(`  ok ${input.adminRole}`);
  await api("POST", `roles/${role.id}/permissions`, {
    permissions: input.permissions.map((p) => ({
      resource_server_identifier: input.audience,
      permission_name: p.value,
    })),
  });

  // 3. sign-in clients (found by client_metadata.iam_portal, so renaming the app is safe)
  log("3. Sign-in clients");
  const clients = await all("clients?fields=client_id,name,client_metadata,callbacks&include_fields=true", "clients");
  const signIn = (await all("connections?fields=id,name&include_fields=true", "connections")).filter((c) =>
    input.connections.includes(c.name),
  );
  const enableConnections = async (clientId: string) => {
    for (const c of signIn) await api("PATCH", `connections/${c.id}/clients`, [{ client_id: clientId, status: true }]);
  };
  const upsert = async (kind: string, body: Record<string, unknown>) => {
    const found = clients.find((c) => c.client_metadata?.iam_portal === kind);
    if (found) {
      await api("PATCH", `clients/${found.client_id}`, body);
      log(`  ok ${kind} client ${found.client_id}`);
      return found.client_id as string;
    }
    const made = await api("POST", "clients", body);
    log(`  created ${kind} client ${made.client_id}`);
    return made.client_id as string;
  };

  const spaExisting = clients.find((c) => c.client_metadata?.iam_portal === "spa");
  const spaOrigins = [...new Set([...(spaExisting?.callbacks ?? []), ...input.origins])];
  const spaClientId = await upsert("spa", {
    name: appName,
    app_type: "spa",
    callbacks: spaOrigins,
    allowed_logout_urls: spaOrigins,
    web_origins: spaOrigins,
    grant_types: ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: "none",
    oidc_conformant: true,
    jwt_configuration: { alg: "RS256", lifetime_in_seconds: 36000 },
    refresh_token: REFRESH_TOKEN,
    client_metadata: { iam_portal: "spa" },
  });
  await enableConnections(spaClientId);

  // The remote MCP endpoint (/mcp) signs people in through this one (auth code + PKCE). Callbacks
  // added elsewhere (e.g. local development by `npm run bootstrap`) are kept.
  const mcpExisting = clients.find((c) => c.client_metadata?.iam_portal === "mcp");
  const mcpCallbacks = [
    ...new Set([...(mcpExisting?.callbacks ?? []), ...input.origins.map((o) => `${o}/oauth/callback`)]),
  ];
  const mcpClientId = await upsert("mcp", {
    name: `${appName} MCP`,
    description: "Remote MCP endpoint (/mcp): MCP clients act as you through the portal API.",
    app_type: "native",
    callbacks: mcpCallbacks,
    allowed_logout_urls: [],
    grant_types: ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: "none",
    oidc_conformant: true,
    jwt_configuration: { alg: "RS256", lifetime_in_seconds: 36000 },
    refresh_token: REFRESH_TOKEN,
    client_metadata: { iam_portal: "mcp" },
  });
  await enableConnections(mcpClientId);

  // 4. login action, with its own client for account linking
  log("4. Login action rbac-claims");
  // read:clients: the action reads the approval rules from its own client (src/api/activation.ts).
  const ACTION_SCOPES = ["read:users", "update:users", "read:roles", "read:clients"];
  const mgmtAudience = `https://${input.domain}/api/v2/`;
  let actionClient = clients.find((c) => c.client_metadata?.iam_portal === "action");
  if (!actionClient) {
    actionClient = await api("POST", "clients", {
      name: `${appName} login action`,
      description: "Used by the rbac-claims login action to link accounts that share a verified email.",
      app_type: "non_interactive",
      grant_types: ["client_credentials"],
      token_endpoint_auth_method: "client_secret_post",
      client_metadata: { iam_portal: "action" },
    });
    log(`  created client ${actionClient.client_id} (login action)`);
  } else await api("PATCH", `clients/${actionClient.client_id}`, { name: `${appName} login action` });
  const grant = (await all(`client-grants?client_id=${actionClient.client_id}`, "client_grants")).find(
    (g) => g.audience === mgmtAudience,
  );
  if (!grant)
    await api("POST", "client-grants", {
      client_id: actionClient.client_id,
      audience: mgmtAudience,
      scope: ACTION_SCOPES,
    });
  else await api("PATCH", `client-grants/${grant.id}`, { scope: ACTION_SCOPES });
  const { client_secret: actionSecret } = await api(
    "GET",
    `clients/${actionClient.client_id}?fields=client_secret&include_fields=true`,
  );
  const secrets = [
    { name: "CLAIM_NAMESPACE", value: input.claimNamespace },
    { name: "APP_NAME", value: appName },
    { name: "DOMAIN", value: input.domain },
    { name: "MGMT_CLIENT_ID", value: actionClient.client_id },
    { name: "MGMT_CLIENT_SECRET", value: actionSecret },
    { name: "LINK_CONNECTIONS", value: input.linkConnections.join(",") },
  ];
  let action = (await api("GET", "actions/actions?actionName=rbac-claims")).actions?.[0];
  if (!action)
    action = await api("POST", "actions/actions", {
      name: "rbac-claims",
      supported_triggers: [{ id: "post-login", version: "v3" }],
      code: input.actionCode,
      runtime: "node22",
      secrets,
    });
  else await api("PATCH", `actions/actions/${action.id}`, { code: input.actionCode, secrets });
  for (let i = 0; ; i++) {
    const a = await api("GET", `actions/actions/${action.id}`);
    if (a.status === "built") break;
    if (a.status === "failed") throw new Error("Auth0 could not build the rbac-claims action");
    if (i >= 30) throw new Error("Auth0 did not finish building the rbac-claims action in 30 s");
    await new Promise((r) => setTimeout(r, 1000));
  }
  await api("POST", `actions/actions/${action.id}/deploy`);
  const { bindings } = await api("GET", "actions/triggers/post-login/bindings");
  // biome-ignore lint/suspicious/noExplicitAny: trigger binding JSON
  if (!bindings.some((b: any) => b.action?.id === action.id)) {
    await api("PATCH", "actions/triggers/post-login/bindings", {
      bindings: [
        // biome-ignore lint/suspicious/noExplicitAny: trigger binding JSON
        ...bindings.map((b: any) => ({ ref: { type: "action_id", value: b.action.id }, display_name: b.display_name })),
        { ref: { type: "action_id", value: action.id }, display_name: "rbac-claims" },
      ],
    });
  }
  log("  deployed and bound");

  // 5. login page theme: the font is served by the portal; the logo is LOGIN_LOGO_URL or the portal's /logo.svg
  log("5. Login page theme");
  const portal = input.portalUrl.replace(/\/$/, "");
  const fill = (v: unknown) =>
    typeof v === "string" ? v.replaceAll("{{PORTAL_URL}}", portal).replaceAll("{{APP_NAME}}", appName) : v;
  const theme = structuredClone(input.theme);
  theme.displayName = fill(theme.displayName);
  theme.fonts.font_url = portal ? fill(theme.fonts.font_url) : "";
  const loginLogo = input.loginLogoUrl || (portal ? `${portal}/logo.svg` : "");
  theme.widget.logo_url = loginLogo;
  let current = null;
  try {
    current = await api("GET", "branding/themes/default");
  } catch (e) {
    if (!String(e instanceof Error ? e.message : e).includes("404")) throw e;
  }
  if (current) await api("PATCH", `branding/themes/${current.themeId}`, theme);
  else current = await api("POST", "branding/themes", theme);
  const tenantLogo = input.tenantLogoUrl || loginLogo;
  await api("PATCH", "branding", {
    colors: { primary: theme.colors.primary_button, page_background: theme.page_background.background_color },
    ...(tenantLogo ? { logo_url: tenantLogo } : {}),
  });
  log(`  ok theme ${current.themeId} (font: ${theme.fonts.font_url || "none"}; logo: ${loginLogo || "none"})`);

  return { spaClientId, mcpClientId };
}

/** A Management API client over fetch, with a client-credentials token. Used by the script and the Worker. */
export async function mgmtClient(domain: string, clientId: string, clientSecret: string): Promise<Mgmt> {
  const res = await fetch(`https://${domain}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      audience: `https://${domain}/api/v2/`,
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
  if (!body.access_token)
    throw new Error(`Auth0 Management token for ${domain}: ${body.error_description ?? `HTTP ${res.status}`}`);
  const token = body.access_token;
  const api: Mgmt["api"] = async (method, path, payload) => {
    const r = await fetch(`https://${domain}/api/v2/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const all: Mgmt["all"] = async (path, key) => {
    const out = [];
    for (let page = 0; ; page++) {
      const r = await api(
        "GET",
        `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}&include_totals=true`,
      );
      out.push(...r[key]);
      if (r[key].length < 100) return out;
    }
  };
  return { api, all };
}
