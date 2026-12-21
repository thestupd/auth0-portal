/**
 * One application calling another's API.
 *
 * Auth0 records who may get an API's tokens as client grants, of two kinds:
 *
 *   client  the application as itself, with its client id and secret (client-credentials grant).
 *           Auth0 always demands this grant. These are machine tokens and count toward the
 *           tenant's monthly quota.
 *   user    the application acting for whoever is signed in to it. The token carries no more than
 *           the grant lists and no more than that person holds on the API.
 *
 * Both come from an approved access request (routes/requests.ts): the owner of the application
 * being called decides. An application's own sign-in client is the subject, so it needs no
 * separate service account to call another application.
 *
 * By itself Auth0 asks for no user grant: any client of the tenant gets a token for any API for
 * the person signed in to it. The setting "requireApiGrants" changes each application API's
 * policy to require_client_grant, after giving every application the user grant on its own API so
 * its own sign-in keeps working. The portal's API is left out: it checks the client itself
 * (policy.ts issuedToPortal), and a mistake there would lock everyone out of the portal.
 */
import { HTTPException } from "hono/http-exception";
import type { Db } from "../db";
import { AUDIENCE_PREFIX } from "../shared/permissions";
import type { Auth0, Client, ClientGrant, ResourceServer } from "./auth0";
import { portalSettings } from "./portal-settings";
import { applicationApis } from "./usage";

export const subjectOf = (g: Pick<ClientGrant, "subject_type">) => g.subject_type ?? "client";

/** The application a sign-in client belongs to. */
export const appOfClient = (c: Client) => c.client_metadata?.app_identifier;

/** client_metadata key naming the application a machine client (once "service account") belongs to. */
export const MACHINE_CLIENT_OF = "service_account_for";

/** The application any client belongs to: its sign-in clients and its machine clients. */
export const ownerAppOf = (c: Client) => appOfClient(c) ?? c.client_metadata?.[MACHINE_CLIENT_OF];

/** An application's sign-in clients. */
export const signInClientsOf = (clients: readonly Client[], key: string) =>
  clients.filter((c) => appOfClient(c) === key);

/**
 * The sign-in client that carries the application's launch URL and description: the one made with
 * the application (it alone has a launch_url entry), else the first.
 */
export function primaryClient(clients: readonly Client[], key: string): Client | undefined {
  const own = signInClientsOf(clients, key);
  return own.find((c) => c.client_metadata?.launch_url !== undefined) ?? own[0];
}

/** A client's grant of one kind on an API, read past the list cache. */
export async function grantOf(auth0: Auth0, audience: string, clientId: string, subject: "client" | "user" = "client") {
  const grants = await auth0.all<ClientGrant>(
    `client-grants?audience=${encodeURIComponent(audience)}&client_id=${encodeURIComponent(clientId)}`,
    "client_grants",
  );
  return grants.find((g) => subjectOf(g) === subject);
}

/** Creates or widens a client's grant on an API. A user grant names its kind; a client grant is Auth0's default. */
export async function setGrant(
  auth0: Auth0,
  audience: string,
  clientId: string,
  subject: "client" | "user",
  scope: string[],
  existing?: ClientGrant,
) {
  if (existing) return auth0.call<ClientGrant>("PATCH", `client-grants/${existing.id}`, { scope });
  return auth0.call<ClientGrant>("POST", "client-grants", {
    client_id: clientId,
    audience,
    scope,
    ...(subject === "user" ? { subject_type: "user" } : {}),
  });
}

/** Lets an application's sign-in client also ask for tokens as itself, if it cannot yet. */
export async function allowClientCredentials(auth0: Auth0, clientId: string) {
  const path = `clients/${encodeURIComponent(clientId)}`;
  const client = await auth0.call<{ grant_types?: string[] }>("GET", `${path}?fields=grant_types&include_fields=true`);
  const have = client.grant_types ?? [];
  if (!have.includes("client_credentials"))
    await auth0.call("PATCH", path, { grant_types: [...have, "client_credentials"] });
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** The user grant an application holds on its own API: every permission, so its own sign-in is never narrowed. */
export async function ensureOwnGrant(auth0: Auth0, rs: ResourceServer, clientId: string): Promise<boolean> {
  const scope = (rs.scopes ?? []).map((s) => s.value);
  const grant = await grantOf(auth0, rs.identifier, clientId, "user");
  if (grant && sameSet(grant.scope, scope)) return false;
  await setGrant(auth0, rs.identifier, clientId, "user", scope, grant);
  return true;
}

/**
 * Makes Auth0 follow the setting. On: every application gets the user grant on its own API, then
 * its API demands a grant. Off: an API that demands one goes back to Auth0's default; APIs never
 * changed are not touched. Returns how many APIs and own grants it changed.
 */
export async function applyApiAccessPolicy(db: Db, auth0: Auth0, env: Env) {
  const on = (await portalSettings(db)).requireApiGrants;
  const want = on ? "require_client_grant" : "allow_all";
  const clients = on ? await auth0.clients() : [];
  let apis = 0;
  let grants = 0;
  for (const listed of await applicationApis(auth0, env)) {
    // The list may leave the policy out; one read settles it.
    const rs = listed.subject_type_authorization
      ? listed
      : await auth0.call<ResourceServer>("GET", `resource-servers/${listed.id}`);
    const current = rs.subject_type_authorization?.user?.policy;
    if (on) {
      const key = rs.identifier.slice(AUDIENCE_PREFIX.length);
      // First the grants, then the demand for them: the other way round breaks sign-in in between.
      for (const own of signInClientsOf(clients, key)) if (await ensureOwnGrant(auth0, rs, own.client_id)) grants++;
    }
    if (current === want || (!on && current === undefined)) continue;
    await auth0.call("PATCH", `resource-servers/${rs.id}`, { subject_type_authorization: { user: { policy: want } } });
    apis++;
  }
  return { apis, grants };
}

/**
 * After an application's clients or permissions changed: keeps every sign-in client's grant on the
 * application's own API whole while grants are demanded.
 */
export async function syncOwnGrants(db: Db, auth0: Auth0, rs: ResourceServer) {
  if (!(await portalSettings(db)).requireApiGrants) return;
  const key = rs.identifier.slice(AUDIENCE_PREFIX.length);
  for (const own of signInClientsOf(await auth0.clients(), key)) await ensureOwnGrant(auth0, rs, own.client_id);
}

export type ApiAccess = {
  /** The application whose API may be called. */
  app: string;
  name: string;
  kind: "application" | "delegated";
  permissions: string[];
};

/** What an application's own client may call besides its own API. */
export async function apiAccessOf(auth0: Auth0, key: string, clientId: string): Promise<ApiAccess[]> {
  const [grants, servers] = await Promise.all([
    auth0.all<ClientGrant>(`client-grants?client_id=${encodeURIComponent(clientId)}`, "client_grants"),
    auth0.resourceServers(),
  ]);
  const out: ApiAccess[] = [];
  for (const g of grants) {
    if (!g.audience.startsWith(AUDIENCE_PREFIX)) continue;
    const app = g.audience.slice(AUDIENCE_PREFIX.length);
    if (app === key) continue;
    out.push({
      app,
      name: servers.find((s) => s.identifier === g.audience)?.name ?? app,
      kind: subjectOf(g) === "user" ? "delegated" : "application",
      permissions: [...g.scope].sort(),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
}

/** An application's sign-in client, or a 400 that says it has none. */
export function clientOr400(client: Client | undefined, key: string): Client {
  if (!client)
    throw new HTTPException(400, {
      message: `${key} has no sign-in client. Add one on its page, or use a service account.`,
    });
  return client;
}
