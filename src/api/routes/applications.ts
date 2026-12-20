import { eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { applicationOwners } from "../../db";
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
import { audit } from "../audit";
import type { Auth0, Client, ResourceServer, Scope } from "../auth0";
import { type AppEnv, can, requirePermission } from "../context";
import { ownable, ownedAppKeys } from "../grants";
import { roleAudiences } from "../policy";
import { reconcileUsers, rolesGranting, usersOfRoles } from "../reconcile";
import { dropGrantedPermission, serviceAccountIds, serviceAccountRoutes } from "../service-accounts";
import { bad, jsonBody, str, urlList } from "../validate";
import { toActivity } from "./users";

export type Application = {
  key: string;
  name: string;
  audience: string;
  permissions: Scope[];
  builtIn: boolean;
  client: {
    clientId: string;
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

type ClientFields = { description?: string; launchUrl?: string; callbacks?: string[]; logoutUrls?: string[] };

const clientBody = (key: string, name: string, f: ClientFields) => ({
  name,
  description: f.description ?? "",
  callbacks: f.callbacks ?? [],
  allowed_logout_urls: f.logoutUrls ?? [],
  client_metadata: { app_identifier: key, launch_url: f.launchUrl ?? "" },
});

async function createClient(env: Env, auth0: Auth0, key: string, name: string, f: ClientFields) {
  const client = await auth0.call<Client>("POST", "clients", {
    ...clientBody(key, name, f),
    app_type: "regular_web",
    grant_types: ["authorization_code", "refresh_token"],
    oidc_conformant: true,
    jwt_configuration: { alg: "RS256", lifetime_in_seconds: 36000 },
    token_endpoint_auth_method: "client_secret_post",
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

/** An application is readable with applications:read, and by its owner. */
async function assertCanView(c: Context<AppEnv>, key: string) {
  if (can(c.get("caller"), P.applicationsRead)) return;
  if (!(await ownedAppKeys(c)).includes(key))
    throw new HTTPException(403, { message: "Missing permission: applications:read" });
}

/** Every application with applications:read; without it, the ones the caller owns. */
route.get("/", async (c) => {
  const apps = await listApplications(c.get("auth0"));
  if (can(c.get("caller"), P.applicationsRead)) return c.json(apps);
  const owned = new Set(await ownedAppKeys(c));
  if (!owned.size) throw new HTTPException(403, { message: "Missing permission: applications:read" });
  return c.json(apps.filter((a) => owned.has(a.key)));
});

route.get("/:key", async (c) => {
  const key = c.req.param("key");
  await assertCanView(c, key);
  const { rs, client } = await findApp(c.get("auth0"), key);
  return c.json(toApp(rs, client));
});

route.post("/", requirePermission(P.applicationsWrite), async (c) => {
  const b = await jsonBody(c);
  const key = str(b, "key", { required: true, pattern: SLUG }) as string;
  const name = str(b, "name", { required: true, max: 100 }) as string;
  const withClient = b.createClient === true;
  const fields = {
    description: str(b, "description", { max: 140 }),
    launchUrl: urlList({ u: b.launchUrl ? [b.launchUrl] : [] }, "u")?.[0],
    callbacks: urlList(b, "callbacks"),
    logoutUrls: urlList(b, "logoutUrls"),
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
    // First-party apps: no consent screen.
    skip_consent_for_verifiable_first_party_clients: true,
    scopes: [{ value: ACCESS_PERMISSION, description: `Sign in to ${name}` }],
  });
  const client = withClient ? await createClient(c.env, auth0, key, name, fields) : undefined;
  await audit(c, "application.create", "application", key, { name, client: client?.client_id });
  return c.json(toApp(rs, client), 201);
});

route.patch("/:key", requirePermission(P.applicationsWrite), async (c) => {
  const key = c.req.param("key");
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
  };
  if (client) {
    await auth0.call("PATCH", `clients/${client.client_id}`, clientBody(key, name, fields));
  } else if (b.createClient === true) {
    await createClient(c.env, auth0, key, name, fields);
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
  const affected = await usersOfRoles(db, await rolesGranting(auth0, rs.identifier));
  if (client) await auth0.call("DELETE", `clients/${client.client_id}`);
  // Its service accounts go too: without the API they could do nothing, and a stray machine
  // credential would come back to life if an application with the same key were made again.
  const serviceAccounts = await serviceAccountIds(auth0, key);
  for (const id of serviceAccounts) await auth0.call("DELETE", `clients/${encodeURIComponent(id)}`);
  await auth0.call("DELETE", `resource-servers/${rs.id}`);
  // Its owner goes with it: an application made again with the same key starts without one.
  await db.delete(applicationOwners).where(eq(applicationOwners.appKey, key));
  const failed = await reconcileUsers(db, auth0, affected);
  await audit(c, "application.delete", "application", key, {
    reconciled: affected.length,
    failed,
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

route.get("/:key/secret", requirePermission(P.applicationsWrite), async (c) => {
  const key = c.req.param("key");
  const { client } = await findApp(c.get("auth0"), key);
  if (!client) return bad("This application has no sign-in client");
  const full = await c
    .get("auth0")
    .call<{ client_secret: string }>("GET", `clients/${client.client_id}?fields=client_secret&include_fields=true`);
  await audit(c, "application.secret.view", "application", key);
  return c.json({ clientId: client.client_id, clientSecret: full.client_secret });
});

// --- permissions ---
route.post("/:key/permissions", requirePermission(P.applicationsWrite), async (c) => {
  const key = c.req.param("key");
  const b = await jsonBody(c);
  const value = str(b, "value", { required: true, pattern: PERMISSION_VALUE }) as string;
  const description = str(b, "description", { max: 140 }) ?? value;
  const auth0 = c.get("auth0");
  const { rs } = await findApp(auth0, key);
  const scopes = rs.scopes ?? [];
  if (scopes.some((s) => s.value === value)) bad(`Permission ${value} already exists`);
  await auth0.call("PATCH", `resource-servers/${rs.id}`, { scopes: [...scopes, { value, description }] });
  await audit(c, "permission.create", "application", key, { value, description });
  return c.json({ value, description }, 201);
});

route.delete("/:key/permissions/:value", requirePermission(P.applicationsWrite), async (c) => {
  const key = c.req.param("key");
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

// --- owner and roles ---
// A role belongs to the application its permissions come from; the application's owner gives its
// roles to groups and users and takes them away (src/api/grants.ts).

/** The application's roles. `shared` marks a role that also holds permissions of another application. */
route.get("/:key/roles", async (c) => {
  const key = c.req.param("key");
  // Role names are for roles:read; the owner sees the roles of the application they own.
  if (!can(c.get("caller"), P.rolesRead) || !can(c.get("caller"), P.applicationsRead)) {
    if (!(await ownedAppKeys(c)).includes(key))
      throw new HTTPException(403, { message: "Missing permission: roles:read" });
  }
  const auth0 = c.get("auth0");
  const { rs } = await findApp(auth0, key);
  const out: { id: string; name: string; description: string; shared: boolean }[] = [];
  for (const r of await auth0.roles()) {
    const audiences = roleAudiences(await auth0.rolePermissions(r.id));
    if (audiences.includes(rs.identifier))
      out.push({ id: r.id, name: r.name, description: r.description ?? "", shared: audiences.length > 1 });
  }
  return c.json(out.sort((a, b) => a.name.localeCompare(b.name)));
});

/** The application's owner, or null. */
route.get("/:key/owner", async (c) => {
  const key = c.req.param("key");
  await assertCanView(c, key);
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

/**
 * Naming the owner hands out the right to give this application's roles, so it needs what the right
 * itself needs (roles:assign) on top of applications:write, as service accounts do.
 */
const manageOwner = requirePermission(P.applicationsWrite, P.rolesAssign);

/**
 * Makes the person with this (verified) email the owner, in place of the current one: an
 * application has one owner. Body: { email: string }.
 */
route.put("/:key/owner", manageOwner, async (c) => {
  const key = c.req.param("key");
  const auth0 = c.get("auth0");
  await findApp(auth0, key);
  if (!ownable(c.env, key))
    bad("The portal's own application has no owner: its roles are given by people with roles:assign");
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
