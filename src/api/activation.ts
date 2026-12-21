/**
 * Activation: with "new accounts need approval" on in the portal's settings, an account created
 * after that moment cannot sign in anywhere until someone with users:write activates it, unless its
 * verified email is in a domain the settings activate by themselves. The rules are in policy.ts
 * (activationState).
 *
 * Sign-in never calls the portal, so the login action (auth0/actions/rbac-claims.js) decides. It
 * needs two things from here:
 *
 *   the rules      kept on the login action's own Auth0 client, in client_metadata
 *                  (activation_since, auto_activate_domains), which the action reads and caches
 *                  for a minute. Written when the settings change and again by the hourly job.
 *   the decision   app_metadata.activated on the user: true or false once someone decided.
 */
import { HTTPException } from "hono/http-exception";
import type { Db } from "../db";
import type { Auth0, Client } from "./auth0";
import { activationRules } from "./portal-settings";

/** Sends the rules in effect to Auth0, where the login action reads them. */
export async function pushActivationRules(db: Db, auth0: Auth0) {
  const rules = await activationRules(db);
  const clients = await auth0.all<Client>("clients?fields=client_id,client_metadata&include_fields=true", "clients");
  const action = clients.find((c) => c.client_metadata?.iam_portal === "action");
  if (!action) {
    // Nothing to tell yet; a deployment that requires approval must not think it is applied.
    if (rules.since)
      throw new HTTPException(409, {
        message:
          "The login action is not set up in Auth0 yet, so approval cannot be applied. Run the Auth0 setup first.",
      });
    return;
  }
  const want = { activation_since: rules.since ?? "", auto_activate_domains: rules.domains.join(",") };
  const have = action.client_metadata ?? {};
  if (
    (have.activation_since ?? "") === want.activation_since &&
    (have.auto_activate_domains ?? "") === want.auto_activate_domains
  )
    return;
  await auth0.call("PATCH", `clients/${encodeURIComponent(action.client_id)}`, {
    // Auth0 merges client_metadata; null removes a key.
    client_metadata: {
      activation_since: want.activation_since || null,
      auto_activate_domains: want.auto_activate_domains || null,
    },
  });
}
