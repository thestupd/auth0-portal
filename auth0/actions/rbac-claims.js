/**
 * Post-login action, deployed by `npm run bootstrap`.
 *
 * 1. Account linking. On sign-in, if this account has a verified email and exactly one other
 *    account has the same verified email, the two are linked into one Auth0 user: the older
 *    account stays (the primary) and the other becomes one of its sign-in methods. The check runs
 *    once per account (app_metadata.link_checked). Anything ambiguous is left for an administrator
 *    to link from the IAM portal's user page. The portal moves the linked-away account's groups and
 *    roles to the primary on its nightly sync.
 *
 * 2. Access. Reads what the IAM portal wrote to app_metadata:
 *      groups  string[]  group names            -> `groups` claim (ID + access token)
 *      apps    string[]  app keys the user holds the `access` permission for
 *    Signing in to a client that carries client_metadata.app_identifier is only allowed when that
 *    key is in `apps`. Clients without it (the portal itself, Management, Default App) are not gated.
 *
 * Per-API permissions are added to access tokens by Auth0 (RBAC enabled on each API).
 *
 * Secrets (set by bootstrap): DOMAIN, MGMT_CLIENT_ID, MGMT_CLIENT_SECRET for the
 * "IAM Portal login action" client (read:users, update:users, read:roles). Without them,
 * linking is skipped and only step 2 runs.
 */
exports.onExecutePostLogin = async (event, api) => {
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
  const groups = Array.isArray(metadata.groups) ? metadata.groups : [];
  const apps = Array.isArray(metadata.apps) ? metadata.apps : [];
  const appId = event.client.metadata?.app_identifier;

  if (appId && !apps.includes(appId)) {
    api.access.deny(
      `You do not have access to ${event.client.name}. Ask a group owner for access. If you were just invited, open the IAM portal once, then try again.`,
    );
    return;
  }

  api.idToken.setCustomClaim("groups", groups);
  api.idToken.setCustomClaim("roles", roles);
  api.accessToken.setCustomClaim("groups", groups);
  if (user.email) api.accessToken.setCustomClaim("email", user.email);
};

/**
 * Returns { primary, roles } when this sign-in was moved to another (primary) account,
 * { blocked: true } when that account is blocked, and null otherwise.
 */
async function linkSameEmail(event, api) {
  const user = event.user;
  const s = event.secrets || {};
  if (!s.DOMAIN || !s.MGMT_CLIENT_ID || !s.MGMT_CLIENT_SECRET) return null;
  if (!user.email || !user.email_verified) return null;
  if ((user.identities || []).length > 1) return null;
  if (user.app_metadata?.link_checked) return null;

  const call = await managementApi(event, api);
  const others = (await call("GET", `users-by-email?email=${encodeURIComponent(user.email)}`)).filter(
    (u) => u.user_id !== user.user_id && u.email_verified,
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
