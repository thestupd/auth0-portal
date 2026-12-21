/**
 * Service accounts: Auth0 machine clients that call one application's API with the
 * client-credentials grant (scripts, CI, other services).
 *
 * Each is a `non_interactive` Auth0 client tagged client_metadata.service_account_for = <app key>,
 * holding one client grant on that application's API (api://<key>) with the permissions it was
 * given. They never sign in, belong to no group and hold no role, so the login action, groups and
 * the nightly sync do not touch them: Auth0 is their only record.
 *
 * The portal's own API is an application too, so a service account of `iam-portal` calls /api
 * (src/api/context.ts accepts its tokens). To keep that from becoming a way around the portal's
 * own permissions, managing service accounts needs applications:write and roles:assign, and a
 * portal service account can only be given portal permissions its creator holds.
 */
import type { Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { P, PORTAL_APP, type PortalPermission } from "../shared/permissions";
import {
  allowClientCredentials,
  apiAccessOf,
  appOfClient,
  clientOr400,
  grantOf,
  ownerAppOf,
  setGrant,
  subjectOf,
} from "./api-access";
import { audit } from "./audit";
import type { Auth0, Client, ClientGrant, ResourceServer } from "./auth0";
import { type AppEnv, can } from "./context";
import { ownable, ownedAppKeys } from "./grants";
import { clientTypeOf, isPublicClient, withheldPortalPermissions } from "./policy";
import { portalSettings } from "./portal-settings";
import { bad, jsonBody, str, strList } from "./validate";

export const SERVICE_ACCOUNT_OF = "service_account_for";

export const PUBLIC_CANNOT =
  "This application's client is public (no secret), so it cannot call anything as itself, only for its signed-in users. Make it a web application, or register a second application with a secret for the part that runs on a server.";

/** The most service accounts an application's owner can make for it without applications:write. */
export const OWNER_SERVICE_ACCOUNT_LIMIT = 10;

export type ServiceAccount = { clientId: string; name: string; description: string; permissions: string[] };

/** Returned only when a secret is created or rotated: the one time it is shown. */
export type ServiceAccountCredentials = {
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
  audience: string;
};

export const isServiceAccountOf = (key: string) => (c: Client) => c.client_metadata?.[SERVICE_ACCOUNT_OF] === key;

const toAccount = (client: Client, grant?: ClientGrant): ServiceAccount => ({
  clientId: client.client_id,
  name: client.name,
  description: client.description ?? "",
  permissions: [...(grant?.scope ?? [])].sort(),
});

export async function listServiceAccounts(auth0: Auth0, key: string, audience: string): Promise<ServiceAccount[]> {
  const [clients, grants] = await Promise.all([auth0.clients(), auth0.clientGrants(audience)]);
  return clients
    .filter(isServiceAccountOf(key))
    .map((c) =>
      toAccount(
        c,
        grants.find((g) => g.client_id === c.client_id && subjectOf(g) === "client"),
      ),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Every service account of an application, read past the list cache (used when deleting the
 * application, where missing one would leave a working credential behind).
 */
export async function serviceAccountIds(auth0: Auth0, key: string): Promise<string[]> {
  const clients = await auth0.all<Client>("clients?fields=client_id,client_metadata&include_fields=true", "clients");
  return clients.filter(isServiceAccountOf(key)).map((c) => c.client_id);
}

/** Removes a deleted permission from every client grant on the API that still lists it. */
export async function dropGrantedPermission(auth0: Auth0, audience: string, value: string) {
  for (const g of await auth0.clientGrants(audience))
    if (g.scope.includes(value))
      await auth0.call("PATCH", `client-grants/${g.id}`, { scope: g.scope.filter((s) => s !== value) });
}

/** One service account of this application; 404 for any other client (never touch those). */
export async function findAccount(auth0: Auth0, key: string, clientId: string) {
  const client = await auth0
    .call<Client>(
      "GET",
      `clients/${encodeURIComponent(clientId)}?fields=client_id,name,description,client_metadata&include_fields=true`,
    )
    .catch((e) => {
      if (e instanceof HTTPException && e.status === 404) return null;
      throw e;
    });
  if (!client || !isServiceAccountOf(key)(client))
    throw new HTTPException(404, { message: `Service account ${clientId} not found` });
  return client;
}

export function checkKnown(rs: ResourceServer, wanted: string[]) {
  const known = new Set((rs.scopes ?? []).map((s) => s.value));
  const unknown = wanted.filter((p) => !known.has(p));
  if (unknown.length) bad(`Unknown permission: ${unknown.join(", ")}`);
}

export function checkWithheld(c: Context<AppEnv>, key: string, wanted: string[]) {
  const withheld = withheldPortalPermissions(key, PORTAL_APP, wanted, c.get("caller").permissions);
  if (withheld.length)
    throw new HTTPException(403, {
      message: `You can only give a portal service account permissions you hold yourself. Missing: ${withheld.join(", ")}`,
    });
}

const credentials = (c: Context<AppEnv>, clientId: string, clientSecret: string, audience: string) => ({
  clientId,
  clientSecret,
  tokenUrl: `https://${c.env.AUTH0_LOGIN_DOMAIN}/oauth/token`,
  audience,
});

/**
 * Registers the service-account routes under /applications/:key/service-accounts.
 * `findApp` is the applications route's lookup (404 when the application does not exist).
 */
export function serviceAccountRoutes(
  route: Hono<AppEnv>,
  findApp: (auth0: Auth0, key: string) => Promise<{ rs: ResourceServer; client?: Client }>,
) {
  // Giving a machine permissions is like granting a role: applications:write and roles:assign, or
  // the application's owner, who gives its roles anyway (never for the portal's own application).
  const allowed = async (c: Context<AppEnv>, ...needed: PortalPermission[]) => {
    const key = c.req.param("key") as string;
    const caller = c.get("caller");
    return needed.every((p) => can(caller, p)) || (ownable(c.env, key) && (await ownedAppKeys(c)).includes(key));
  };
  const guard = (...needed: PortalPermission[]) =>
    createMiddleware<AppEnv>(async (c, next) => {
      if (!(await allowed(c, ...needed)))
        throw new HTTPException(403, {
          message: `You must own this application or hold ${needed.join(" and ")}`,
        });
      await next();
    });
  const manage = guard(P.applicationsWrite, P.rolesAssign);

  route.get("/:key/service-accounts", guard(P.applicationsRead), async (c) => {
    const key = c.req.param("key");
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    return c.json(await listServiceAccounts(auth0, key, rs.identifier));
  });

  route.post("/:key/service-accounts", manage, async (c) => {
    const key = c.req.param("key");
    // The older way to make a machine client (clients.ts): kept for scripts that already use it.
    const b = await jsonBody(c);
    const name = str(b, "name", { required: true, max: 100 }) as string;
    const description = str(b, "description", { max: 140 }) ?? "";
    const permissions = strList(b, "permissions") ?? [];
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    checkKnown(rs, permissions);
    checkWithheld(c, key, permissions);
    // Every service account draws on the tenant's monthly machine tokens, so an owner cannot make
    // them without end. applications:write may go past this.
    if (
      !can(c.get("caller"), P.applicationsWrite) &&
      (await serviceAccountIds(auth0, key)).length >= OWNER_SERVICE_ACCOUNT_LIMIT
    )
      bad(
        `An application can have ${OWNER_SERVICE_ACCOUNT_LIMIT} service accounts. Delete one, or ask an administrator.`,
      );

    const client = await auth0.call<Client & { client_secret: string }>("POST", "clients", {
      name,
      description,
      app_type: "non_interactive",
      grant_types: ["client_credentials"],
      token_endpoint_auth_method: "client_secret_post",
      oidc_conformant: true,
      jwt_configuration: { alg: "RS256" },
      client_metadata: { [SERVICE_ACCOUNT_OF]: key },
    });
    let grant: ClientGrant;
    try {
      grant = await auth0.call<ClientGrant>("POST", "client-grants", {
        client_id: client.client_id,
        audience: rs.identifier,
        scope: permissions,
      });
    } catch (e) {
      // No half-made account: a client without its grant would only confuse.
      await auth0.call("DELETE", `clients/${client.client_id}`).catch(() => {});
      throw e;
    }
    await audit(c, "service-account.create", "application", key, { clientId: client.client_id, name, permissions });
    return c.json(
      {
        account: toAccount(client, grant),
        credentials: credentials(c, client.client_id, client.client_secret, rs.identifier),
      },
      201,
    );
  });

  route.patch("/:key/service-accounts/:clientId", manage, async (c) => {
    const key = c.req.param("key");
    const clientId = c.req.param("clientId");
    const b = await jsonBody(c);
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    const client = await findAccount(auth0, key, clientId);
    let grant = await grantOf(auth0, rs.identifier, clientId);

    const name = str(b, "name", { max: 100 }) ?? client.name;
    const description =
      b.description === undefined ? (client.description ?? "") : (str(b, "description", { max: 140 }) ?? "");
    if (name !== client.name || description !== (client.description ?? ""))
      await auth0.call("PATCH", `clients/${encodeURIComponent(clientId)}`, { name, description });

    const permissions = strList(b, "permissions");
    if (permissions) {
      // Only what is being added is checked: taking a permission away is always allowed.
      const added = permissions.filter((p) => !(grant?.scope ?? []).includes(p));
      checkKnown(rs, added);
      checkWithheld(c, key, added);
      grant = grant
        ? await auth0.call<ClientGrant>("PATCH", `client-grants/${grant.id}`, { scope: permissions })
        : await auth0.call<ClientGrant>("POST", "client-grants", {
            client_id: clientId,
            audience: rs.identifier,
            scope: permissions,
          });
    }
    await audit(c, "service-account.update", "application", key, { clientId, name, description, permissions });
    return c.json(toAccount({ ...client, name, description }, grant));
  });

  /** Issues a new secret (the old one stops working at once) and returns it, the only time it is shown. */
  route.post("/:key/service-accounts/:clientId/rotate-secret", manage, async (c) => {
    const key = c.req.param("key");
    const clientId = c.req.param("clientId");
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    await findAccount(auth0, key, clientId);
    // Holding the secret is holding the account's permissions.
    checkWithheld(c, key, (await grantOf(auth0, rs.identifier, clientId))?.scope ?? []);
    const rotated = await auth0.call<{ client_secret: string }>(
      "POST",
      `clients/${encodeURIComponent(clientId)}/rotate-secret`,
    );
    await audit(c, "service-account.rotate-secret", "application", key, { clientId });
    return c.json(credentials(c, clientId, rotated.client_secret, rs.identifier));
  });

  /**
   * Clients of other applications that may call this one's API: a service account, the application
   * itself, or the application acting for its signed-in users. Each was given its permissions here
   * through an approved access request (src/api/routes/requests.ts).
   */
  route.get("/:key/external-access", guard(P.applicationsRead), async (c) => {
    const key = c.req.param("key");
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    const [clients, grants] = await Promise.all([auth0.clients(), auth0.clientGrants(rs.identifier)]);
    const out = [];
    for (const g of grants) {
      const client = clients.find((cl) => cl.client_id === g.client_id);
      if (!client) continue;
      const account = client.client_metadata?.[SERVICE_ACCOUNT_OF];
      const from = account ?? appOfClient(client);
      if (!from || from === key) continue;
      out.push({
        clientId: client.client_id,
        name: client.name,
        app: from,
        kind: subjectOf(g) === "user" ? "delegated" : "application",
        permissions: [...g.scope].sort(),
      });
    }
    return c.json(out.sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind)));
  });

  /**
   * Takes another application's client off this API. `?kind=delegated` removes what it may do for
   * its signed-in users; otherwise what it may do as itself. Tokens already issued run out on their own.
   */
  route.delete("/:key/external-access/:clientId", manage, async (c) => {
    const key = c.req.param("key");
    const clientId = c.req.param("clientId");
    const delegated = c.req.query("kind") === "delegated";
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    const grant = await grantOf(auth0, rs.identifier, clientId, delegated ? "user" : "client");
    const client = (await auth0.clients()).find((cl) => cl.client_id === clientId);
    const from = client?.client_metadata?.[SERVICE_ACCOUNT_OF] ?? (client && appOfClient(client));
    // Only another application's client: this one's own are managed above.
    if (!grant || !from || from === key)
      throw new HTTPException(404, { message: "No such access to this application" });
    await auth0.call("DELETE", `client-grants/${grant.id}`);
    await audit(c, "external-access.revoke", "application", key, {
      clientId,
      from,
      kind: delegated ? "delegated" : "client",
      permissions: grant.scope,
    });
    return c.body(null, 204);
  });

  /**
   * What this application's own client may call: other applications' APIs, as itself or for its
   * signed-in users (api-access.ts). Asked for on the Requests page.
   */
  route.get("/:key/api-access", guard(P.applicationsRead), async (c) => {
    const key = c.req.param("key");
    const auth0 = c.get("auth0");
    const { rs, client } = await findApp(auth0, key);
    return c.json({
      hasClient: Boolean(client),
      /** A client without a secret acts for its signed-in users only: it cannot call as itself. */
      public: client ? isPublicClient(clientTypeOf(client)) : false,
      clientId: client?.client_id ?? null,
      audience: rs.identifier,
      /** What the application may do on its own API as itself, without anyone signed in. */
      own: client ? [...((await grantOf(auth0, rs.identifier, client.client_id))?.scope ?? [])].sort() : [],
      /** Whether acting for signed-in users needs approval (Settings); otherwise Auth0 allows it to any application. */
      enforced: (await portalSettings(c.get("db"))).requireApiGrants,
      tokenUrl: `https://${c.env.AUTH0_LOGIN_DOMAIN}/oauth/token`,
      access: (
        await Promise.all(
          (
            await auth0.clients()
          )
            .filter((cl) => ownerAppOf(cl) === key)
            .map(async (cl) =>
              (
                await apiAccessOf(auth0, key, cl.client_id)
              ).map((a) => ({
                ...a,
                clientId: cl.client_id,
                client: cl.name,
              })),
            ),
        )
      ).flat(),
    });
  });

  /**
   * Sets what the application may do on its own API as itself (client id and secret, no one signed
   * in): what a service account used to be for. Body: { permissions }. None takes it away.
   */
  route.put("/:key/api-access/own", manage, async (c) => {
    const key = c.req.param("key");
    if (key === PORTAL_APP) bad("The portal has no client with a secret: use a service account");
    const permissions = [...new Set(strList(await jsonBody(c), "permissions") ?? [])].sort();
    const auth0 = c.get("auth0");
    const { rs, client } = await findApp(auth0, key);
    checkKnown(rs, permissions);
    const clientId = clientOr400(client, key).client_id;
    if (client && isPublicClient(clientTypeOf(client))) bad(PUBLIC_CANNOT);
    const grant = await grantOf(auth0, rs.identifier, clientId);
    if (!permissions.length) {
      if (grant) await auth0.call("DELETE", `client-grants/${grant.id}`);
    } else {
      await allowClientCredentials(auth0, clientId);
      await setGrant(auth0, rs.identifier, clientId, "client", permissions, grant);
    }
    await audit(c, "application.machine-access.set", "application", key, {
      clientId,
      permissions,
      before: [...(grant?.scope ?? [])].sort(),
    });
    return c.json({ own: permissions });
  });

  route.delete("/:key/service-accounts/:clientId", guard(P.applicationsWrite), async (c) => {
    const key = c.req.param("key");
    const clientId = c.req.param("clientId");
    const auth0 = c.get("auth0");
    const client = await findAccount(auth0, key, clientId);
    // Deleting the client also deletes its grants; tokens already issued stay valid until they expire.
    await auth0.call("DELETE", `clients/${encodeURIComponent(clientId)}`);
    await audit(c, "service-account.delete", "application", key, { clientId, name: client.name });
    return c.body(null, 204);
  });
}
