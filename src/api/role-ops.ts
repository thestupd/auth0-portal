/**
 * What can be done to a role, shared by the two places it is done from:
 *
 *   /api/roles/...                    any role, with roles:read, roles:write and roles:assign
 *   /api/applications/:key/roles/...  the application's own roles, with applications:write or as
 *                                     the application's owner (src/api/grants.ts)
 *
 * The routes decide who may; these functions do the work and keep the rules that hold for both:
 * an application role holds its own application's permissions only, and nobody passes on portal
 * permissions they do not hold.
 */
import { and, asc, eq } from "drizzle-orm";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { accessRequests, groupRoles, groups, roleApplications, userRoles } from "../db";
import { AUDIENCE_PREFIX, audienceOf, PORTAL_APP, ROLE_NAME } from "../shared/permissions";
import { audit } from "./audit";
import type { Auth0, RolePermission } from "./auth0";
import type { AppEnv } from "./context";
import { appKeyOf, assertMayGrantRoles, assertMayPassOn, ownable, roleAppKey } from "./grants";
import { parseExpiry, scopedRoleProblem } from "./policy";
import { groupMemberIds, reconcileUser, reconcileUsers, usersOfRoles } from "./reconcile";
import { bad, bool, jsonBody, str } from "./validate";

export const ADMIN_ROLE = "IAM Administrator";

/** `{ app, value }` pairs, the API shape for a permission. */
type PermRef = { app: string; value: string };

async function parsePermissions(auth0: Auth0, raw: unknown): Promise<RolePermission[]> {
  if (!Array.isArray(raw)) return bad("permissions must be a list of { app, value }");
  const servers = (await auth0.resourceServers()).filter((s) => s.identifier.startsWith(AUDIENCE_PREFIX));
  const out: RolePermission[] = [];
  for (const p of raw as PermRef[]) {
    const rs = servers.find((s) => s.identifier === audienceOf(String(p?.app)));
    if (!rs) return bad(`Unknown application ${p?.app}`);
    if (!(rs.scopes ?? []).some((s) => s.value === p.value)) bad(`Unknown permission ${p.app}/${p.value}`);
    out.push({ resource_server_identifier: rs.identifier, permission_name: p.value });
  }
  return out;
}

const key = (p: RolePermission) => `${p.resource_server_identifier} ${p.permission_name}`;

/** An application that roles can belong to: it exists and is not the portal's own. */
async function assertRoleApp(c: Context<AppEnv>, appKey: string) {
  if (!(await c.get("auth0").resourceServers()).some((s) => s.identifier === audienceOf(appKey)))
    bad(`Unknown application ${appKey}`);
  if (!ownable(c.env, appKey))
    bad("Roles of the portal's own permissions belong to no application: create them under Roles");
}

async function roleOr404(c: Context<AppEnv>, id: string) {
  const role = (await c.get("auth0").roles()).find((r) => r.id === id);
  if (!role) throw new HTTPException(404, { message: "Role not found" });
  return role;
}

/** The role with its permissions and who holds it. `flags` say what the caller may do with it. */
export async function roleDetail(c: Context<AppEnv>, id: string, flags: { canEdit: boolean; canGrant: boolean }) {
  const auth0 = c.get("auth0");
  const db = c.get("db");
  const [role, perms, scope, [withRole, direct]] = await Promise.all([
    auth0.role(id),
    auth0.rolePermissions(id),
    db.query.roleApplications.findFirst({ where: eq(roleApplications.roleId, id) }),
    db.batch([
      db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .innerJoin(groupRoles, eq(groupRoles.groupId, groups.id))
        .where(eq(groupRoles.roleId, id))
        .orderBy(asc(groups.name)),
      db
        .select({ userId: userRoles.userId, expiresAt: userRoles.expiresAt })
        .from(userRoles)
        .where(eq(userRoles.roleId, id)),
    ]),
  ]);
  const people = await auth0.usersById(direct.map((r) => r.userId));
  return {
    id: role.id,
    name: role.name,
    description: role.description ?? "",
    /** The application the role belongs to; null for a combination role. */
    app: scope?.appKey ?? null,
    /** Listed for members to ask for (an application's role only). */
    requestable: scope?.requestable ?? false,
    ...flags,
    permissions: perms.map((p) => ({ app: appKeyOf(p.resource_server_identifier), value: p.permission_name })),
    groups: withRole,
    directUsers: direct.map(({ userId, expiresAt }) => ({
      userId,
      expiresAt,
      email: people.get(userId)?.email ?? null,
      name: people.get(userId)?.name ?? null,
    })),
  };
}

/** Creates a role; with `appKey` it belongs to that application. */
export async function createRole(c: Context<AppEnv>, b: Record<string, unknown>, appKey: string | null) {
  const name = str(b, "name", { required: true, pattern: ROLE_NAME }) as string;
  const description = str(b, "description", { max: 140 }) ?? "";
  const auth0 = c.get("auth0");
  const permissions = await parsePermissions(auth0, b.permissions ?? []);
  if (appKey) {
    await assertRoleApp(c, appKey);
    const problem = scopedRoleProblem(audienceOf(appKey), permissions);
    if (problem) bad(problem);
  }
  assertMayPassOn(c, permissions, "This role");
  if ((await auth0.roles()).some((r) => r.name.toLowerCase() === name.toLowerCase()))
    bad(`Role ${name} already exists`);
  const role = await auth0.call<{ id: string }>("POST", "roles", { name, description });
  if (appKey) await c.get("db").insert(roleApplications).values({ roleId: role.id, appKey });
  if (permissions.length) await auth0.call("POST", `roles/${role.id}/permissions`, { permissions });
  await audit(c, "role.create", "role", role.id, { name, app: appKey, permissions: permissions.map(key) });
  return { id: role.id };
}

/**
 * Renames a role, changes its permissions and, with `rescope` (roles:write only), the application it
 * belongs to: `app: "<key>"` makes it that application's role, `app: null` a combination role.
 */
export async function updateRole(
  c: Context<AppEnv>,
  id: string,
  b: Record<string, unknown>,
  opts: { rescope: boolean },
) {
  const auth0 = c.get("auth0");
  const db = c.get("db");
  const role = await auth0.role(id);
  const name = str(b, "name", { pattern: ROLE_NAME });
  const description = str(b, "description", { max: 140 });
  if (role.name === ADMIN_ROLE && name && name !== ADMIN_ROLE) bad(`${ADMIN_ROLE} cannot be renamed`);
  // Names are unique: the administrator role in particular is found by its name.
  if (
    name &&
    name !== role.name &&
    (await auth0.roles()).some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase())
  )
    bad(`Role ${name} already exists`);

  const appBefore = await roleAppKey(c, id);
  const app =
    opts.rescope && "app" in b ? (b.app === null ? null : (str(b, "app", { required: true }) as string)) : appBefore;
  if (app !== appBefore && app) await assertRoleApp(c, app);

  const have = await auth0.rolePermissions(id);
  const want = b.permissions !== undefined ? await parsePermissions(auth0, b.permissions) : null;
  const wantKeys = new Set((want ?? have).map(key));
  const haveKeys = new Set(have.map(key));
  const add = (want ?? []).filter((p) => !haveKeys.has(key(p)));
  const remove = have
    .filter((p) => !wantKeys.has(key(p)))
    .map(({ resource_server_identifier, permission_name }) => ({ resource_server_identifier, permission_name }));
  if (app) {
    // Joining an application: everything the role ends up with must be that application's.
    // Staying in one: what is added must be.
    const problem = scopedRoleProblem(audienceOf(app), app !== appBefore ? (want ?? have) : add);
    if (problem) bad(problem);
  }
  if (role.name === ADMIN_ROLE && remove.some((p) => p.resource_server_identifier === `api://${PORTAL_APP}`))
    bad(`${ADMIN_ROLE} must keep every portal permission`);
  assertMayPassOn(c, add, "Adding these permissions");

  if (name !== undefined || description !== undefined)
    await auth0.call("PATCH", `roles/${id}`, {
      name: name ?? role.name,
      description: description ?? role.description ?? "",
    });
  // Whether members may ask for it: only an application's role has someone to decide.
  const requestable = bool(b, "requestable");
  if (requestable !== undefined && !app) bad("Only an application's role can be requested");
  if (app !== appBefore) {
    if (app)
      await db
        .insert(roleApplications)
        .values({ roleId: id, appKey: app })
        .onConflictDoUpdate({ target: roleApplications.roleId, set: { appKey: app } });
    else await db.delete(roleApplications).where(eq(roleApplications.roleId, id));
  }
  if (requestable !== undefined)
    await db.update(roleApplications).set({ requestable }).where(eq(roleApplications.roleId, id));
  if (add.length) await auth0.call("POST", `roles/${id}/permissions`, { permissions: add });
  if (remove.length) await auth0.call("DELETE", `roles/${id}/permissions`, { permissions: remove });
  const changed = { added: add.map(key), removed: remove.map(key) };

  // A change to `access` permissions changes which apps holders may open.
  const touchesAccess = [...changed.added, ...changed.removed].some((k) => k.endsWith(" access"));
  const failed = touchesAccess ? await reconcileUsers(db, auth0, await usersOfRoles(db, [id])) : [];
  await audit(c, "role.update", "role", id, {
    name,
    description,
    ...(app !== appBefore ? { app, appBefore } : {}),
    ...(requestable !== undefined ? { requestable } : {}),
    ...changed,
  });
  return { ok: true, failed };
}

/** Deletes a role everywhere; returns the users whose Auth0 state could not be updated. */
export async function deleteRole(c: Context<AppEnv>, id: string) {
  const auth0 = c.get("auth0");
  const db = c.get("db");
  const role = await roleOr404(c, id);
  if (role.name === ADMIN_ROLE) bad(`${ADMIN_ROLE} cannot be deleted`);
  const affected = await usersOfRoles(db, [id]);
  await db.batch([
    db.delete(groupRoles).where(eq(groupRoles.roleId, id)),
    db.delete(userRoles).where(eq(userRoles.roleId, id)),
    db.delete(roleApplications).where(eq(roleApplications.roleId, id)),
    // Nothing is left to decide on.
    db.delete(accessRequests).where(and(eq(accessRequests.roleId, id), eq(accessRequests.status, "pending"))),
  ]);
  await auth0.call("DELETE", `roles/${id}`);
  const failed = await reconcileUsers(db, auth0, affected);
  await audit(c, "role.delete", "role", id, { name: role.name, reconciled: affected.length });
  return failed;
}

/**
 * Gives the role to a group (every member gets it) or directly to a person.
 * Body: { groupId } or { email, expiresAt?: "2027-01-31" | ISO date-time | null }. Giving it to a
 * person again changes the end date.
 */
export async function assignRole(c: Context<AppEnv>, id: string) {
  await roleOr404(c, id);
  const b = await jsonBody(c);
  const groupId = str(b, "groupId", { max: 100 });
  const email = str(b, "email", { max: 254 })?.toLowerCase();
  if (Boolean(groupId) === Boolean(email)) bad("Provide exactly one of groupId or email");
  const auth0 = c.get("auth0");
  const db = c.get("db");
  await assertMayGrantRoles(c, [id]);

  if (groupId) {
    if (!(await db.query.groups.findFirst({ columns: { id: true }, where: eq(groups.id, groupId) })))
      throw new HTTPException(404, { message: "Group not found" });
    const added = await db
      .insert(groupRoles)
      .values({ groupId, roleId: id })
      .onConflictDoNothing()
      .returning({ roleId: groupRoles.roleId });
    if (!added.length) return { ok: true, failed: [] };
    const failed = await reconcileUsers(db, auth0, await groupMemberIds(db, groupId));
    await audit(c, "group.roles.set", "group", groupId, { added: [id], removed: [] });
    return { ok: true, failed };
  }

  let expiresAt: string | null;
  try {
    expiresAt = parseExpiry(b.expiresAt);
  } catch (e) {
    return bad(`End date ${(e as Error).message}`);
  }
  // Only accounts that proved they own the email, as for group members.
  const found = (await auth0.usersByEmail(email as string)).filter((u) => u.email_verified);
  if (!found.length) bad(`No account with the verified email ${email}. They need to sign in once first.`);
  for (const u of found) {
    await db
      .insert(userRoles)
      .values({ userId: u.user_id, roleId: id, expiresAt })
      .onConflictDoUpdate({ target: [userRoles.userId, userRoles.roleId], set: { expiresAt } });
    await reconcileUser(db, auth0, u.user_id);
    await audit(c, "user.roles.set", "user", u.user_id, {
      added: [id],
      removed: [],
      expires: expiresAt ? { [id]: expiresAt } : {},
    });
  }
  return { ok: true, failed: [] };
}

/** Takes the role from a group or a user, named in the query string (`?groupId=` or `?userId=`). */
export async function unassignRole(c: Context<AppEnv>, id: string) {
  const groupId = c.req.query("groupId");
  const userId = c.req.query("userId");
  if (Boolean(groupId) === Boolean(userId)) bad("Provide exactly one of groupId or userId");
  const auth0 = c.get("auth0");
  const db = c.get("db");
  if (groupId) {
    const removed = await db
      .delete(groupRoles)
      .where(and(eq(groupRoles.groupId, groupId), eq(groupRoles.roleId, id)))
      .returning({ roleId: groupRoles.roleId });
    if (!removed.length) throw new HTTPException(404, { message: "That group does not have this role" });
    const failed = await reconcileUsers(db, auth0, await groupMemberIds(db, groupId));
    await audit(c, "group.roles.set", "group", groupId, { added: [], removed: [id] });
    return failed;
  }
  const removed = await db
    .delete(userRoles)
    .where(and(eq(userRoles.userId, userId as string), eq(userRoles.roleId, id)))
    .returning({ roleId: userRoles.roleId });
  if (!removed.length) throw new HTTPException(404, { message: "That user does not hold this role directly" });
  await reconcileUser(db, auth0, userId as string);
  await audit(c, "user.roles.set", "user", userId as string, { added: [], removed: [id], expires: {} });
  return [];
}
