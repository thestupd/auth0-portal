/**
 * An application's clients: the Auth0 applications that sign people in to it or call as it.
 *
 * An application is one owner and one API (api://<key>), with as many clients as it has parts: a
 * web application, a single-page or native app, a machine client for a job or CI (policy.ts
 * ClientType). Sign-in clients carry client_metadata.app_identifier = <key>, which is what the
 * login action gates on; machine clients carry service_account_for = <key> (they were called
 * service accounts, and the ones made then are machine clients now).
 *
 * A client with a secret can be given some of the application's permissions as itself: a client
 * grant on the application's own API. What a client may do on other applications comes from an
 * approved access request (routes/requests.ts, api-access.ts).
 *
 * Managing clients is for the application's owner, or applications:write and roles:assign: giving
 * a client permissions is like granting a role. A machine client of the portal's own application
 * calls /api, so it can only be given portal permissions its maker holds, and its secret is only
 * for those who hold them too.
 */
import type { Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { P, PORTAL_APP, type PortalPermission } from "../shared/permissions";
import {
  allowClientCredentials,
  appOfClient,
  grantOf,
  MACHINE_CLIENT_OF,
  ownerAppOf,
  primaryClient,
  setGrant,
  subjectOf,
  syncOwnGrants,
} from "./api-access";
import { audit } from "./audit";
import type { Auth0, Client, ClientGrant, ResourceServer } from "./auth0";
import { type AppEnv, can } from "./context";
import { ownable, ownedAppKeys } from "./grants";
import {
  CLIENT_TYPES,
  type ClientType,
  clientTypeOf,
  clientTypeSettings,
  hasSecret,
  isPublicClient,
  OWNER_CLIENT_LIMIT,
  signsIn,
} from "./policy";
import { checkKnown, checkWithheld } from "./service-accounts";
import { bad, jsonBody, str, strList, urlList } from "./validate";

// A browser or device holds the refresh token of a public client: each is used once and replaced.
export const PUBLIC_REFRESH_TOKEN = {
  rotation_type: "rotating",
  expiration_type: "expiring",
  token_lifetime: 2592000,
  idle_token_lifetime: 1296000,
  infinite_token_lifetime: false,
  infinite_idle_token_lifetime: false,
  leeway: 0,
};

export type AppClient = {
  clientId: string;
  name: string;
  description: string;
  type: ClientType;
  /** The sign-in client made with the application: it carries the launch URL shown on My apps. */
  primary: boolean;
  callbacks: string[];
  logoutUrls: string[];
  /** What it may do on the application's own API as itself. */
  permissions: string[];
};

const FIELDS =
  "client_id,name,description,app_type,token_endpoint_auth_method,callbacks,allowed_logout_urls,client_metadata";

/** Creates a client of a type in Auth0. A sign-in client also gets the default sign-in connections. */
export async function makeClient(env: Env, auth0: Auth0, type: ClientType, body: Record<string, unknown>) {
  const client = await auth0.call<Client>("POST", "clients", {
    ...body,
    ...clientTypeSettings(type, (body.callbacks as string[] | undefined) ?? []),
    grant_types: type === "machine" ? ["client_credentials"] : ["authorization_code", "refresh_token"],
    oidc_conformant: true,
    jwt_configuration: type === "machine" ? { alg: "RS256" } : { alg: "RS256", lifetime_in_seconds: 36000 },
    ...(isPublicClient(type) ? { refresh_token: PUBLIC_REFRESH_TOKEN } : {}),
  });
  if (!signsIn(type)) return client;
  const wanted = env.AUTH0_DEFAULT_CONNECTIONS || "google-oauth2";
  const conns = await auth0.all<{ id: string; name: string }>(
    "connections?fields=id,name&include_fields=true",
    "connections",
  );
  for (const name of wanted
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const conn = conns.find((x) => x.name === name);
    if (conn)
      await auth0.call("PATCH", `connections/${conn.id}/clients`, [{ client_id: client.client_id, status: true }]);
  }
  return client;
}

/** One client of this application, read past the list cache; 404 for any other client (never touch those). */
export async function findAppClient(auth0: Auth0, key: string, clientId: string): Promise<Client> {
  const client = await auth0
    .call<Client>("GET", `clients/${encodeURIComponent(clientId)}?fields=${FIELDS}&include_fields=true`)
    .catch((e) => {
      if (e instanceof HTTPException && e.status === 404) return null;
      throw e;
    });
  if (!client || ownerAppOf(client) !== key) throw new HTTPException(404, { message: `Client ${clientId} not found` });
  return client;
}

const toView = (client: Client, primaryId: string | undefined, grant?: ClientGrant): AppClient => ({
  clientId: client.client_id,
  name: client.name,
  description: client.description ?? "",
  type: clientTypeOf(client),
  primary: client.client_id === primaryId,
  callbacks: client.callbacks ?? [],
  logoutUrls: client.allowed_logout_urls ?? [],
  permissions: [...(grant?.scope ?? [])].sort(),
});

export async function listAppClients(auth0: Auth0, key: string, audience: string): Promise<AppClient[]> {
  const [clients, grants] = await Promise.all([auth0.clients(), auth0.clientGrants(audience)]);
  const primaryId = primaryClient(clients, key)?.client_id;
  return clients
    .filter((c) => ownerAppOf(c) === key)
    .map((c) =>
      toView(
        c,
        primaryId,
        grants.find((g) => g.client_id === c.client_id && subjectOf(g) === "client"),
      ),
    )
    .sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
}

/**
 * Registers the client routes under /applications/:key/clients.
 * `findApp` is the applications route's lookup (404 when the application does not exist).
 */
export function clientRoutes(
  route: Hono<AppEnv>,
  findApp: (auth0: Auth0, key: string) => Promise<{ rs: ResourceServer; client?: Client }>,
) {
  const allowed = async (c: Context<AppEnv>, ...needed: PortalPermission[]) => {
    const key = c.req.param("key") as string;
    const caller = c.get("caller");
    return needed.every((p) => can(caller, p)) || (ownable(c.env, key) && (await ownedAppKeys(c)).includes(key));
  };
  const guard = (...needed: PortalPermission[]) =>
    createMiddleware<AppEnv>(async (c, next) => {
      if (!(await allowed(c, ...needed)))
        throw new HTTPException(403, { message: `You must own this application or hold ${needed.join(" and ")}` });
      await next();
    });
  const manage = guard(P.applicationsWrite, P.rolesAssign);

  /** Replaces what a client may do on the application's own API as itself. None takes it away. */
  async function setOwnPermissions(auth0: Auth0, rs: ResourceServer, client: Client, permissions: string[]) {
    const grant = await grantOf(auth0, rs.identifier, client.client_id);
    if (!permissions.length) {
      if (grant) await auth0.call("DELETE", `client-grants/${grant.id}`);
      return { before: grant?.scope ?? [], grant: undefined };
    }
    // A web application's client asks for tokens as itself only once it has something to ask for.
    if (clientTypeOf(client) === "web") await allowClientCredentials(auth0, client.client_id);
    return {
      before: grant?.scope ?? [],
      grant: await setGrant(auth0, rs.identifier, client.client_id, "client", permissions, grant),
    };
  }

  route.get("/:key/clients", guard(P.applicationsRead), async (c) => {
    const key = c.req.param("key");
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    return c.json(await listAppClients(auth0, key, rs.identifier));
  });

  /**
   * Adds a client. Body: { name, type, description?, callbacks?, logoutUrls?, permissions? }.
   * permissions (its own API, as itself) only for a type with a secret.
   */
  route.post("/:key/clients", manage, async (c) => {
    const key = c.req.param("key");
    const b = await jsonBody(c);
    const name = str(b, "name", { required: true, max: 100 }) as string;
    const type = str(b, "type", { required: true }) as ClientType;
    if (!CLIENT_TYPES.includes(type)) bad(`type must be one of ${CLIENT_TYPES.join(", ")}`);
    // People sign in to the portal through its own clients, which setup makes.
    if (key === PORTAL_APP && type !== "machine") bad("The portal's own application takes machine clients only");
    const description = str(b, "description", { max: 140 }) ?? "";
    const callbacks = signsIn(type) ? (urlList(b, "callbacks") ?? []) : [];
    const logoutUrls = signsIn(type) ? (urlList(b, "logoutUrls") ?? []) : [];
    const permissions = [...new Set(strList(b, "permissions") ?? [])].sort();
    if (permissions.length && !hasSecret(type))
      bad("A public client has no secret, so it cannot be given permissions as itself");
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    checkKnown(rs, permissions);
    checkWithheld(c, key, permissions);
    // Every client with a secret can draw on the tenant's monthly machine tokens.
    const existing = (await auth0.clients()).filter((cl) => ownerAppOf(cl) === key);
    if (!can(c.get("caller"), P.applicationsWrite) && existing.length >= OWNER_CLIENT_LIMIT)
      bad(`An application can have ${OWNER_CLIENT_LIMIT} clients. Delete one, or ask an administrator.`);
    if (existing.some((cl) => cl.name === name)) bad(`${key} already has a client named ${name}`);

    const client = await makeClient(c.env, auth0, type, {
      name,
      description,
      ...(signsIn(type) ? { callbacks, allowed_logout_urls: logoutUrls } : {}),
      client_metadata: signsIn(type) ? { app_identifier: key } : { [MACHINE_CLIENT_OF]: key },
    });
    let grant: ClientGrant | undefined;
    try {
      ({ grant } = await setOwnPermissions(auth0, rs, client, permissions));
      if (signsIn(type)) await syncOwnGrants(c.get("db"), auth0, rs);
    } catch (e) {
      // No half-made client: one without what it was asked to have would only confuse.
      await auth0.call("DELETE", `clients/${client.client_id}`).catch(() => {});
      throw e;
    }
    await audit(c, "client.create", "application", key, { clientId: client.client_id, name, type, permissions });
    return c.json(toView({ ...client, name, description }, undefined, grant), 201);
  });

  /** Edits a client. Body: { name?, description?, callbacks?, logoutUrls?, type? }. A machine client stays one. */
  route.patch("/:key/clients/:clientId", manage, async (c) => {
    const key = c.req.param("key");
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    const client = await findAppClient(auth0, key, c.req.param("clientId"));
    const was = clientTypeOf(client);
    const b = await jsonBody(c);
    const name = str(b, "name", { max: 100 }) || client.name;
    const description = str(b, "description", { max: 140 }) ?? client.description ?? "";
    const type = (str(b, "type") as ClientType | undefined) ?? was;
    if (!CLIENT_TYPES.includes(type)) bad(`type must be one of ${CLIENT_TYPES.join(", ")}`);
    if (type !== was && (!signsIn(was) || !signsIn(type)))
      bad("A machine client cannot become a sign-in client, or the other way round: make a new client");
    const callbacks = signsIn(type) ? (urlList(b, "callbacks") ?? client.callbacks ?? []) : [];
    const logoutUrls = signsIn(type) ? (urlList(b, "logoutUrls") ?? client.allowed_logout_urls ?? []) : [];

    let typed: Record<string, unknown> = {};
    if (type !== was) {
      if (isPublicClient(type)) {
        // Without a secret it can no longer call as itself: that has to be taken away first.
        const asItself = (
          await auth0.all<ClientGrant>(
            `client-grants?client_id=${encodeURIComponent(client.client_id)}`,
            "client_grants",
          )
        ).filter((g) => subjectOf(g) === "client");
        if (asItself.length)
          bad(
            `${name} may call ${asItself.map((g) => g.audience).join(", ")} as itself, which a client without a secret cannot do. Remove its permissions (and its access on other applications' pages) first.`,
          );
        typed = {
          ...clientTypeSettings(type, callbacks),
          grant_types: ["authorization_code", "refresh_token"],
          refresh_token: PUBLIC_REFRESH_TOKEN,
        };
      } else typed = clientTypeSettings(type, callbacks);
    } else if (type === "spa") typed = { web_origins: clientTypeSettings(type, callbacks).web_origins };
    await auth0.call("PATCH", `clients/${encodeURIComponent(client.client_id)}`, {
      name,
      description,
      ...(signsIn(type) ? { callbacks, allowed_logout_urls: logoutUrls } : {}),
      ...typed,
    });
    await audit(c, "client.update", "application", key, { clientId: client.client_id, name, type });
    const fresh = await listAppClients(auth0, key, rs.identifier);
    return c.json(fresh.find((x) => x.clientId === client.client_id));
  });

  /** Sets what a client may do on the application's own API as itself. Body: { permissions }. */
  route.put("/:key/clients/:clientId/permissions", manage, async (c) => {
    const key = c.req.param("key");
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    const client = await findAppClient(auth0, key, c.req.param("clientId"));
    const permissions = [...new Set(strList(await jsonBody(c), "permissions") ?? [])].sort();
    if (permissions.length && !hasSecret(clientTypeOf(client)))
      bad("A public client has no secret, so it cannot be given permissions as itself");
    checkKnown(rs, permissions);
    const current = (await grantOf(auth0, rs.identifier, client.client_id))?.scope ?? [];
    // Taking away a permission you do not hold is allowed; giving one is not.
    checkWithheld(
      c,
      key,
      permissions.filter((p) => !current.includes(p)),
    );
    const { before } = await setOwnPermissions(auth0, rs, client, permissions);
    await audit(c, "client.permissions.set", "application", key, {
      clientId: client.client_id,
      name: client.name,
      permissions,
      before: [...before].sort(),
    });
    return c.json({ permissions });
  });

  /** A client's secret, for a type that has one. Holding it is holding the client's permissions. */
  route.get("/:key/clients/:clientId/secret", manage, async (c) => {
    const key = c.req.param("key");
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    const client = await findAppClient(auth0, key, c.req.param("clientId"));
    if (!hasSecret(clientTypeOf(client))) bad("This client is public: it has no secret");
    checkWithheld(c, key, (await grantOf(auth0, rs.identifier, client.client_id))?.scope ?? []);
    const full = await auth0.call<{ client_secret: string }>(
      "GET",
      `clients/${encodeURIComponent(client.client_id)}?fields=client_secret&include_fields=true`,
    );
    await audit(c, "client.secret.view", "application", key, { clientId: client.client_id, name: client.name });
    return c.json({
      clientId: client.client_id,
      clientSecret: full.client_secret,
      tokenUrl: `https://${c.env.AUTH0_LOGIN_DOMAIN}/oauth/token`,
      audience: rs.identifier,
    });
  });

  /** Issues a new secret (the old one stops working at once) and returns it. */
  route.post("/:key/clients/:clientId/rotate-secret", manage, async (c) => {
    const key = c.req.param("key");
    const auth0 = c.get("auth0");
    const { rs } = await findApp(auth0, key);
    const client = await findAppClient(auth0, key, c.req.param("clientId"));
    if (!hasSecret(clientTypeOf(client))) bad("This client is public: it has no secret");
    checkWithheld(c, key, (await grantOf(auth0, rs.identifier, client.client_id))?.scope ?? []);
    const rotated = await auth0.call<{ client_secret: string }>(
      "POST",
      `clients/${encodeURIComponent(client.client_id)}/rotate-secret`,
    );
    await audit(c, "client.rotate-secret", "application", key, { clientId: client.client_id, name: client.name });
    return c.json({
      clientId: client.client_id,
      clientSecret: rotated.client_secret,
      tokenUrl: `https://${c.env.AUTH0_LOGIN_DOMAIN}/oauth/token`,
      audience: rs.identifier,
    });
  });

  /** Deletes a client and, with it, every grant it holds. Tokens already issued run out on their own. */
  route.delete("/:key/clients/:clientId", manage, async (c) => {
    const key = c.req.param("key");
    const auth0 = c.get("auth0");
    await findApp(auth0, key);
    const client = await findAppClient(auth0, key, c.req.param("clientId"));
    await auth0.call("DELETE", `clients/${encodeURIComponent(client.client_id)}`);
    await audit(c, "client.delete", "application", key, {
      clientId: client.client_id,
      name: client.name,
      type: clientTypeOf(client),
      signIn: Boolean(appOfClient(client)),
    });
    return c.body(null, 204);
  });
}
