import { and, eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { accessRequests, applicationOwners, groupRoles, roleApplications, userRoles } from "../../db";
import {
  ACCESS_PERMISSION,
  AUDIENCE_PREFIX,
  audienceOf,
  P,
  PERMISSION_VALUE,
  PORTAL_APP,
  PORTAL_PERMISSIONS,
  SLUG,
} from "../../shared/permissions";
import { subjectOf, syncOwnGrant } from "../api-access";
import { audit } from "../audit";
import type { Auth0, Client, ClientGrant, ResourceServer, Scope } from "../auth0";
import { type AppEnv, can, requirePermission } from "../context";
import { assertManagesApp, assertViewsApp, managesApp, ownable, ownedAppKeys, roleAppKey } from "../grants";
import {
  CLIENT_TYPES,
  type ClientType,
  clientTypeOf,
  clientTypeSettings,
  isPublicClient,
  RESERVED_APP_KEYS,
} from "../policy";
import { assertSelfService, portalSettings } from "../portal-settings";
import { reconcileUsers, rolesGranting, usersOfRoles } from "../reconcile";
import { assignRole, createRole, deleteRole, roleDetail, unassignRole, updateRole } from "../role-ops";
import { dropGrantedPermission, serviceAccountIds, serviceAccountRoutes } from "../service-accounts";
import { tokenLifetimeSeconds } from "../usage";
import { bad, jsonBody, str, urlList } from "../validate";
import { groupNames } from "./groups";
import { toActivity } from "./users";

export type Application = {
  key: string;
  name: string;
  audience: string;
  permissions: Scope[];
  builtIn: boolean;
  client: {
    clientId: string;
    /** web keeps a secret; spa and native are public and cannot call anything as themselves. */
    type: ClientType;
    description: string;
    launchUrl: string;
    callbacks: string[];
    logoutUrls: string[];
  } | null;
};

const toApp = (rs: ResourceServer, client?: Client): Application => {
  const key = rs.identifier.slice(AUDIENCE_PREFIX.length);
  return {
    key,
    name: rs.name,
    audience: rs.identifier,
    permissions: rs.scopes ?? [],
    builtIn: key === PORTAL_APP,
    client: client
      ? {
          clientId: client.client_id,
          type: clientTypeOf(client),
          description: client.description ?? "",
          launchUrl: client.client_metadata?.launch_url ?? "",
          callbacks: client.callbacks ?? [],
          logoutUrls: client.allowed_logout_urls ?? [],
        }
      : null,
  };
};

export async function listApplications(auth0: Auth0): Promise<Application[]> {
  const [servers, clients] = await Promise.all([auth0.resourceServers(), auth0.clients()]);
  return servers
    .filter((s) => s.identifier.startsWith(AUDIENCE_PREFIX))
    .map((s) => {
      const key = s.identifier.slice(AUDIENCE_PREFIX.length);
      return toApp(
        s,
        clients.find((c) => c.client_metadata?.app_identifier === key),
      );
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function findApp(auth0: Auth0, key: string) {
  const servers = await auth0.resourceServers();
  const rs = servers.find((s) => s.identifier === audienceOf(key));
  if (!rs) throw new HTTPException(404, { message: `Application ${key} not found` });
  const client = (await auth0.clients()).find((c) => c.client_metadata?.app_identifier === key);
  return { rs, client };
}

type ClientFields = {
  description?: string;
  launchUrl?: string;
  callbacks?: string[];
  logoutUrls?: string[];
  type?: ClientType;
};

/** The client type asked for, when one was. */
function clientTypeIn(b: Record<string, unknown>): ClientType | undefined {
  if (b.clientType === undefined) return undefined;
  if (!CLIENT_TYPES.includes(b.clientType as ClientType)) bad(`clientType must be one of ${CLIENT_TYPES.join(", ")}`);
  return b.clientType as ClientType;
}

// A browser or device holds the refresh token of a public client: each is used once and replaced.
const PUBLIC_REFRESH_TOKEN = {
  rotation_type: "rotating",
  expiration_type: "expiring",
  token_lifetime: 2592000,
  idle_token_lifetime: 1296000,
  infinite_token_lifetime: false,
  infinite_idle_token_lifetime: false,
  leeway: 0,
};

const clientBody = (key: string, name: string, f: ClientFields) => ({
  name,
  description: f.description ?? "",
  callbacks: f.callbacks ?? [],
  allowed_logout_urls: f.logoutUrls ?? [],
  client_metadata: { app_identifier: key, launch_url: f.launchUrl ?? "" },
});

async function createClient(env: Env, auth0: Auth0, key: string, name: string, f: ClientFields) {
  const type = f.type ?? "web";
  const client = await auth0.call<Client>("POST", "clients", {
    ...clientBody(key, name, f),
    ...clientTypeSettings(type, f.callbacks ?? []),
    grant_types: ["authorization_code", "refresh_token"],
    oidc_conformant: true,
    jwt_configuration: { alg: "RS256", lifetime_in_seconds: 36000 },
    ...(isPublicClient(type) ? { refresh_token: PUBLIC_REFRESH_TOKEN } : {}),
  });
  // Enable the default sign-in connections for the new client.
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

const route = new Hono<AppEnv>();

/** Every application with applications:read; without it, the ones the caller owns. */
route.get("/", async (c) => {
  const apps = await listApplications(c.get("auth0"));
  if (can(c.get("caller"), P.applicationsRead)) return c.json(apps);
  const owned = new Set(await ownedAppKeys(c));
  // Someone who may register an application sees the (still empty) list of their own.
  if (!owned.size && !(await portalSettings(c.get("db"))).selfServiceApplications)
    throw new HTTPException(403, { message: "Missing permission: applications:read" });
  return c.json(apps.filter((a) => owned.has(a.key)));
});

route.get("/:key", async (c) => {
  const key = c.req.param("key");
  await assertViewsApp(c, key);
  const { rs, client } = await findApp(c.get("auth0"), key);
  return c.json(toApp(rs, client));
});

/**
 * Creates an application; whoever does owns it. For applications:write, and, when the portal's
 * settings allow it, for any member registering their own (within the limit per member).
 */
route.post("/", async (c) => {
  const member = !can(c.get("caller"), P.applicationsWrite);
  if (member) {
    const owned = await c
      .get("db")
      .select({ appKey: applicationOwners.appKey })
      .from(applicationOwners)
      .where(eq(applicationOwners.userId, c.get("caller").sub));
    await assertSelfService(c, "applications", owned.length);
  }
  const b = await jsonBody(c);
  const key = str(b, "key", { required: true, pattern: SLUG }) as string;
  if (member && RESERVED_APP_KEYS.includes(key)) bad(`The key ${key} is reserved. Choose another.`);
  const name = str(b, "name", { required: true, max: 100 }) as string;
  const withClient = b.createClient === true;
  const fields = {
    description: str(b, "description", { max: 140 }),
    launchUrl: urlList({ u: b.launchUrl ? [b.launchUrl] : [] }, "u")?.[0],
    callbacks: urlList(b, "callbacks"),
    logoutUrls: urlList(b, "logoutUrls"),
    type: clientTypeIn(b),
  };
  const auth0 = c.get("auth0");
  if ((await auth0.resourceServers()).some((s) => s.identifier === audienceOf(key)))
    bad(`Application ${key} already exists`);

  const rs = await auth0.call<ResourceServer>("POST", "resource-servers", {
    name,
    identifier: audienceOf(key),
    signing_alg: "RS256",
    enforce_policies: true,
    token_dialect: "access_token_authz",
    // Long-lived by default, so machine callers use few of the tenant's monthly tokens (usage.ts).
    token_lifetime: await tokenLifetimeSeconds(c.get("db")),
    // First-party apps: no consent screen.
    skip_consent_for_verifiable_first_party_clients: true,
    scopes: [{ value: ACCESS_PERMISSION, description: `Sign in to ${name}` }],
  });
  const client = withClient ? await createClient(c.env, auth0, key, name, fields) : undefined;
  // New APIs follow the setting at once; the hourly job would only get to them later.
  if ((await portalSettings(c.get("db"))).requireApiGrants) {
    await syncOwnGrant(c.get("db"), auth0, rs, client?.client_id);
    await auth0.call("PATCH", `resource-servers/${rs.id}`, {
      subject_type_authorization: { user: { policy: "require_client_grant" } },
    });
  }
  // Whoever creates an application owns it, until someone with applications:write names another owner.
  const caller = c.get("caller");
  const ownerId = caller.service ? null : caller.sub;
  if (ownerId)
    await c
      .get("db")
      .insert(applicationOwners)
      .values({ appKey: key, userId: ownerId })
      .onConflictDoUpdate({ target: applicationOwners.appKey, set: { userId: ownerId } });
  await audit(c, "application.create", "application", key, { name, client: client?.client_id, owner: ownerId });
  return c.json(toApp(rs, client), 201);
});

/** Edits the application. For applications:write and for its owner; the owner is changed with PUT /:key/owner. */
route.patch("/:key", async (c) => {
  const key = c.req.param("key");
  await assertManagesApp(c, key);
  const b = await jsonBody(c);
  const auth0 = c.get("auth0");
  const { rs, client } = await findApp(auth0, key);
  const name = str(b, "name", { max: 100 }) ?? rs.name;
  if (name !== rs.name) await auth0.call("PATCH", `resource-servers/${rs.id}`, { name });

  const fields = {
    description: str(b, "description", { max: 140 }) ?? client?.description ?? "",
    launchUrl:
      b.launchUrl === undefined
        ? client?.client_metadata?.launch_url
        : urlList({ u: b.launchUrl ? [b.launchUrl] : [] }, "u")?.[0],
    callbacks: urlList(b, "callbacks") ?? client?.callbacks,
    logoutUrls: urlList(b, "logoutUrls") ?? client?.allowed_logout_urls,
    type: clientTypeIn(b),
  };
  if (client) {
    const was = clientTypeOf(client);
    const type = fields.type ?? was;
    let typed = {};
    if (type !== was) {
      if (isPublicClient(type)) {
        // Without a secret it can no longer call as itself: take that away first, here and at Auth0.
        const asItself = (
          await auth0.all<ClientGrant>(
            `client-grants?client_id=${encodeURIComponent(client.client_id)}`,
            "client_grants",
          )
        ).filter((g) => subjectOf(g) === "client");
        if (asItself.length)
          bad(
            `${name} may call ${asItself.map((g) => g.audience).join(", ")} as itself, which a client without a secret cannot do. Remove that under API access (and on the other applications' pages) first.`,
          );
        typed = {
          ...clientTypeSettings(type, fields.callbacks ?? []),
          grant_types: ["authorization_code", "refresh_token"],
          refresh_token: PUBLIC_REFRESH_TOKEN,
        };
      } else typed = clientTypeSettings(type, fields.callbacks ?? []);
    } else if (type === "spa") typed = { web_origins: clientTypeSettings(type, fields.callbacks ?? []).web_origins };
    await auth0.call("PATCH", `clients/${client.client_id}`, { ...clientBody(key, name, fields), ...typed });
  } else if (b.createClient === true) {
    const made = await createClient(c.env, auth0, key, name, fields);
    await syncOwnGrant(c.get("db"), auth0, rs, made.client_id);
  }
  await audit(c, "application.update", "application", key, { name, ...fields });
  const fresh = await findApp(auth0, key);
  return c.json(toApp(fresh.rs, fresh.client));
});

route.delete("/:key", requirePermission(P.applicationsWrite), async (c) => {
  const key = c.req.param("key");
  if (key === PORTAL_APP) bad("The portal's own application cannot be deleted");
  const auth0 = c.get("auth0");
  const { rs, client } = await findApp(auth0, key);
  // Deleting the API also removes its permissions from every role; whoever
  // could open the app loses it from app_metadata.apps on reconcile.
  const db = c.get("db");
  const affected = await usersOfRoles(db, [
    ...(await rolesGranting(auth0, rs.identifier)),
    ...(await db.select().from(roleApplications).where(eq(roleApplications.appKey, key))).map((r) => r.roleId),
  ]);
  if (client) await auth0.call("DELETE", `clients/${client.client_id}`);
  // Its service accounts go too: without the API they could do nothing, and a stray machine
  // credential would come back to life if an application with the same key were made again.
  const serviceAccounts = await serviceAccountIds(auth0, key);
  for (const id of serviceAccounts) await auth0.call("DELETE", `clients/${encodeURIComponent(id)}`);
  await auth0.call("DELETE", `resource-servers/${rs.id}`);
  // Its own roles go with it (they hold nothing else), and so does its owner: an application made
  // again with the same key starts with neither.
  const ownRoles = (await db.select().from(roleApplications).where(eq(roleApplications.appKey, key))).map(
    (r) => r.roleId,
  );
  for (const roleId of ownRoles) {
    await db.batch([
      db.delete(groupRoles).where(eq(groupRoles.roleId, roleId)),
      db.delete(userRoles).where(eq(userRoles.roleId, roleId)),
      db.delete(roleApplications).where(eq(roleApplications.roleId, roleId)),
      db.delete(accessRequests).where(and(eq(accessRequests.roleId, roleId), eq(accessRequests.status, "pending"))),
    ]);
    await auth0.call("DELETE", `roles/${roleId}`).catch(() => null); // already gone in Auth0: fine
  }
  await db.delete(applicationOwners).where(eq(applicationOwners.appKey, key));
  const failed = await reconcileUsers(db, auth0, affected);
  await audit(c, "application.delete", "application", key, {
    reconciled: affected.length,
    failed,
    roles: ownRoles.length,
    serviceAccounts: serviceAccounts.length,
  });
  return failed.length ? c.json({ failed }, 207) : c.body(null, 204);
});

/** Recent sign-ins to this application's client (who, when, outcome). */
route.get("/:key/activity", requirePermission(P.applicationsRead, P.usersRead), async (c) => {
  const auth0 = c.get("auth0");
  const { client } = await findApp(auth0, c.req.param("key"));
  return c.json(client ? toActivity(await auth0.clientLogs(client.client_id)) : []);
});

route.get("/:key/secret", async (c) => {
  const key = c.req.param("key");
  await assertManagesApp(c, key);
  const { client } = await findApp(c.get("auth0"), key);
  if (!client) return bad("This application has no sign-in client");
  if (isPublicClient(clientTypeOf(client))) return bad("This application's client is public: it has no secret to use");
  const full = await c
    .get("auth0")
    .call<{ client_secret: string }>("GET", `clients/${client.client_id}?fields=client_secret&include_fields=true`);
  await audit(c, "application.secret.view", "application", key);
  return c.json({ clientId: client.client_id, clientSecret: full.client_secret });
});

// --- permissions ---
route.post("/:key/permissions", async (c) => {
  const key = c.req.param("key");
  await assertManagesApp(c, key);
  const b = await jsonBody(c);
  const value = str(b, "value", { required: true, pattern: PERMISSION_VALUE }) as string;
  const description = str(b, "description", { max: 140 }) ?? value;
  const auth0 = c.get("auth0");
  const { rs, client } = await findApp(auth0, key);
  const scopes = rs.scopes ?? [];
  if (scopes.some((s) => s.value === value)) bad(`Permission ${value} already exists`);
  const next = [...scopes, { value, description }];
  await auth0.call("PATCH", `resource-servers/${rs.id}`, { scopes: next });
  // While grants are demanded, the application's own sign-in must be able to ask for the new permission.
  await syncOwnGrant(c.get("db"), auth0, { ...rs, scopes: next }, client?.client_id);
  await audit(c, "permission.create", "application", key, { value, description });
  return c.json({ value, description }, 201);
});

route.delete("/:key/permissions/:value", async (c) => {
  const key = c.req.param("key");
  await assertManagesApp(c, key);
  const value = c.req.param("value");
  if (value === ACCESS_PERMISSION) bad("The built-in access permission cannot be deleted");
  if (key === PORTAL_APP && PORTAL_PERMISSIONS.some((p) => p.value === value))
    bad("Built-in portal permissions cannot be deleted");
  const auth0 = c.get("auth0");
  const { rs } = await findApp(auth0, key);
  const scopes = (rs.scopes ?? []).filter((s) => s.value !== value);
  if (scopes.length === (rs.scopes ?? []).length)
    throw new HTTPException(404, { message: `Permission ${value} not found` });
  await dropGrantedPermission(auth0, rs.identifier, value);
  await auth0.call("PATCH", `resource-servers/${rs.id}`, { scopes });
  await audit(c, "permission.delete", "application", key, { value });
  return c.body(null, 204);
});

// --- the application's roles ---
// A role made here belongs to the application and holds its permissions only. Everything below is
// for applications:write and for the application's owner, who needs no roles:* permission for it
// (src/api/grants.ts). A role is always checked to belong to the application in the path, so an
// owner never reaches another application's roles.

/** 404 unless the role belongs to this application. */
async function assertRoleOfApp(c: Context<AppEnv>, key: string, roleId: string) {
  if ((await roleAppKey(c, roleId)) !== key)
    throw new HTTPException(404, { message: `That role does not belong to application ${key}` });
}

route.get("/:key/roles", async (c) => {
  const key = c.req.param("key");
  await assertViewsApp(c, key);
  const auth0 = c.get("auth0");
  await findApp(auth0, key);
  const ids = new Set(
    (await c.get("db").select().from(roleApplications).where(eq(roleApplications.appKey, key))).map((r) => r.roleId),
  );
  return c.json(
    (await auth0.roles())
      .filter((r) => ids.has(r.id))
      .map((r) => ({ id: r.id, name: r.name, description: r.description ?? "" }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
});

/** Body: { name, description?, permissions? } (this application's permissions). */
route.post("/:key/roles", async (c) => {
  const key = c.req.param("key");
  await assertManagesApp(c, key);
  return c.json(await createRole(c, await jsonBody(c), key), 201);
});

route.get("/:key/roles/:roleId", async (c) => {
  const key = c.req.param("key");
  const roleId = c.req.param("roleId");
  await assertViewsApp(c, key);
  await assertRoleOfApp(c, key, roleId);
  const manages = await managesApp(c, key);
  return c.json(await roleDetail(c, roleId, { canEdit: manages, canGrant: manages }));
});

route.patch("/:key/roles/:roleId", async (c) => {
  const key = c.req.param("key");
  const roleId = c.req.param("roleId");
  await assertManagesApp(c, key);
  await assertRoleOfApp(c, key, roleId);
  return c.json(await updateRole(c, roleId, await jsonBody(c), { rescope: false }));
});

route.delete("/:key/roles/:roleId", async (c) => {
  const key = c.req.param("key");
  const roleId = c.req.param("roleId");
  await assertManagesApp(c, key);
  await assertRoleOfApp(c, key, roleId);
  const failed = await deleteRole(c, roleId);
  return failed.length ? c.json({ failed }, 207) : c.body(null, 204);
});

/** Gives the role to one group or one person (role-ops.assignRole). */
route.post("/:key/roles/:roleId/assignments", async (c) => {
  const key = c.req.param("key");
  const roleId = c.req.param("roleId");
  await assertManagesApp(c, key);
  await assertRoleOfApp(c, key, roleId);
  return c.json(await assignRole(c, roleId), 201);
});

route.delete("/:key/roles/:roleId/assignments", async (c) => {
  const key = c.req.param("key");
  const roleId = c.req.param("roleId");
  await assertManagesApp(c, key);
  await assertRoleOfApp(c, key, roleId);
  const failed = await unassignRole(c, roleId);
  return failed.length ? c.json({ failed }, 207) : c.body(null, 204);
});

/** Every group's id and name, for choosing the group to give one of the application's roles to. */
route.get("/:key/assignable-groups", async (c) => {
  await assertManagesApp(c, c.req.param("key"));
  return c.json(await groupNames(c.get("db")));
});

// --- owner ---

/** The application's owner, or null. */
route.get("/:key/owner", async (c) => {
  const key = c.req.param("key");
  await assertViewsApp(c, key);
  const auth0 = c.get("auth0");
  await findApp(auth0, key);
  const row = await c.get("db").query.applicationOwners.findFirst({ where: eq(applicationOwners.appKey, key) });
  if (!row) return c.json(null);
  const u = (await auth0.usersById([row.userId])).get(row.userId);
  return c.json({
    userId: row.userId,
    email: u?.email ?? null,
    name: u?.name ?? null,
    picture: u?.picture ?? null,
    addedAt: row.addedAt,
  });
});

/** The owner is named and changed with applications:write; an owner cannot give their application away. */
const manageOwner = requirePermission(P.applicationsWrite);

/**
 * Makes the person with this (verified) email the owner, in place of the current one: an
 * application has one owner. Body: { email: string }.
 */
route.put("/:key/owner", manageOwner, async (c) => {
  const key = c.req.param("key");
  const auth0 = c.get("auth0");
  await findApp(auth0, key);
  if (!ownable(c.env, key))
    bad("The portal's own application has no owner: it is managed with the portal's permissions");
  const email = (str(await jsonBody(c), "email", { required: true, max: 254 }) as string).toLowerCase();
  const found = (await auth0.usersByEmail(email)).filter((u) => u.email_verified);
  if (!found.length) bad(`No account with the verified email ${email}. They need to sign in once first.`);
  if (found.length > 1) bad(`Several accounts use ${email}. Link them on the user page first, then try again.`);
  const userId = found[0].user_id;
  const db = c.get("db");
  const before = await db.query.applicationOwners.findFirst({ where: eq(applicationOwners.appKey, key) });
  if (before?.userId !== userId) {
    await db
      .insert(applicationOwners)
      .values({ appKey: key, userId })
      .onConflictDoUpdate({
        target: applicationOwners.appKey,
        set: { userId, addedAt: sql`(current_timestamp)` },
      });
    await audit(c, "application.owner.set", "application", key, { userId, email, replaced: before?.userId ?? null });
  }
  return c.json({ userId });
});

route.delete("/:key/owner", manageOwner, async (c) => {
  const key = c.req.param("key");
  const removed = await c
    .get("db")
    .delete(applicationOwners)
    .where(eq(applicationOwners.appKey, key))
    .returning({ userId: applicationOwners.userId });
  if (!removed.length) throw new HTTPException(404, { message: "This application has no owner" });
  await audit(c, "application.owner.remove", "application", key, { userId: removed[0].userId });
  return c.body(null, 204);
});

serviceAccountRoutes(route, findApp);

export default route;
