/**
 * Post-login action, deployed by `npm run bootstrap`.
 *
 * Reads what the IAM portal wrote to app_metadata:
 *   groups  string[]  group names            -> `groups` claim (ID + access token)
 *   apps    string[]  app keys the user holds the `access` permission for
 *
 * Signing in to a client that carries client_metadata.app_identifier is only
 * allowed when that key is in `apps`. Clients without it (the portal itself,
 * Management, Default App) are not gated.
 *
 * Per-API permissions are added to access tokens by Auth0 (RBAC enabled on each API).
 */
exports.onExecutePostLogin = async (event, api) => {
  const metadata = event.user.app_metadata || {};
  const groups = Array.isArray(metadata.groups) ? metadata.groups : [];
  const apps = Array.isArray(metadata.apps) ? metadata.apps : [];
  const appId = event.client.metadata?.app_identifier;

  if (appId && !apps.includes(appId)) {
    api.access.deny(
      `You do not have access to ${event.client.name}. Ask a group owner for access. If you were just invited, open the IAM portal once, then try again.`,
    );
    return;
  }

  const roles = event.authorization?.roles || [];
  api.idToken.setCustomClaim("groups", groups);
  api.idToken.setCustomClaim("roles", roles);
  api.accessToken.setCustomClaim("groups", groups);
  if (event.user.email) api.accessToken.setCustomClaim("email", event.user.email);
};
