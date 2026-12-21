/**
 * Post-login action, deployed by `npm run bootstrap`.
 *
 * 1. Account linking. On sign-in, if this account has a verified email and exactly one other
 *    account has the same verified email, the two are linked into one Auth0 user: the older
 *    account stays (the primary) and the other becomes one of its sign-in methods. Both accounts
 *    must come from a connection listed in the LINK_CONNECTIONS secret: linking trusts the
 *    connection's `email_verified`, and one that sets it loosely (some enterprise or custom OIDC
 *    connections) would let its accounts take over others. The check runs once per account
 *    (app_metadata.link_checked). Anything ambiguous is left for an administrator to link from the
 *    IAM portal's user page. The portal moves the linked-away account's groups and roles to the
 *    primary on its nightly sync.
 *
 * 2. Activation. When the portal's settings say new accounts need approval, an account made after
 *    that was turned on cannot sign in anywhere until someone activates it in the portal
 *    (app_metadata.activated), unless its verified email is in an auto-activated domain. The rules
 *    are read from this action's own Auth0 client (client_metadata.activation_since and
 *    auto_activate_domains, written by the portal) and cached for a minute. Same rules as the
 *    portal's activationState (src/api/policy.ts): keep the two in step. If the rules cannot be
 *    read and no earlier copy is cached, sign-in goes on: an Auth0 hiccup never locks everyone out.
 *
 * 3. Access. Reads what the IAM portal wrote to app_metadata:
 *      groups  string[]  group names            -> `<CLAIM_NAMESPACE>groups` claim (ID + access token)
 *      apps    string[]  app keys the user holds the `access` permission for
 *    Signing in to a client that carries client_metadata.app_identifier is only allowed when that
 *    key is in `apps`. Clients without it (the portal itself, Management, Default App) are not gated.
 *
 * Per-API permissions are added to access tokens by Auth0 (RBAC enabled on each API).
 *
 * Claim names are namespaced (secret CLAIM_NAMESPACE, e.g. `https://example.com/`) because Auth0
 * restricts `groups`, `roles` and `permissions` and leaves them out of tokens when an Action sets them.
 *
 * 4. Permissions for SSO apps. Clients with an app_identifier also get a
 *    `<CLAIM_NAMESPACE>permissions` claim in the ID token: only the permissions the user holds
 *    on that app's own API (api://<app_identifier>), without any prefix, e.g. ArgoCD gets
 *    ["access", "system:administrator"]. Same shape as the old access-portal `permissions` claim.
 *    Apps that only read the ID token (ArgoCD, Cloudflare Access) match on it. Needs the
 *    Management API secrets below; without them the claim is left out.
 *
 * The access token's `email` claim is only set for a verified email, so no app (nor the portal)
 * mistakes an address someone merely typed in for one they own.
 *
 * Secrets (set by bootstrap): CLAIM_NAMESPACE and APP_NAME (from the portal's settings); DOMAIN,
 * MGMT_CLIENT_ID, MGMT_CLIENT_SECRET for the "<APP_NAME> login action" client (read:users,
 * update:users, read:roles, read:clients); LINK_CONNECTIONS (comma-separated connection names). Without the
 * Management ones, linking is skipped and only step 2 runs; without LINK_CONNECTIONS, linking is skipped.
 */

exports.onExecutePostLogin = async (event, api) => {
  const CLAIM_NS = event.secrets.CLAIM_NAMESPACE;
  const appName = event.secrets.APP_NAME || "the IAM portal";
  let user = event.user;
  let roles = event.authorization?.roles || [];

  try {
    const result = await linkSameEmail(event, api);
    if (result?.blocked) {
      api.access.deny("This account is disabled. Contact your administrator.");
      return;
    }
    if (result?.primary) {
      // Signed in through the method that was just linked: continue as the primary account.
      user = result.primary;
      roles = result.roles;
    }
  } catch (e) {
    // Never block a sign-in because linking failed; it is retried on the next sign-in.
    console.log(`account linking skipped: ${e.message}`);
  }

  const metadata = user.app_metadata || {};
  const state = activationOf(user, await activationRules(event, api));
  if (state !== "active") {
    api.access.deny(
      state === "pending"
        ? `Your account is waiting for approval. An administrator of ${appName} has to activate it before you can sign in.`
        : "Your account has been deactivated. Contact your administrator.",
    );
    return;
  }
  const groups = Array.isArray(metadata.groups) ? metadata.groups : [];
  const apps = Array.isArray(metadata.apps) ? metadata.apps : [];
  const appId = event.client.metadata?.app_identifier;

  if (appId && !apps.includes(appId)) {
    api.access.deny(
      `You do not have access to ${event.client.name}. Ask a group owner for access. If you were just invited, open ${appName} once, then try again.`,
    );
    return;
  }

  if (user.email && user.email_verified) api.accessToken.setCustomClaim("email", user.email);
  if (!CLAIM_NS) {
    console.log("CLAIM_NAMESPACE secret is not set: no groups, roles or permissions claims (run bootstrap)");
    return;
  }
  api.idToken.setCustomClaim(`${CLAIM_NS}groups`, groups);
  api.idToken.setCustomClaim(`${CLAIM_NS}roles`, roles);
  api.accessToken.setCustomClaim(`${CLAIM_NS}groups`, groups);

  if (appId) {
    try {
      const permissions = await userPermissions(event, api, user.user_id, `api://${appId}`);
      if (permissions) api.idToken.setCustomClaim(`${CLAIM_NS}permissions`, permissions);
    } catch (e) {
      // Never block a sign-in over this claim.
      console.log(`permissions claim skipped: ${e.message}`);
    }
  }
};

/**
 * "active", "pending" or "deactivated". The portal's activationState (src/api/policy.ts) in plain
 * JavaScript: approval off, a decision already made, an account older than the switch, or a
 * verified email in an auto-activated domain.
 */
function activationOf(user, rules) {
  if (!rules?.since) return "active";
  const activated = user.app_metadata?.activated;
  if (activated === true) return "active";
  if (activated === false) return "deactivated";
  if (user.created_at && new Date(user.created_at).getTime() < new Date(rules.since).getTime()) return "active";
  const domain = String(user.email || "")
    .toLowerCase()
    .split("@")
    .pop();
  if (user.email_verified && domain && rules.domains.includes(domain)) return "active";
  return "pending";
}

/**
 * { since, domains } from this action's own client, or null when unknown. A copy is cached for a
 * minute, and a second one for a day to fall back on when Auth0 cannot be asked.
 */
async function activationRules(event, api) {
  const s = event.secrets || {};
  if (!s.DOMAIN || !s.MGMT_CLIENT_ID || !s.MGMT_CLIENT_SECRET) return null;
  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  const fresh = api.cache.get("activation_rules")?.value;
  if (fresh) return parse(fresh);
  try {
    const call = await managementApi(event, api);
    const client = await call(
      "GET",
      `clients/${encodeURIComponent(s.MGMT_CLIENT_ID)}?fields=client_metadata&include_fields=true`,
    );
    const m = client.client_metadata || {};
    const rules = {
      since: m.activation_since || null,
      domains: String(m.auto_activate_domains || "")
        .split(",")
        .filter(Boolean),
    };
    const text = JSON.stringify(rules);
    api.cache.set("activation_rules", text, { ttl: 60 * 1000 });
    api.cache.set("activation_rules_last", text, { ttl: 24 * 3600 * 1000 });
    return rules;
  } catch (e) {
    console.log(`activation rules not read: ${e.message}`);
    const last = api.cache.get("activation_rules_last")?.value;
    return last ? parse(last) : null;
  }
}

/** The user's permissions on one API (audience); null without Management API secrets. */
async function userPermissions(event, api, userId, audience) {
  const s = event.secrets || {};
  if (!s.DOMAIN || !s.MGMT_CLIENT_ID || !s.MGMT_CLIENT_SECRET) return null;
  const call = await managementApi(event, api);
  const out = [];
  for (let page = 0; page < 10; page++) {
    const batch = await call("GET", `users/${encodeURIComponent(userId)}/permissions?per_page=100&page=${page}`);
    for (const p of batch) if (p.resource_server_identifier === audience) out.push(p.permission_name);
    if (batch.length < 100) break;
  }
  return [...new Set(out)].sort();
}

/**
 * Returns { primary, roles } when this sign-in was moved to another (primary) account,
 * { blocked: true } when that account is blocked, and null otherwise.
 */
async function linkSameEmail(event, api) {
  const user = event.user;
  const s = event.secrets || {};
  if (!s.DOMAIN || !s.MGMT_CLIENT_ID || !s.MGMT_CLIENT_SECRET) return null;
  const trusted = String(s.LINK_CONNECTIONS || "")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  const fromTrusted = (u) => trusted.includes(u.identities?.[0]?.connection);
  if (!user.email || !user.email_verified) return null;
  if ((user.identities || []).length > 1) return null;
  if (user.app_metadata?.link_checked) return null;
  if (!fromTrusted(user)) return null;

  const call = await managementApi(event, api);
  const others = (await call("GET", `users-by-email?email=${encodeURIComponent(user.email)}`)).filter(
    (u) => u.user_id !== user.user_id && u.email_verified && fromTrusted(u),
  );
  if (others.length !== 1) {
    // None: nothing to link (a later duplicate is handled at its own first sign-in).
    // Several: ambiguous, an administrator decides in the portal.
    api.user.setAppMetadata("link_checked", true);
    return null;
  }
  const other = others[0];
  if ((other.identities || []).length > 1 && !isOlder(other, user)) {
    api.user.setAppMetadata("link_checked", true);
    return null;
  }

  if (isOlder(other, user)) {
    // The other account stays; this sign-in method moves into it.
    if (other.blocked) return { blocked: true };
    const own = user.identities[0];
    await call("POST", `users/${encodeURIComponent(other.user_id)}/identities`, {
      provider: own.provider,
      user_id: own.user_id,
    });
    api.authentication.setPrimaryUser(other.user_id);
    const roles = (await call("GET", `users/${encodeURIComponent(other.user_id)}/roles?per_page=100`)).map(
      (r) => r.name,
    );
    return { primary: other, roles };
  }

  // This account stays; the other one's sign-in method moves into it.
  const theirs = other.identities[0];
  await call("POST", `users/${encodeURIComponent(user.user_id)}/identities`, {
    provider: theirs.provider,
    user_id: theirs.user_id,
  });
  api.user.setAppMetadata("link_checked", true);
  return null;
}

/** The older account is the primary; ties fall back to the user id, matching the portal. */
function isOlder(a, b) {
  const at = String(a.created_at || "");
  const bt = String(b.created_at || "");
  if (at && bt && at !== bt) return new Date(at) < new Date(bt);
  return a.user_id < b.user_id;
}

async function managementApi(event, api) {
  const s = event.secrets;
  let token = api.cache.get("mgmt_token")?.value;
  if (!token) {
    const res = await fetch(`https://${s.DOMAIN}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: s.MGMT_CLIENT_ID,
        client_secret: s.MGMT_CLIENT_SECRET,
        audience: `https://${s.DOMAIN}/api/v2/`,
      }),
    });
    const body = await res.json();
    if (!body.access_token) throw new Error(`management token: ${body.error_description || res.status}`);
    token = body.access_token;
    api.cache.set("mgmt_token", token, { ttl: Math.max(60, (body.expires_in || 3600) - 300) * 1000 });
  }
  return async (method, path, body) => {
    const res = await fetch(`https://${s.DOMAIN}/api/v2/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path.split("?")[0]} -> ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
}
